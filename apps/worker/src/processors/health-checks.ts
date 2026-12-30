import type { Job } from 'bullmq';
import type { HealthStatus, Prisma } from '@lead/database';
import { HealthCheckJob, REALTIME_EVENTS, tenantAdminRoom } from '@lead/shared';
import type { WorkerContext } from '../context';
import { safeFetchText } from '../net-guard';
import { sendTenantAlert } from './emails';

interface CheckResult {
  websiteId?: string | null;
  integrationType: string;
  integrationId?: string | null;
  checkType: string;
  status: HealthStatus;
  message: string;
  details?: Record<string, unknown>;
}

const H = 3600000;

const CHECK_LABELS: Record<string, string> = {
  presence: 'Presença do script',
  reception: 'Recebimento de eventos',
  quality: 'Qualidade dos eventos',
  integration: 'Envio de conversões',
  connection: 'Conexão do WhatsApp',
};

/**
 * Monitoramento de tags (seção 9). O status nunca é "OK" só pela presença do código:
 * presença, recebimento, integração e qualidade são verificados separadamente.
 */
export async function processHealthChecks(ctx: WorkerContext, job: Job<HealthCheckJob>) {
  const tenants = job.data.tenantId
    ? [{ id: job.data.tenantId }]
    : await ctx.system.tenant.findMany({ where: { status: 'ACTIVE' }, select: { id: true } });
  let total = 0;
  for (const t of tenants) {
    try {
      total += await checkTenant(ctx, t.id);
    } catch (err: any) {
      ctx.log.error({ err: err?.message, tenantId: t.id }, 'falha no health check');
    }
  }
  return { tenants: tenants.length, checks: total };
}

