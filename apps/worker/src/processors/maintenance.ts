import { QUEUES, queueJobId } from '@lead/shared';
import type { WorkerContext } from '../context';

/** Consolida contadores de uso do Redis em usage_records (histórico de utilização). */
export async function flushUsage(ctx: WorkerContext) {
  let n = 0;
  const stream = ctx.redis.scanStream({ match: 'usage:events:*', count: 500 });
  for await (const keys of stream as AsyncIterable<string[]>) {
    for (const key of keys) {
      const [, , tenantId, period] = key.split(':');
      const value = BigInt((await ctx.redis.get(key)) || '0');
      await ctx.system.usageRecord.upsert({
        where: { tenantId_metric_period: { tenantId, metric: 'tracking_events', period } },
        update: { value },
        create: { tenantId, metric: 'tracking_events', period, value },
      });
      n++;
    }
  }
  return { flushed: n };
}

/** Política de retenção e limpeza (seção 4.4 regra 9 / LGPD). */
export async function runRetention(ctx: WorkerContext) {
  const tenants = await ctx.system.tenant.findMany({ select: { id: true, retentionDays: true } });
  const out: Record<string, number> = {};
  for (const t of tenants) {
    const cutoff = new Date(Date.now() - t.retentionDays * 86400000);
    const r = await ctx.system.trackingEvent.deleteMany({ where: { tenantId: t.id, receivedAt: { lt: cutoff } } });
    const s = await ctx.system.trackingSession.deleteMany({ where: { tenantId: t.id, startedAt: { lt: cutoff } } });
    out[t.id] = r.count + s.count;
  }
  const month = new Date(Date.now() - 30 * 86400000);
  await ctx.system.journeyToken.deleteMany({ where: { matchedAt: null, expiresAt: { lt: month } } });
  await ctx.system.webhookInbox.deleteMany({ where: { status: { in: ['PROCESSED', 'IGNORED'] }, receivedAt: { lt: month } } });
  await ctx.system.refreshToken.deleteMany({ where: { expiresAt: { lt: month } } });
  ctx.log.info({ deleted: out }, 'retenção aplicada');
  return out;
}

/** Reenfileira webhooks que ficaram parados (ex.: worker reiniciado no meio do processamento). */
export async function requeueStuckWebhooks(ctx: WorkerContext) {
  const stuck = await ctx.system.webhookInbox.findMany({
    where: {
      OR: [
        { status: 'RECEIVED', receivedAt: { lt: new Date(Date.now() - 10 * 60000) } },
        { status: 'FAILED', attempts: { lt: 10 }, receivedAt: { gt: new Date(Date.now() - 86400000) } },
      ],
    },
    take: 500,
    select: { id: true, attempts: true },
  });
  const q = ctx.queue(QUEUES.WHATSAPP_INBOUND);
  for (const s of stuck) await q.add('requeue', { webhookInboxId: s.id }, { jobId: queueJobId('requeue', s.id, s.attempts) });
  return { requeued: stuck.length };
}
