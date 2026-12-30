import type { Job } from 'bullmq';
import type { DeliveryState, IntegrationConfig, LeadAttribution } from '@lead/database';
import { IntegrationError, redact, sendCapiEvent, sendGa4Event, uploadGoogleClickConversion, googlePlatformAppFromEnv, resolveGoogleAdsCredentials, type StoredGoogleCredentials } from '@lead/integrations';
import { ConversionJob, REALTIME_EVENTS, tenantAdminRoom } from '@lead/shared';
import type { WorkerContext } from '../context';
import { sendTenantAlert } from './emails';

const GOOGLE_CLICK_WINDOW_DAYS = 90;

interface DeliveryOutcome {
  state: DeliveryState;
  response?: unknown;
  reason?: string;
  retryable?: boolean;
}

function pick(attrs: LeadAttribution[], key: keyof LeadAttribution) {
  const order = ['CTWA', 'LAST_NON_DIRECT', 'CONVERSION_SESSION', 'FIRST_TOUCH', 'DECLARED'];
  for (const t of order) {
    const v = attrs.find((a) => a.attributionType === t)?.[key];
    if (v) return { value: v as string, at: attrs.find((a) => a.attributionType === t)!.capturedAt };
  }
  return null;
}

/**
 * Envia um evento de conversão a cada destino mapeado. Estados (seção 7.4):
 * PENDING → SENT (requisição feita) → ACCEPTED (API confirmou recebimento).
 * ACCEPTED não significa que a plataforma atribuiu a conversão a uma campanha.
 */
export async function processConversion(ctx: WorkerContext, job: Job<ConversionJob>) {
  const { tenantId, conversionEventId } = job.data;
  const loaded = await ctx.tenant(tenantId, async (tx) => {
    const ev = await tx.conversionEvent.findFirst({ where: { id: conversionEventId } });
    if (!ev) return null;
    const lead = await tx.lead.findFirstOrThrow({ where: { id: ev.leadId }, include: { attributions: true, contact: true } });
    const mappings = await tx.conversionMapping.findMany({
      where: { internalEvent: ev.eventName, enabled: true, integration: { status: 'ACTIVE' } },
      include: { integration: true },
    });
    return { ev, lead, mappings };
  });
  if (!loaded) return { skipped: true };
  const { ev, lead, mappings } = loaded;

  if (!mappings.length) {
    await ctx.tenant(tenantId, (tx) => tx.conversionEvent.update({ where: { id: ev.id }, data: { status: 'NO_DESTINATION' } }));
    return { destinations: 0 };
  }

  let retryNeeded = false;
  const outcomes: DeliveryState[] = [];

  for (const map of mappings) {
    const integration = map.integration;
    const delivery = await ctx.tenant(tenantId, (tx) =>
      tx.conversionDelivery.upsert({
        where: { tenantId_conversionEventId_integrationId: { tenantId, conversionEventId: ev.id, integrationId: integration.id } },
        update: {},
        create: {
          tenantId,
          conversionEventId: ev.id,
          integrationId: integration.id,
          platform: integration.provider,
          externalName: map.externalName,
          externalEventId: ev.eventId,
        },
      }),
    );
    if (['ACCEPTED', 'SENT', 'SKIPPED'].includes(delivery.deliveryStatus) && job.name !== 'retry') {
      outcomes.push(delivery.deliveryStatus);
      continue;
    }

    const started = Date.now();
    let outcome: DeliveryOutcome;
    try {
      outcome = await deliver(ctx, integration, map.externalName, ev, lead);
    } catch (err: any) {
      const retryable = err instanceof IntegrationError ? err.retryable : true;
      outcome = {
        state: retryable ? 'FAILED' : 'REJECTED',
        reason: String(err?.message || err).slice(0, 500),
        response: err instanceof IntegrationError ? err.body : undefined,
        retryable,
      };
    }
    if (outcome.retryable) retryNeeded = true;
    outcomes.push(outcome.state);

    await ctx.tenant(tenantId, async (tx) => {
      await tx.conversionDelivery.update({
        where: { id: delivery.id },
        data: {
          deliveryStatus: outcome.state,
          skipReason: outcome.state === 'SKIPPED' || outcome.state === 'REJECTED' || outcome.state === 'FAILED' ? outcome.reason ?? null : null,
          attemptCount: { increment: outcome.state === 'SKIPPED' ? 0 : 1 },
          lastAttemptAt: new Date(),
          responseJson: outcome.response ? (redact(outcome.response) as object) : undefined,
        },
      });
      await tx.integrationLog.create({
        data: {
          tenantId,
          integrationType: 'integration_config',
          integrationId: integration.id,
          operation: `conversion:${ev.eventName}`,
          requestReference: ev.eventId,
          responseStatus: outcome.state === 'ACCEPTED' || outcome.state === 'SENT' ? 200 : null,
          errorMessage: outcome.reason ?? null,
          durationMs: Date.now() - started,
        },
      });
      if (outcome.state === 'ACCEPTED' || outcome.state === 'SENT') {
        await tx.integrationConfig.update({ where: { id: integration.id }, data: { lastSuccessAt: new Date(), lastSyncAt: new Date(), statusReason: null } });
      } else if (outcome.state === 'REJECTED' || outcome.state === 'FAILED') {
        await tx.integrationConfig.update({ where: { id: integration.id }, data: { lastSyncAt: new Date(), statusReason: outcome.reason ?? null } });
      }
    });
    if (outcome.state === 'REJECTED') {
      ctx.emit([tenantAdminRoom(tenantId)], REALTIME_EVENTS.ALERT, {
        level: 'error',
        message: `Conversão ${ev.eventName} rejeitada por ${integration.name}: ${outcome.reason}`,
      });
      await sendTenantAlert(ctx, tenantId, {
        key: `conv-${integration.id}`,
        title: 'Conversões rejeitadas',
        items: [`${integration.name}: conversão ${ev.eventName} rejeitada — ${outcome.reason ?? 'motivo não informado'}`],
        path: '/integracoes?tab=destinos',
      });
    }
  }

  const ok = outcomes.filter((s) => s === 'ACCEPTED' || s === 'SENT').length;
  const bad = outcomes.filter((s) => s === 'FAILED' || s === 'REJECTED').length;
  const status = ok && !bad ? 'COMPLETED' : ok && bad ? 'PARTIAL' : bad ? 'FAILED' : 'PARTIAL';
  await ctx.tenant(tenantId, (tx) => tx.conversionEvent.update({ where: { id: ev.id }, data: { status } }));

  if (retryNeeded && job.attemptsMade + 1 < (job.opts.attempts ?? 1)) {
    throw new Error('Há destinos com falha transitória; nova tentativa agendada');
  }
  return { status, outcomes };
}

