import type { TrackerEventPayload } from './events';

/** Nomes das filas BullMQ. API produz, worker consome. */
/**
 * ID determinístico de job (deduplicação na fila). O BullMQ recusa IDs com ":" que não
 * tenham exatamente 3 partes e IDs que sejam números inteiros: por isso as partes são
 * unidas com "-" e qualquer ":" é trocado por "_", sempre com um prefixo não numérico.
 */
export function queueJobId(prefix: string, ...parts: Array<string | number>): string {
  return [prefix, ...parts].map((p) => String(p).replace(/:/g, '_')).join('-');
}

export const QUEUES = {
  TRACKING_EVENTS: 'tracking-events',
  WHATSAPP_INBOUND: 'whatsapp-inbound',
  WHATSAPP_OUTBOUND: 'whatsapp-outbound',
  CONVERSIONS: 'conversions',
  AD_SYNC: 'ad-sync',
  HEALTH_CHECKS: 'health-checks',
  MAINTENANCE: 'maintenance',
  EMAILS: 'emails',
} as const;

export interface TrackingEventJob {
  tenantId: string;
  websiteId: string;
  ip?: string;
  userAgent?: string;
  receivedAt: string;
  event: TrackerEventPayload;
}

export interface WhatsAppInboundJob {
  webhookInboxId: string;
}

export interface WhatsAppOutboundJob {
  tenantId: string;
  messageId: string;
}

export interface ConversionJob {
  tenantId: string;
  conversionEventId: string;
}

export interface AdSyncJob {
  tenantId: string;
  adAccountId: string;
  days?: number;
}

export interface HealthCheckJob {
  tenantId?: string;
  websiteId?: string;
}

/** E-mails transacionais. O worker monta o conteúdo a partir do modelo e dos dados. */
export type EmailJob =
  | { template: 'password_reset'; to: string; data: { name: string; resetUrl: string; expiresInMinutes: number } }
  | { template: 'invite'; to: string; data: { name: string; tenantName: string; invitedBy: string; acceptUrl: string; expiresInDays: number } }
  | { template: 'member_added'; to: string; data: { name: string; tenantName: string; invitedBy: string; loginUrl: string } }
  | { template: 'alert'; to: string; data: { name: string; tenantName: string; title: string; items: string[]; panelUrl: string } }
  | { template: 'test'; to: string; data: { name: string } };
