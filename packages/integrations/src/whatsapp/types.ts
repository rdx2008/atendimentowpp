import type { ConnectionStatus, WhatsAppProviderType } from '@lead/shared';

export type NormalizedMessageType =
  | 'TEXT'
  | 'IMAGE'
  | 'AUDIO'
  | 'VIDEO'
  | 'DOCUMENT'
  | 'STICKER'
  | 'LOCATION'
  | 'CONTACT'
  | 'TEMPLATE'
  | 'REACTION'
  | 'UNKNOWN';

/** Conta já com credenciais descriptografadas. Nunca serializar. */
export interface ProviderAccount {
  id: string;
  tenantId: string;
  provider: WhatsAppProviderType;
  phoneNumber?: string | null;
  phoneNumberId?: string | null;
  businessAccountId?: string | null;
  instanceName?: string | null;
  webhookToken?: string | null;
  credentials: Record<string, string>;
}

export interface SendResult {
  providerMessageId: string;
  raw?: unknown;
}

export interface MediaInput {
  type: 'image' | 'document' | 'audio' | 'video';
  buffer: Buffer;
  mimeType: string;
  fileName?: string;
  caption?: string;
}

export interface TemplateInput {
  name: string;
  language: string;
  params: string[];
}

export interface WebhookRequest {
  headers: Record<string, string | string[] | undefined>;
  rawBody: Buffer;
  /** Token presente no caminho da URL (Evolution). */
  pathToken?: string;
}

export interface AdReferral {
  ctwaClid?: string;
  sourceId?: string;
  sourceUrl?: string;
  sourceType?: string;
  headline?: string;
}

export interface NormalizedMessage {
  providerMessageId: string;
  direction: 'INBOUND' | 'OUTBOUND';
  /** Mensagem enviada pelo próprio número (celular ou API). */
  fromMe: boolean;
  contactPhone: string | null;
  contactWaId: string | null;
  contactLid?: string | null;
  contactName?: string | null;
  type: NormalizedMessageType;
  text?: string | null;
  media?: { providerRef: string; mimeType?: string; fileName?: string };
  timestamp: Date;
  referral?: AdReferral;
}

export interface NormalizedStatus {
  providerMessageId: string;
  status: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';
  timestamp: Date;
  error?: string;
}

export type NormalizedEvent =
  | { kind: 'message'; message: NormalizedMessage }
  | { kind: 'status'; status: NormalizedStatus }
  | { kind: 'connection'; status: ConnectionStatus; reason?: string; phoneNumber?: string | null }
  | { kind: 'qrcode'; base64: string; pairingCode?: string | null }
  | { kind: 'ignored'; reason: string };

export interface ConnectOptions {
  /**
   * Conectar por código de pareamento em vez de QR Code (Evolution): número do
   * WhatsApp que será conectado, só dígitos com DDI (ex.: 5511987654321).
   */
  pairingPhone?: string;
}

export interface ConnectResult {
  status: ConnectionStatus;
  qrCodeBase64?: string | null;
  /** Código de 8 caracteres para "Conectar com número de telefone" (Evolution). */
  pairingCode?: string | null;
  /** Motivo informado pela Evolution quando o WhatsApp recusou gerar o código. */
  pairingCodeError?: string | null;
  phoneNumber?: string | null;
  /** Credenciais geradas pelo provedor (ex.: apikey da instância Evolution). */
  credentials?: Record<string, string>;
}

export interface DownloadedMedia {
  buffer: Buffer;
  mimeType: string;
  fileName?: string;
}

/**
 * Contrato comum dos provedores (seção 6.1). A lógica de cada fornecedor fica
 * isolada aqui; o módulo de atendimento só conhece esta interface.
 */
export interface WhatsAppProvider {
  readonly type: WhatsAppProviderType;
  /** `opts.pairingPhone` só é usado pela Evolution; a Cloud API ignora. */
  connect(account: ProviderAccount, opts?: ConnectOptions): Promise<ConnectResult>;
  getConnectionState(account: ProviderAccount): Promise<{ status: ConnectionStatus; phoneNumber?: string | null }>;
  disconnect(account: ProviderAccount): Promise<void>;
  remove(account: ProviderAccount): Promise<void>;
  sendText(account: ProviderAccount, phone: string, message: string): Promise<SendResult>;
  sendMedia(account: ProviderAccount, phone: string, media: MediaInput): Promise<SendResult>;
  sendTemplate(account: ProviderAccount, phone: string, template: TemplateInput): Promise<SendResult>;
  validateWebhook(request: WebhookRequest, account?: ProviderAccount): Promise<boolean>;
  normalizeWebhook(payload: unknown, account: ProviderAccount): Promise<NormalizedEvent[]>;
  downloadMedia(account: ProviderAccount, providerRef: string): Promise<DownloadedMedia>;
  /** Exige janela de 24h / template fora dela. */
  readonly enforcesServiceWindow: boolean;
}
