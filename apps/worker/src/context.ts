import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Emitter } from '@socket.io/redis-emitter';
import { Queue } from 'bullmq';
import IORedis, { Redis } from 'ioredis';
import pino from 'pino';
import { randomUUID } from 'node:crypto';
import { createPrismaClient, PrismaClient, TxClient, withTenant, WhatsAppAccount } from '@lead/database';
import { createMailer, Mailer, ProviderAccount, SecretBox, WhatsAppProviderRegistry } from '@lead/integrations';
import { QUEUES } from '@lead/shared';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Variável obrigatória ausente: ${name}`);
  return v;
}

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

/** Dependências compartilhadas pelos processadores do worker. */
export class WorkerContext {
  readonly log = pino({ level: process.env.LOG_LEVEL || 'info', base: { service: 'worker' } });
  readonly redis: Redis;
  /** app_system (BYPASSRLS): roteamento e varreduras entre empresas. */
  readonly system: PrismaClient;
  /** app_user (RLS): processamento dentro de uma empresa. */
  private readonly app: PrismaClient;
  readonly secrets: SecretBox;
  readonly registry: WhatsAppProviderRegistry;
  readonly emitter: Emitter;
  /** Cliente SMTP; null quando o envio de e-mail está desligado (sem SMTP_HOST). */
  readonly mailer: Mailer | null;
  private readonly s3: S3Client | null;
  private readonly bucket = process.env.S3_BUCKET || 'lead-platform';
  private readonly queues = new Map<QueueName, Queue>();

  constructor() {
    this.redis = new IORedis(required('REDIS_URL'), { maxRetriesPerRequest: null });
    this.system = createPrismaClient(required('DATABASE_SYSTEM_URL'));
    this.app = createPrismaClient(required('DATABASE_URL'));
    this.secrets = SecretBox.fromEnv();
    this.registry = WhatsAppProviderRegistry.fromEnv();
    this.emitter = new Emitter(this.redis.duplicate(), { key: 'socket.io' });
    this.mailer = this.initMailer();
    this.s3 =
      process.env.S3_ENDPOINT && process.env.S3_ACCESS_KEY && process.env.S3_SECRET_KEY
        ? new S3Client({
            endpoint: process.env.S3_ENDPOINT,
            region: process.env.S3_REGION || 'us-east-1',
            forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
            credentials: { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY },
          })
        : null;
  }

  private initMailer(): Mailer | null {
    try {
      return createMailer(process.env);
    } catch (err: any) {
      this.log.error({ err: err?.message }, 'configuração SMTP inválida: envio de e-mail desativado');
      return null;
    }
  }

  /** URL pública do painel (APP_URL), sem barra final. */
  get appUrl(): string {
    return (process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
  }

  tenant<T>(tenantId: string, fn: (tx: TxClient) => Promise<T>, timeout = 30000): Promise<T> {
    return withTenant(this.app, tenantId, fn, { timeout });
  }

  queue(name: QueueName): Queue {
    let q = this.queues.get(name);
    if (!q) {
      q = new Queue(name, {
        connection: this.redis.duplicate(),
        defaultJobOptions: { attempts: 5, backoff: { type: 'exponential', delay: 5000 }, removeOnComplete: { age: 86400 }, removeOnFail: { age: 604800 } },
      });
      this.queues.set(name, q);
    }
    return q;
  }

  emit(rooms: string[], event: string, payload: unknown) {
    if (rooms.length) this.emitter.to(rooms).emit(event, payload);
  }

  providerAccount(a: WhatsAppAccount): ProviderAccount {
    return {
      id: a.id,
      tenantId: a.tenantId,
      provider: a.provider,
      phoneNumber: a.phoneNumber,
      phoneNumberId: a.phoneNumberId,
      businessAccountId: a.businessAccountId,
      instanceName: a.instanceName,
      webhookToken: a.webhookToken,
      credentials: this.secrets.decryptJson(a.credentialsEnc),
    };
  }

  get storageEnabled() {
    return !!this.s3;
  }

  async putObject(tenantId: string, folder: string, fileName: string, body: Buffer, contentType: string) {
    if (!this.s3) throw new Error('Storage não configurado');
    const safe = (fileName || 'arquivo').replace(/[^\w.\-]+/g, '_').slice(-80);
    const d = new Date();
    const key = `${tenantId}/${folder}/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}-${safe}`;
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }));
    return key;
  }

  async getObject(key: string): Promise<Buffer> {
    if (!this.s3) throw new Error('Storage não configurado');
    const res = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await res.Body!.transformToByteArray());
  }

  async close() {
    this.mailer?.close();
    await Promise.allSettled([...this.queues.values()].map((q) => q.close()));
    await Promise.allSettled([this.system.$disconnect(), this.app.$disconnect(), this.redis.quit()]);
  }
}
