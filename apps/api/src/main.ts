import 'reflect-metadata';
import * as Sentry from '@sentry/node';
import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { AppModule } from './app.module';
import { loadEnv } from './config/env';
import { RedisService } from './common/redis.service';
import { CustomDomainService } from './common/custom-domain.service';
import { RedisIoAdapter } from './realtime/redis-io.adapter';

// Contadores BigInt (impressões, cliques, uso) serializados como número no JSON.
(BigInt.prototype as any).toJSON = function () {
  return Number(this);
};

async function bootstrap() {
  const env = loadEnv();
  if (env.SENTRY_DSN) Sentry.init({ dsn: env.SENTRY_DSN, environment: env.NODE_ENV, tracesSampleRate: 0.05 });

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true, // necessário para validar a assinatura dos webhooks da Meta
    logger: new ConsoleLogger({ json: env.LOG_JSON || env.NODE_ENV === 'production', prefix: 'api' }),
  });

  app.set('trust proxy', env.TRUST_PROXY); // atrás do Traefik/Caddy do Coolify
  app.disable('x-powered-by');
  app.use(
    helmet({
      // O tracker é carregado por sites de terceiros.
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      contentSecurityPolicy: false,
    }),
  );
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '1mb' });
  app.useBodyParser('text', { type: 'text/plain', limit: '64kb' });

  // CORS: rotas públicas de rastreamento aceitam qualquer origem (validada por site no serviço);
  // o restante só aceita o painel.
  // Painel: APP_URL, CORS_EXTRA_ORIGINS e os domínios próprios ativos das empresas.
  const domains = app.get(CustomDomainService);
  app.enableCors((req: any, cb) => {
    const origin = req.header('Origin');
    if (String(req.url).startsWith('/api/v1/tracking/')) return cb(null, { origin: true, credentials: false, methods: ['GET', 'POST'], maxAge: 86400 });
    domains
      .isAllowedOrigin(origin)
      .then((ok) => cb(null, { origin: ok, credentials: true, maxAge: 600 }))
      .catch(() => cb(null, { origin: false }));
  });

  app.setGlobalPrefix('api/v1');

  // Script do tracker servido pela API (domínio "cdn" aponta para este serviço).
  const trackerPath = env.TRACKER_DIST_PATH || resolve(__dirname, '../../tracker/dist/tracker.min.js');
  const express = app.getHttpAdapter().getInstance();
  express.get(['/tracker.min.js', '/api/v1/tracker.min.js'], (_req: any, res: any) => {
    if (!existsSync(trackerPath)) return res.status(404).type('text/plain').send('tracker não compilado');
    const body = readFileSync(trackerPath);
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
    res.setHeader('ETag', `"${createHash('sha1').update(body).digest('hex')}"`);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.send(body);
  });

  const redis = app.get(RedisService);
  app.useWebSocketAdapter(new RedisIoAdapter(app, redis.duplicate(), redis.duplicate()));
  app.enableShutdownHooks();

  await app.listen(env.PORT, '0.0.0.0');
}

bootstrap().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err?.message || err);
  process.exit(1);
});
