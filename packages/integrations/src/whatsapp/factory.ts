import type { WhatsAppProviderType } from '@lead/shared';
import { CloudApiProvider } from './cloud-api';
import { EvolutionProvider } from './evolution';
import type { WhatsAppProvider } from './types';

export interface ProviderRegistryOptions {
  metaAppSecret?: string;
  graphVersion?: string;
  evolution?: { baseUrl: string; globalApiKey: string; webhookBaseUrl: string };
}

/** Registro de provedores: novos conectores entram aqui sem tocar no atendimento. */
export class WhatsAppProviderRegistry {
  private readonly providers = new Map<WhatsAppProviderType, WhatsAppProvider>();

  constructor(opts: ProviderRegistryOptions) {
    this.providers.set('CLOUD_API', new CloudApiProvider({ appSecret: opts.metaAppSecret || '', graphVersion: opts.graphVersion }));
    if (opts.evolution?.baseUrl && opts.evolution.globalApiKey) {
      this.providers.set('EVOLUTION', new EvolutionProvider(opts.evolution));
    }
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): WhatsAppProviderRegistry {
    return new WhatsAppProviderRegistry({
      metaAppSecret: env.META_APP_SECRET,
      graphVersion: env.META_GRAPH_VERSION,
      evolution: env.EVOLUTION_API_URL
        ? {
            baseUrl: env.EVOLUTION_API_URL,
            globalApiKey: env.EVOLUTION_API_KEY || '',
            webhookBaseUrl: env.EVOLUTION_WEBHOOK_BASE_URL || 'http://api:3001',
          }
        : undefined,
    });
  }

  get(type: WhatsAppProviderType): WhatsAppProvider {
    const p = this.providers.get(type);
    if (!p) throw new Error(`Provedor WhatsApp ${type} não configurado neste ambiente`);
    return p;
  }

  has(type: WhatsAppProviderType): boolean {
    return this.providers.has(type);
  }

  evolution(): EvolutionProvider {
    return this.get('EVOLUTION') as EvolutionProvider;
  }
}
