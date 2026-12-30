import type {
  AttributionStatus,
  ConnectionStatus,
  CustomDomainStatus,
  LeadStatus,
  MemberRole,
  WhatsAppProviderType,
} from '@lead/shared';

export type Money = string | number | null;

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface TenantSummary {
  id: string;
  name: string;
  logoUrl?: string | null;
  /** Cor principal da marca (#rrggbb) ou null para o visual padrão. */
  brandPrimaryColor?: string | null;
  timezone: string;
  currency: string;
}

export interface Membership {
  tenantId: string;
  role: MemberRole;
  tenant: TenantSummary;
}

export interface MeResponse {
  user: {
    id: string;
    name: string;
    email: string;
    isSuperAdmin: boolean;
    mfaEnabled: boolean;
    lastLoginAt: string | null;
  };
  role: MemberRole | null;
  activeTenant: TenantSummary | null;
  memberships: Membership[];
  mfaSetupRequired: boolean;
  /** Empresa dona do domínio próprio em que o painel foi aberto (null no endereço principal). */
  domainTenant?: { id: string; name: string } | null;
}

// ------------------------------------------------------------ etiquetas
/** Etiqueta como aparece nos leads. */
export interface LeadTagRef {
  id: string;
  name: string;
  color: string;
}

export interface LeadTag extends LeadTagRef {
  description: string | null;
  leadCount: number;
  createdAt: string;
  updatedAt: string;
}

// ------------------------------------------------- marca e domínio próprio
/** GET /branding (público), resolvido pelo host do navegador. */
export interface PublicBranding {
  tenantId: string | null;
  name: string | null;
  logoUrl: string | null;
  primaryColor: string | null;
}

export interface CustomDomainState {
  domain: string | null;
  status: CustomDomainStatus | null;
  message: string | null;
  checkedAt: string | null;
  activatedAt: string | null;
  /** Registro TXT que comprova a propriedade do domínio. */
  txt: { name: string; value: string } | null;
  dns: { cnameTarget: string; ips: string[] };
}

export interface TenantBranding {
  name: string;
  logoUrl: string | null;
  primaryColor: string | null;
  domain: CustomDomainState;
}

export interface CustomDomainRow {
  id: string;
  name: string;
  customDomain: string | null;
  customDomainStatus: CustomDomainStatus | null;
  customDomainMessage: string | null;
  customDomainCheckedAt: string | null;
  customDomainActivatedAt: string | null;
}

export interface CustomDomainsOverview {
  items: CustomDomainRow[];
  coolifyDomains: string;
  dns: { cnameTarget: string; ips: string[] };
}

// ------------------------------------------- integrações / contas de anúncio
export type AdPlatform = 'GOOGLE_ADS' | 'META_ADS';
/** Provedor do login OAuth das contas de anúncio (rota /ad-oauth/:provider). */
export type AdOAuthProvider = 'google' | 'meta';

export interface AdAccount {
  id: string;
  platform: AdPlatform;
  externalAccountId: string;
  accountName: string | null;
  currency: string;
  connectionStatus: string;
  statusReason: string | null;
  lastSyncAt: string | null;
  createdAt: string;
  /** OAUTH = conectada pelo login Google/Facebook; MANUAL = credenciais coladas. */
  authMethod: 'OAUTH' | 'MANUAL';
  /** Quando as credenciais deixam de valer (token de longa duração da Meta). */
  credentialsExpireAt: string | null;
  /** E-mail Google ou nome no Facebook de quem fez o login. */
  connectedIdentity: string | null;
  connectedAt: string | null;
  connectedBy: string | null;
}

export interface IntegrationConfig {
  id: string;
  provider: 'GA4' | 'META_CAPI' | 'GOOGLE_ADS_CONVERSIONS';
  name: string;
  configJson: Record<string, string>;
  status: 'ACTIVE' | 'INACTIVE' | 'ERROR';
  statusReason: string | null;
  lastSyncAt: string | null;
  lastSuccessAt: string | null;
  createdAt: string;
}

export interface ConversionMapping {
  id: string;
  integrationId: string;
  internalEvent: string;
  externalName: string;
  enabled: boolean;
}

export interface IntegrationsOverview {
  integrations: IntegrationConfig[];
  adAccounts: AdAccount[];
  mappings: ConversionMapping[];
}

export interface AdOAuthProviderStatus {
  enabled: boolean;
  /** Variáveis de ambiente que faltam configurar na plataforma. */
  missing: string[];
  /** URL de retorno a cadastrar no app do Google Cloud / Meta. */
  redirectUri: string;
}

/** GET /ad-oauth/providers */
export type AdOAuthProviders = Record<AdOAuthProvider, AdOAuthProviderStatus>;

export interface AdOAuthPendingAccount {
  externalAccountId: string;
  name: string | null;
  currency: string | null;
  alreadyConnected: boolean;
  warning?: string;
  testAccount?: boolean;
  /** Google: MCC usado para acessar a conta. */
  loginCustomerId?: string;
  /** Meta: 1 = ativa. */
  accountStatus?: number | null;
  businessName?: string | null;
}

/** GET /ad-oauth/pending/:id */
export interface AdOAuthPending {
  provider: AdOAuthProvider;
  identity: string | null;
  expiresAt: string | null;
  accounts: AdOAuthPendingAccount[];
}

/** GET /ad-accounts/:id/conversion-actions (Google Ads). */
export interface GoogleConversionAction {
  resourceName: string;
  name: string;
  type: string;
  category: string | null;
  uploadable: boolean;
}

export interface Contact {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  companyName?: string | null;
  consentStatus?: string;
  anonymizedAt?: string | null;
  createdAt?: string;
  _count?: { leads: number };
}

