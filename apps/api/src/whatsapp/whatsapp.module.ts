import { Module } from '@nestjs/common';
import { WhatsAppProviderRegistry } from '@lead/integrations';
import { ENV, Env } from '../config/env';
import { WebhooksController } from './webhooks.controller';
import { WhatsappController } from './whatsapp.controller';
import { WA_REGISTRY, WhatsappService } from './whatsapp.service';

@Module({
  controllers: [WhatsappController, WebhooksController],
  providers: [
    {
      provide: WA_REGISTRY,
      inject: [ENV],
      useFactory: (env: Env) =>
        new WhatsAppProviderRegistry({
          metaAppSecret: env.META_APP_SECRET,
          graphVersion: env.META_GRAPH_VERSION,
          evolution:
            env.EVOLUTION_API_URL && env.EVOLUTION_API_KEY
              ? { baseUrl: env.EVOLUTION_API_URL, globalApiKey: env.EVOLUTION_API_KEY, webhookBaseUrl: env.EVOLUTION_WEBHOOK_BASE_URL }
              : undefined,
        }),
    },
    WhatsappService,
  ],
  exports: [WhatsappService, WA_REGISTRY],
})
export class WhatsappModule {}