async function checkTenant(ctx: WorkerContext, tenantId: string): Promise<number> {
  const results: CheckResult[] = [];
  const since24h = new Date(Date.now() - 24 * H);

  const { websites, integrations, accounts } = await ctx.tenant(tenantId, async (tx) => ({
    websites: await tx.website.findMany({ where: { deletedAt: null, status: 'ACTIVE' } }),
    integrations: await tx.integrationConfig.findMany({ where: { status: { not: 'INACTIVE' } } }),
    accounts: await tx.whatsAppAccount.findMany({ where: { deletedAt: null } }),
  }));

  for (const w of websites) {
    // 1. Presença do script
    try {
      const page = await safeFetchText(`https://${w.domain}/`);
      const found = page.body.includes(w.siteKey) && page.body.includes('tracker.min.js');
      results.push({
        websiteId: w.id,
        integrationType: 'tracker',
        checkType: 'presence',
        status: found ? 'OK' : 'ERROR',
        message: found ? 'Script encontrado na página inicial' : 'Script não encontrado no HTML da página inicial (pode estar via GTM ou SPA)',
        details: { httpStatus: page.status, url: page.finalUrl },
      });
    } catch (err: any) {
      results.push({ websiteId: w.id, integrationType: 'tracker', checkType: 'presence', status: 'ERROR', message: `Site inacessível: ${err?.message}` });
    }

    // 2. Recebimento
    const age = w.lastEventAt ? Date.now() - w.lastEventAt.getTime() : null;
    results.push({
      websiteId: w.id,
      integrationType: 'tracker',
      checkType: 'reception',
      status: age == null ? 'NOT_CONFIGURED' : age < 24 * H ? 'OK' : age < 72 * H ? 'WARNING' : 'ERROR',
      message: age == null ? 'Nenhum evento recebido ainda' : `Último evento há ${Math.round(age / 60000)} min`,
      details: { lastEventAt: w.lastEventAt },
    });

    // 4. Qualidade (rejeitados/duplicados) e correlação clique → mensagem
    const q = await ctx.tenant(tenantId, async (tx) => {
      const groups = await tx.trackingEvent.groupBy({
        by: ['processingStatus'],
        where: { websiteId: w.id, receivedAt: { gte: since24h } },
        _count: { _all: true },
      });
      const clicks = await tx.journeyToken.count({ where: { websiteId: w.id, createdAt: { gte: since24h } } });
      const matched = await tx.journeyToken.count({ where: { websiteId: w.id, createdAt: { gte: since24h }, matchedAt: { not: null } } });
      return { groups, clicks, matched };
    });
    const count = (s: string) => q.groups.find((g) => g.processingStatus === s)?._count._all ?? 0;
    const all = q.groups.reduce((a, g) => a + g._count._all, 0);
    const badRatio = all ? (count('REJECTED') + count('DUPLICATE')) / all : 0;
    results.push({
      websiteId: w.id,
      integrationType: 'tracker',
      checkType: 'quality',
      status: all === 0 ? 'NOT_CONFIGURED' : badRatio > 0.2 ? 'ERROR' : badRatio > 0.05 ? 'WARNING' : 'OK',
      message: all === 0 ? 'Sem eventos nas últimas 24h' : `${Math.round(badRatio * 100)}% dos eventos rejeitados ou duplicados`,
      details: {
        processed: count('PROCESSED'),
        rejected: count('REJECTED'),
        duplicated: count('DUPLICATE'),
        whatsappClicks: q.clicks,
        clicksMatchedToMessages: q.matched,
      },
    });

    // 5. Teste automatizado (navegação headless) — requer serviço dedicado.
    results.push({
      websiteId: w.id,
      integrationType: 'tracker',
      checkType: 'automated_test',
      status: 'NOT_CONFIGURED',
      message: 'Navegação automatizada requer o serviço headless (Playwright), ainda não habilitado',
    });
  }

  // 3. Integração: entregas de conversão nas últimas 24h
  for (const i of integrations) {
    const d = await ctx.tenant(tenantId, (tx) =>
      tx.conversionDelivery.groupBy({ by: ['deliveryStatus'], where: { integrationId: i.id, createdAt: { gte: since24h } }, _count: { _all: true } }),
    );
    const c = (s: string) => d.find((x) => x.deliveryStatus === s)?._count._all ?? 0;
    const sent = c('ACCEPTED') + c('SENT');
    const failed = c('FAILED') + c('REJECTED');
    results.push({
      integrationType: i.provider,
      integrationId: i.id,
      checkType: 'integration',
      status: sent + failed === 0 ? 'NOT_CONFIGURED' : failed === 0 ? 'OK' : failed > sent ? 'ERROR' : 'WARNING',
      message: sent + failed === 0 ? 'Nenhuma conversão enviada nas últimas 24h' : `${sent} entregues, ${failed} com falha`,
      details: { accepted: c('ACCEPTED'), sent: c('SENT'), failed: c('FAILED'), rejected: c('REJECTED'), skipped: c('SKIPPED'), lastReason: i.statusReason },
    });
  }

  // Conexões WhatsApp
  for (const a of accounts) {
    try {
      const s = await ctx.registry.get(a.provider).getConnectionState(ctx.providerAccount(a));
      if (s.status !== a.connectionStatus) {
        await ctx.tenant(tenantId, (tx) =>
          tx.whatsAppAccount.update({ where: { id: a.id }, data: { connectionStatus: s.status, ...(s.phoneNumber ? { phoneNumber: s.phoneNumber } : {}) } }),
        );
        ctx.emit([tenantAdminRoom(tenantId)], REALTIME_EVENTS.WHATSAPP_CONNECTION, { accountId: a.id, status: s.status, phoneNumber: s.phoneNumber ?? a.phoneNumber });
      }
      results.push({
        integrationType: `whatsapp_${a.provider.toLowerCase()}`,
        integrationId: a.id,
        checkType: 'connection',
        status: s.status === 'CONNECTED' ? 'OK' : s.status === 'CONNECTING' || s.status === 'QR_REQUIRED' ? 'WARNING' : 'ERROR',
        message: `${a.name}: ${s.status}`,
      });
    } catch (err: any) {
      results.push({ integrationType: `whatsapp_${a.provider.toLowerCase()}`, integrationId: a.id, checkType: 'connection', status: 'ERROR', message: `${a.name}: ${err?.message}` });
    }
  }

  if (results.length) {
    await ctx.tenant(tenantId, (tx) =>
      tx.tagHealthCheck.createMany({
        data: results.map((r) => ({
          tenantId,
          websiteId: r.websiteId ?? null,
          integrationType: r.integrationType,
          integrationId: r.integrationId ?? null,
          checkType: r.checkType,
          status: r.status,
          message: r.message,
          detailsJson: (r.details ?? undefined) as Prisma.InputJsonValue | undefined,
        })),
      }),
    );
    const errors = results.filter((r) => r.status === 'ERROR');
    if (errors.length) {
      ctx.emit([tenantAdminRoom(tenantId)], REALTIME_EVENTS.ALERT, { level: 'warning', message: `${errors.length} verificação(ões) com erro no monitoramento`, items: errors.slice(0, 5) });
      // E-mail para proprietários/admins, deduplicado por verificação: cada falha é avisada
      // no máximo uma vez a cada 6 h, mesmo que outras verificações oscilem entre OK e erro.
      const siteDomain = new Map(websites.map((w) => [w.id, w.domain]));
      const integrationName = new Map(integrations.map((i) => [i.id, i.name]));
      await sendTenantAlert(ctx, tenantId, {
        key: 'health',
        itemKeys: errors.map((r) => [r.integrationType, r.integrationId ?? r.websiteId ?? '', r.checkType].join('|')),
        title: 'Falhas no monitoramento',
        items: errors.map((r) => {
          const label = CHECK_LABELS[r.checkType] ?? r.checkType;
          const subject = (r.websiteId && siteDomain.get(r.websiteId)) || (r.checkType === 'integration' && r.integrationId && integrationName.get(r.integrationId));
          return `${label}${subject ? ` (${subject})` : ''}: ${r.message}`;
        }),
        path: '/tags',
      });
    }
  }
  return results.length;
}