export interface Attribution {
  id: string;
  attributionType: 'FIRST_TOUCH' | 'LAST_NON_DIRECT' | 'CONVERSION_SESSION' | 'DECLARED' | 'CTWA';
  confidence: AttributionStatus;
  source: string | null;
  medium: string | null;
  campaign: string | null;
  adGroup?: string | null;
  keyword?: string | null;
  content?: string | null;
  gclid?: string | null;
  gbraid?: string | null;
  wbraid?: string | null;
  fbclid?: string | null;
  fbc?: string | null;
  fbp?: string | null;
  gaClientId?: string | null;
  ctwaClid?: string | null;
  adSourceId?: string | null;
  adSourceUrl?: string | null;
  landingPage?: string | null;
  capturedAt: string;
}

export interface Lead {
  id: string;
  contactId: string;
  websiteId: string | null;
  whatsappAccountId: string | null;
  assignedUserId: string | null;
  assignedTeamId: string | null;
  status: LeadStatus;
  qualificationStatus: 'PENDING' | 'QUALIFIED' | 'DISQUALIFIED';
  attributionStatus: AttributionStatus;
  declaredSource: string | null;
  estimatedValue: Money;
  saleValue: Money;
  currency: string;
  lostReason: string | null;
  firstMessageAt: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  contact?: Contact;
  attributions?: Attribution[];
  /** Etiquetas (ordenadas por nome). */
  tags?: LeadTagRef[];
}

export interface ConversionDelivery {
  id: string;
  integrationId: string;
  platform: string;
  externalName: string | null;
  deliveryStatus: 'PENDING' | 'SENT' | 'ACCEPTED' | 'REJECTED' | 'FAILED' | 'SKIPPED';
  skipReason: string | null;
  attemptCount: number;
  lastAttemptAt: string | null;
  responseJson?: unknown;
  createdAt: string;
}

export interface ConversionEvent {
  id: string;
  leadId: string;
  eventName: string;
  eventId: string;
  conversionValue: Money;
  currency: string;
  occurredAt: string;
  status: string;
  deliveries: ConversionDelivery[];
}

export interface LeadDetail extends Lead {
  contact: Contact;
  attributions: Attribution[];
  statusHistory: { id: string; previousStatus: LeadStatus | null; newStatus: LeadStatus; changedBy: string | null; changedAt: string }[];
  notes: { id: string; userId: string | null; content: string; createdAt: string }[];
  quotes: { id: string; amount: Money; currency: string; description: string | null; status: string; sentAt: string | null; createdAt: string }[];
  conversions: ConversionEvent[];
  conversations: { id: string; status: ConversationStatus; whatsappAccountId: string; lastMessageAt: string | null; leadId: string | null }[];
}

export type ConversationStatus = 'OPEN' | 'PENDING' | 'CLOSED';

export interface WhatsAppAccountSummary {
  id: string;
  name: string;
  phoneNumber: string | null;
  provider: WhatsAppProviderType;
  connectionStatus: ConnectionStatus;
}

export interface Conversation {
  id: string;
  whatsappAccountId: string;
  contactId: string;
  leadId: string | null;
  assignedUserId: string | null;
  status: ConversationStatus;
  unreadCount: number;
  lastMessageAt: string | null;
  lastInboundAt: string | null;
  lastMessagePreview: string | null;
  windowExpiresAt: string | null;
  createdAt: string;
  whatsappAccount?: WhatsAppAccountSummary;
  contact?: Pick<Contact, 'id' | 'name' | 'phone'> | null;
  lead?: { id: string; status: LeadStatus; attributionStatus: AttributionStatus; attributions?: Attribution[] } | null;
}

export type MessageType =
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

export interface Message {
  id: string;
  conversationId: string;
  direction: 'INBOUND' | 'OUTBOUND';
  messageType: MessageType;
  content: string | null;
  mediaStorageKey: string | null;
  mediaMimeType: string | null;
  mediaFileName: string | null;
  deliveryStatus: 'PENDING' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'RECEIVED';
  errorMessage: string | null;
  sentByUserId: string | null;
  sentFromDevice?: boolean;
  sentAt: string | null;
  receivedAt: string | null;
  createdAt: string;
}

export interface Member {
  id: string;
  userId: string;
  name: string;
  email: string;
  lastLoginAt: string | null;
  mfaEnabled: boolean;
  role: MemberRole;
  status: 'ACTIVE' | 'DISABLED';
  userStatus: string;
  /** Convidado por e-mail que ainda não definiu a senha. */
  invitePending?: boolean;
}

// ------------------------------------------------------------------ e-mail
/** GET /email/status — `from` só vem para o Super Admin. */
export interface EmailStatus {
  enabled: boolean;
  from: string | null;
}

/** GET/PATCH /tenant/notifications */
export interface TenantNotifications {
  emailAlerts: boolean;
  emailEnabled: boolean;
}

export interface QuickReply {
  id: string;
  shortcut: string;
  content: string;
}

export interface WhatsAppAccount extends WhatsAppAccountSummary {
  phoneNumberId: string | null;
  businessAccountId: string | null;
  instanceName: string | null;
  statusReason: string | null;
  lastConnectedAt: string | null;
  lastEventAt: string | null;
  createdAt: string;
}

export interface Website {
  id: string;
  name: string;
  domain: string;
  siteKey: string;
  allowedDomains: string[];
  status: 'ACTIVE' | 'PAUSED';
  timezone: string;
  lastEventAt: string | null;
  createdAt: string;
  snippet: string;
  config: {
    trackingEnabled: boolean;
    consentMode: 'DISABLED' | 'OPTIONAL' | 'REQUIRED';
    attributionWindowDays: number;
    waRefEnabled: boolean;
    waRefTemplate: string;
  } | null;
}
