/**
 * Espelho dos enums do Prisma para uso no frontend e no tracker,
 * sem depender do client do banco.
 */
export const MEMBER_ROLES = ['OWNER', 'ADMIN', 'MANAGER', 'AGENT', 'VIEWER'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const LEAD_STATUSES = ['NEW', 'IN_PROGRESS', 'QUALIFIED', 'QUOTE_SENT', 'WON', 'LOST'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  NEW: 'Novo',
  IN_PROGRESS: 'Em atendimento',
  QUALIFIED: 'Qualificado',
  QUOTE_SENT: 'Orçamento enviado',
  WON: 'Venda',
  LOST: 'Perdido',
};

export const CLOSED_LEAD_STATUSES: LeadStatus[] = ['WON', 'LOST'];

export const WHATSAPP_PROVIDERS = ['CLOUD_API', 'EVOLUTION'] as const;
export type WhatsAppProviderType = (typeof WHATSAPP_PROVIDERS)[number];

export const CONNECTION_STATUSES = [
  'PENDING',
  'QR_REQUIRED',
  'CONNECTING',
  'CONNECTED',
  'DISCONNECTED',
  'ERROR',
] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

export const ATTRIBUTION_STATUSES = ['CONFIRMED', 'PARTIAL', 'UNKNOWN'] as const;
export type AttributionStatus = (typeof ATTRIBUTION_STATUSES)[number];

export const AD_PLATFORMS = ['GOOGLE_ADS', 'META_ADS'] as const;
export type AdPlatform = (typeof AD_PLATFORMS)[number];

export const INTEGRATION_PROVIDERS = ['GA4', 'META_CAPI', 'GOOGLE_ADS_CONVERSIONS'] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

export const CONSENT_MODES = ['DISABLED', 'OPTIONAL', 'REQUIRED'] as const;
export type ConsentMode = (typeof CONSENT_MODES)[number];
