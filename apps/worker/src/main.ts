import * as Sentry from '@sentry/node';
import { Job, Worker } from 'bullmq';
import { writeFileSync } from 'node:fs';
import { QUEUES } from '@lead/shared';
import { WorkerContext } from './context';
import { enqueueAllAdSyncs, processAdSync } from './processors/ad-sync';
import { processConversion } from './processors/conversions';
import { processEmail } from './processors/emails';
import { processHealthChecks } from './processors/health-checks';
import { flushUsage, requeueStuckWebhooks, runRetention } from './processors/maintenance';
import { processTrackingEvent } from './processors/tracking';
import { processWhatsappInbound } from './processors/whatsapp-inbound';
import { processWhatsappOutbound } from './processors/whatsapp-outbound';

/**
 * Worker de processamento: executa separado da API (seção 2.3), com o mesmo código.
 * Pode ter várias réplicas; agendamentos usam job schedulers idempotentes do BullMQ.
 */
async function main() {
  if (process.env.SENTRY_DSN) Sentry.init({ dsn: process.env.SENTRY_DSN, environment: process.env.NODE_ENV });
  const ctx = new WorkerContext();
  const conn = () => ctx.redis.duplicate();

  const wrap =
    <T>(name: string, fn: (job: Job<T>) => Promise<unknown>) =>
    async (job: Job<T>) => {
      const started = Date.now();
      try {
        const result = await fn(job);
        ctx.log.debug({ queue: name, job: job.name, id: job.id, ms: Date.now() - started }, 'job concluído');
        return result;
      } catch (err: any) {
        ctx.log.error({ queue: name, job: job.name, id: job.id, attempt: job.attemptsMade + 1, err: err?.message }, 'job falhou');
        Sentry.captureException(err, { extra: { queue: name, jobId: job.id } });
        throw err;
      }
    };

  const workers = [
    new Worker(QUEUES.TRACKING_EVENTS, wrap(QUEUES.TRACKING_EVENTS, (j: Job<any>) => processTrackingEvent(ctx, j)), { connection: conn(), concurrency: 20 }),
    new Worker(QUEUES.WHATSAPP_INBOUND, wrap(QUEUES.WHATSAPP_INBOUND, (j: Job<any>) => processWhatsappInbound(ctx, j)), { connection: conn(), concurrency: 10 }),
    new Worker(QUEUES.WHATSAPP_OUTBOUND, wrap(QUEUES.WHATSAPP_OUTBOUND, (j: Job<any>) => processWhatsappOutbound(ctx, j)), {
      connection: conn(),
      concurrency: 5,
      // Limite global para reduzir risco de bloqueio do número por envio em massa.
      limiter: { max: 20, duration: 1000 },
    }),
    new Worker(QUEUES.CONVERSIONS, wrap(QUEUES.CONVERSIONS, (j: Job<any>) => processConversion(ctx, j)), { connection: conn(), concurrency: 5 }),
    new Worker(QUEUES.AD_SYNC, wrap(QUEUES.AD_SYNC, (j: Job<any>) => processAdSync(ctx, j)), { connection: conn(), concurrency: 2 }),
    new Worker(QUEUES.HEALTH_CHECKS, wrap(QUEUES.HEALTH_CHECKS, (j: Job<any>) => processHealthChecks(ctx, j)), { connection: conn(), concurrency: 1 }),
    new Worker(
      QUEUES.MAINTENANCE,
      wrap(QUEUES.MAINTENANCE, async (j: Job) => {
        switch (j.name) {
          case 'flush-usage':
            return flushUsage(ctx);
          case 'retention':
            return runRetention(ctx);
          case 'requeue-webhooks':
            return requeueStuckWebhooks(ctx);
          case 'ad-sync-all':
            return enqueueAllAdSyncs(ctx);
          default:
            return null;
        }
      }),
      { connection: conn(), concurrency: 1 },
    ),
  ];

  // E-mails transacionais: só com SMTP configurado. Sem consumidor, os jobs ficam na fila.
  if (ctx.mailer) {
    workers.push(new Worker(QUEUES.EMAILS, wrap(QUEUES.EMAILS, (j: Job<any>) => processEmail(ctx, j)), { connection: conn(), concurrency: 3 }));
    ctx.mailer
      .verify()
      .then(() => ctx.log.info({ from: ctx.mailer?.from }, 'servidor SMTP conectado'))
      .catch((err: any) => ctx.log.warn({ err: err?.message }, 'não foi possível validar o servidor SMTP; os envios serão tentados mesmo assim'));
  } else {
    ctx.log.warn('SMTP_HOST não definido: envio de e-mails (senha, convites e alertas) desativado');
  }

  // Agendamentos (idempotentes entre réplicas).
  const maint = ctx.queue(QUEUES.MAINTENANCE);
  await maint.upsertJobScheduler('flush-usage', { every: 10 * 60000 }, { name: 'flush-usage' });
  await maint.upsertJobScheduler('requeue-webhooks', { every: 5 * 60000 }, { name: 'requeue-webhooks' });
  await maint.upsertJobScheduler('retention', { pattern: '30 3 * * *' }, { name: 'retention' });
  await maint.upsertJobScheduler('ad-sync-all', { pattern: '15 */6 * * *' }, { name: 'ad-sync-all' });
  await ctx.queue(QUEUES.HEALTH_CHECKS).upsertJobScheduler('health-all', { every: 30 * 60000 }, { name: 'all', data: {} });

  // Heartbeat para o healthcheck do container.
  const beat = () => {
    try {
      writeFileSync('/tmp/worker-alive', String(Date.now()));
    } catch {
      /* ambiente sem /tmp gravável */
    }
    ctx.redis.set('worker:heartbeat', Date.now().toString(), 'EX', 120).catch(() => undefined);
  };
  beat();
  const hb = setInterval(beat, 30000);

  ctx.log.info({ queues: Object.values(QUEUES).filter((q) => q !== QUEUES.EMAILS || ctx.mailer) }, 'worker iniciado');

  const shutdown = async (signal: string) => {
    ctx.log.info({ signal }, 'encerrando worker');
    clearInterval(hb);
    await Promise.allSettled(workers.map((w) => w.close()));
    await ctx.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err?.message || err);
  process.exit(1);
});