async function deliver(
  ctx: WorkerContext,
  integration: IntegrationConfig,
  externalName: string,
  ev: { eventId: string; eventName: string; occurredAt: Date; conversionValue: any; currency: string },
  lead: { id: string; attributions: LeadAttribution[]; contact: { phone: string | null; email: string | null } },
): Promise<DeliveryOutcome> {
  const config = (integration.configJson as Record<string, string>) || {};
  const creds = ctx.secrets.decryptJson<Record<string, string>>(integration.credentialsEnc);
  const value = ev.conversionValue ? String(ev.conversionValue) : null;
  const attrs = lead.attributions;

  switch (integration.provider) {
    case 'META_CAPI': {
      if ((Date.now() - ev.occurredAt.getTime()) / 86400000 > 7) return { state: 'SKIPPED', reason: 'Fora da janela de 7 dias da Meta' };
      const res = await sendCapiEvent({
        pixelId: config.pixelId,
        accessToken: creds.accessToken,
        testEventCode: config.testEventCode || undefined,
        eventName: externalName,
        eventId: ev.eventId,
        eventTime: ev.occurredAt,
        value,
        currency: ev.currency,
        phone: lead.contact.phone,
        email: lead.contact.email,
        externalId: lead.id,
        fbc: pick(attrs, 'fbc')?.value,
        fbp: pick(attrs, 'fbp')?.value,
        ctwaClid: pick(attrs, 'ctwaClid')?.value,
        pageId: config.pageId || null,
        eventSourceUrl: pick(attrs, 'landingPage')?.value,
      });
      return res.eventsReceived > 0 ? { state: 'ACCEPTED', response: res } : { state: 'REJECTED', response: res, reason: 'events_received = 0' };
    }

    case 'GOOGLE_ADS_CONVERSIONS': {
      const adAccount = await ctx.tenant(integration.tenantId, (tx) => tx.adAccount.findFirst({ where: { id: config.adAccountId } }));
      if (!adAccount) return { state: 'REJECTED', reason: 'Conta Google Ads da integração não existe mais' };
      if (adAccount.credentialsExpireAt && adAccount.credentialsExpireAt < new Date()) {
        return { state: 'REJECTED', reason: 'Conexão com o Google Ads expirada: reconecte a conta em Integrações' };
      }
      const gc = resolveGoogleAdsCredentials(
        ctx.secrets.decryptJson<StoredGoogleCredentials>(adAccount.credentialsEnc),
        googlePlatformAppFromEnv(process.env),
      );
      const click = pick(attrs, 'gclid') || pick(attrs, 'gbraid') || pick(attrs, 'wbraid');
      if (click && (Date.now() - click.at.getTime()) / 86400000 > GOOGLE_CLICK_WINDOW_DAYS) {
        return { state: 'SKIPPED', reason: 'Clique com mais de 90 dias' };
      }
      if (!click && !lead.contact.phone && !lead.contact.email) return { state: 'SKIPPED', reason: 'Sem gclid/gbraid/wbraid nem dados do usuário' };
      const res = await uploadGoogleClickConversion(gc, {
        customerId: adAccount.externalAccountId,
        conversionAction: externalName,
        occurredAt: ev.occurredAt,
        value,
        currency: ev.currency,
        orderId: ev.eventId,
        gclid: pick(attrs, 'gclid')?.value,
        gbraid: pick(attrs, 'gbraid')?.value,
        wbraid: pick(attrs, 'wbraid')?.value,
        phone: lead.contact.phone,
        email: lead.contact.email,
        apiVersion: process.env.GOOGLE_ADS_API_VERSION,
      });
      return { state: 'ACCEPTED', response: res };
    }

    case 'GA4': {
      const clientId = pick(attrs, 'gaClientId')?.value;
      if (!clientId) return { state: 'SKIPPED', reason: 'Lead sem client_id do GA4 (cookie _ga não capturado)' };
      const res = await sendGa4Event({
        measurementId: config.measurementId,
        apiSecret: creds.apiSecret,
        clientId,
        eventName: externalName,
        eventId: ev.eventId,
        occurredAt: ev.occurredAt,
        value,
        currency: ev.currency,
      });
      // O endpoint de produção do GA4 não valida: o máximo comprovável é SENT.
      return { state: 'SENT', response: res };
    }
  }
  return { state: 'SKIPPED', reason: 'Provedor desconhecido' };
}
