import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { ENV, Env } from '../config/env';

/** Armazenamento de mídias (MinIO no Coolify ou qualquer S3). Bucket privado. */
@Injectable()
export class StorageService implements OnModuleInit {
  private readonly logger = new Logger('Storage');
  private readonly client: S3Client | null;
  private readonly bucket: string;

  constructor(@Inject(ENV) env: Env) {
    this.bucket = env.S3_BUCKET;
    this.client =
      env.S3_ENDPOINT && env.S3_ACCESS_KEY && env.S3_SECRET_KEY
        ? new S3Client({
            endpoint: env.S3_ENDPOINT,
            region: env.S3_REGION,
            forcePathStyle: env.S3_FORCE_PATH_STYLE,
            credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY },
          })
        : null;
  }

  get enabled() {
    return !!this.client;
  }

  async onModuleInit() {
    if (!this.client) {
      this.logger.warn('Storage S3/MinIO não configurado: envio e recebimento de mídia desativados');
      return;
    }
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch {
      try {
        await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
        this.logger.log(`Bucket ${this.bucket} criado`);
      } catch (err) {
        this.logger.error(`Não foi possível acessar/criar o bucket ${this.bucket}: ${(err as Error).message}`);
      }
    }
  }

  private require(): S3Client {
    if (!this.client) throw new Error('Storage não configurado');
    return this.client;
  }

  buildKey(tenantId: string, folder: string, fileName = 'arquivo') {
    const safe = fileName.replace(/[^\w.\-]+/g, '_').slice(-80);
    const d = new Date();
    return `${tenantId}/${folder}/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}-${safe}`;
  }

  async put(key: string, body: Buffer, contentType: string) {
    await this.require().send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }));
    return key;
  }

  async delete(key: string) {
    await this.require().send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async get(key: string): Promise<{ stream: Readable; contentType?: string; length?: number }> {
    const res = await this.require().send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return { stream: res.Body as Readable, contentType: res.ContentType, length: res.ContentLength };
  }
}
