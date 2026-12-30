import type { Job } from 'bullmq';
import {
  fetchGoogleCampaignMetrics,
  fetchMetaCampaignInsights,
  googlePlatformAppFromEnv,
  IntegrationError,
  resolveGoogleAdsCredentials,
  type CampaignDailyMetric,
  type StoredGoogleCredentials,
} from '@lead/integrations';
import { queueJobId, type AdSyncJob } from '@lead/shared';
import type { WorkerContext } from '../context';

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Sincroniza campanhas e investimento diário (base de CPL, CPA e ROAS). */
export async function processAdSync(ctx: WorkerContext, job: Job<AdSyncJob>) {
  const { tenantId, adAccountId } = job.data;
  const account = await ctx.tenant(tenantId, (tx) => tx.adAccount.findFirst({ where: { id: adAccountId } }));
  if (!account) return { skipped: true };

  const until = new Date();
  const since = new Date(Date.now() - (job.data.days ?? 3) * 86400000);
  const started = Date.now();
  try {
    if (account.credentialsExpireAt && account.credentialsExpireAt < new Date()) {
      throw new IntegrationError('Conexão expirada: reconecte a conta em Integrações → Anúncios', 401, null, false);
    }
    const creds = ctx.secrets.decryptJson<Record<string, string>>(account.credentialsEnc);
    let rows: CampaignDailyMetric[];
    if (account.platform === 'META_ADS') {
      rows = await fetchMetaCampaignInsights({
        adAccountId: account.externalAccountId,
        accessToken: creds.accessToken,
        since: iso(since),
        until: iso(until),
        graphVersion: process.env.META_GRAPH_VERSION,
        // O proof só vale para tokens emitidos pelo app da plataforma (login com Facebook).
        // Tokens manuais vêm do app da própria empresa e seriam recusados com o segredo errado.
        appSecret: account.authMethod === 'OAUTH' ? process.env.META_APP_SECRET || undefined : undefined,
      });
    } else {
      const google = resolveGoogleAdsCredentials(creds as unknown as StoredGoogleCredentials, googlePlatformAppFromEnv(process.env));
      rows = await fetchGoogleCampaignMetrics(google, account.externalAccountId, iso(since), iso(until), process.env.GOOGLE_ADS_API_VERSION);
    }

    await ctx.tenant(
      tenantId,
      async (tx) => {
        const campaignIds = new Map<string, string>();
        for (const r of rows) {
          let id = campaignIds.get(r.externalCampaignId);
          if (!id) {
            const c = await tx.campaign.upsert({
              where: { tenantId_adAccountId_externalCampaignId: { tenantId, adAccountId, externalCampaignId: r.externalCampaignId } },
              update: { name: r.campaignName, status: r.status, objective: r.objective, syncedAt: new Date() },
              create: { tenantId, adAccountId, externalCampaignId: r.externalCampaignId, name: r.campaignName, status: r.status, objective: r.objective },
            });
            id = c.id;
            campaignIds.set(r.externalCampaignId, id);
          }
          await tx.campaignMetricDaily.upsert({
            where: { tenantId_campaignId_date: { tenantId, campaignId: id, date: new Date(`${r.date}T00:00:00Z`) } },
            update: { spend: r.spend, impressions: BigInt(r.impressions), clicks: BigInt(r.clicks), platformConversions: r.conversions ?? '0', syncedAt: new Date() },
            create: {
              tenantId,
              campaignId: id,
              date: new Date(`${r.date}T00:00:00Z`),
              spend: r.spend,
              currency: account.currency,
              impressions: BigInt(r.impressions),
              clicks: BigInt(r.clicks),
              platformConversions: r.conversions ?? '0',
            },
          });
        }
        await tx.adAccount.update({ where: { id: adAccountId }, data: { lastSyncAt: new Date(), connectionStatus: 'CONNECTED', statusReason: null } });
        await tx.integrationLog.create({
          data: { tenantId, integrationType: 'ad_account', integrationId: adAccountId, operation: 'sync', responseStatus: 200, durationMs: Date.now() - started },
        });
      },
      120000,
    );
    return { rows: rows.length };
  } catch (err: any) {
    const reason = String(err?.message || err).slice(0, 500);
    await ctx.tenant(tenantId, async (tx) => {
      await tx.adAccount.update({ where: { id: adAccountId }, data: { connectionStatus: 'ERROR', statusReason: reason } });
      await tx.integrationLog.create({
        data: { tenantId, integrationType: 'ad_account', integrationId: adAccountId, operation: 'sync', errorMessage: reason, durationMs: Date.now() - started },
      });
    });
    throw err;
  }
}

/** Agenda sincronização de todas as contas de anúncio (chamado pelo scheduler). */
export async function enqueueAllAdSyncs(ctx: WorkerContext) {
  const accounts = await ctx.system.adAccount.findMany({ select: { id: true, tenantId: true } });
  const q = ctx.queue('ad-sync');
  for (const a of accounts) await q.add('sync', { tenantId: a.tenantId, adAccountId: a.id, days: 3 }, { jobId: queueJobId('sync', a.id, Math.floor(Date.now() / 3600000)) });
  return { queued: accounts.length };
}
