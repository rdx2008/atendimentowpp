import { z } from 'zod';
import {
  AD_PLATFORMS,
  CONSENT_MODES,
  INTEGRATION_PROVIDERS,
  LEAD_STATUSES,
  MEMBER_ROLES,
} from './enums';
import { INTERNAL_EVENTS, TRACKING_EVENT_NAMES } from './events';

const uuid = z.string().uuid();
const money = z
  .union([z.number(), z.string()])
  .transform((v) => String(v).replace(',', '.'))
  .refine((v) => /^\d{1,12}(\.\d{1,2})?$/.test(v), 'Valor monetário inválido (use até 2 casas decimais)');

// ---------- Auth ----------
export const loginSchema = z.object({
  email: z.string().email().max(255).transform((v) => v.toLowerCase().trim()),
  password: z.string().min(1).max(200),
  mfaCode: z.string().regex(/^\d{6}$/).optional(),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const switchTenantSchema = z.object({ tenantId: uuid });
export const mfaCodeSchema = z.object({ code: z.string().regex(/^\d{6}$/) });

export const passwordSchema = z
  .string()
  .min(10, 'Mínimo de 10 caracteres')
  .max(200)
  .refine((v) => /[A-Za-z]/.test(v) && /\d/.test(v), 'A senha deve conter letras e números');

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: passwordSchema,
});

// ---------- Paginação ----------
export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().max(200).optional(),
});

// ---------- Tenants (Super Admin) ----------
export const createTenantSchema = z.object({
  name: z.string().min(2).max(120),
  legalName: z.string().max(200).optional(),
  documentNumber: z.string().max(32).optional(),
  timezone: z.string().default('America/Sao_Paulo'),
  currency: z.string().length(3).default('BRL'),
  planCode: z.string().max(40).optional(),
  owner: z.object({
    name: z.string().min(2).max(120),
    email: z.string().email().transform((v) => v.toLowerCase().trim()),
    /** Opcional quando o SMTP está configurado: o proprietário recebe um convite por e-mail. */
    password: passwordSchema.optional(),
  }),
});
export const updateTenantSchema = z.object({
  name: z.string().min(2).max(120).optional(),
  legalName: z.string().max(200).nullable().optional(),
  documentNumber: z.string().max(32).nullable().optional(),
  timezone: z.string().optional(),
  currency: z.string().length(3).optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED', 'ARCHIVED']).optional(),
  planCode: z.string().max(40).nullable().optional(),
});

// ---------- Usuários e equipes ----------
// ---------- E-mail: senha, convite e notificações ----------
export const forgotPasswordSchema = z.object({
  email: z.string().email().max(255).transform((v) => v.toLowerCase().trim()),
});
export const resetPasswordSchema = z.object({
  token: z.string().min(20).max(200),
  password: passwordSchema,
});
export const acceptInviteSchema = z.object({
  token: z.string().min(20).max(200),
  password: passwordSchema,
  /** Permite ao convidado corrigir o próprio nome. */
  name: z.string().trim().min(2).max(120).optional(),
});
export const tenantNotificationsSchema = z.object({
  emailAlerts: z.boolean(),
});

// ---------- WhatsApp: código de pareamento (Evolution) ----------
export const pairingCodeSchema = z.object({
  /** Número do WhatsApp que será conectado, com DDD (o código só funciona nesse número). */
  phoneNumber: z.string().trim().min(10).max(20),
});

export const createMemberSchema = z.object({
  name: z.string().min(2).max(120),
  email: z.string().email().transform((v) => v.toLowerCase().trim()),
  password: passwordSchema.optional(),
  role: z.enum(MEMBER_ROLES).default('AGENT'),
});
export const updateMemberSchema = z.object({
  role: z.enum(MEMBER_ROLES).optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
});
export const teamSchema = z.object({
  name: z.string().min(2).max(80),
  description: z.string().max(300).optional(),
  memberIds: z.array(uuid).default([]),
});

// ---------- Sites e rastreamento ----------
const domainRe = /^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
export const createWebsiteSchema = z.object({
  name: z.string().min(2).max(120),
  domain: z
    .string()
    .transform((v) => v.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .refine((v) => domainRe.test(v), 'Domínio inválido'),
  allowedDomains: z.array(z.string()).default([]),
  timezone: z.string().default('America/Sao_Paulo'),
});
export const updateWebsiteSchema = createWebsiteSchema.partial().extend({
  status: z.enum(['ACTIVE', 'PAUSED']).optional(),
});
export const trackingConfigSchema = z.object({
  trackingEnabled: z.boolean().optional(),
  consentMode: z.enum(CONSENT_MODES).optional(),
  attributionWindowDays: z.number().int().min(1).max(365).optional(),
  waRefEnabled: z.boolean().optional(),
  waRefTemplate: z.string().max(80).optional(),
});

const touchSchema = z
  .object({
    source: z.string().max(200),
    medium: z.string().max(200),
    campaign: z.string().max(300),
    content: z.string().max(300),
    term: z.string().max(300),
    utmId: z.string().max(200),
    gclid: z.string().max(300),
    gbraid: z.string().max(300),
    wbraid: z.string().max(300),
    fbclid: z.string().max(500),
    msclkid: z.string().max(300),
    ttclid: z.string().max(300),
    referrer: z.string().max(2000),
    landingPage: z.string().max(2000),
    capturedAt: z.string().max(40),
  })
  .partial();

export const trackerEventSchema = z.object({
  eventId: z.string().min(8).max(64),
  eventName: z.enum(TRACKING_EVENT_NAMES),
  ts: z.number().int().positive(),
  visitorId: z.string().min(8).max(64),
  sessionId: z.string().min(8).max(64),
  url: z.string().max(2000),
  title: z.string().max(500).optional(),
  referrer: z.string().max(2000).optional(),
  touch: touchSchema.optional(),
  firstTouch: touchSchema.optional(),
  lastTouch: touchSchema.optional(),
  ids: z.object({ fbp: z.string().max(200), fbc: z.string().max(600), gaClientId: z.string().max(100) }).partial().optional(),
  consent: z.enum(['granted', 'denied', 'unknown']).optional(),
  props: z.record(z.union([z.string().max(500), z.number(), z.boolean(), z.null()])).optional(),
  journeyCode: z.string().max(12).optional(),
  targetPhone: z.string().max(20).optional(),
});
export const trackerBatchSchema = z.object({
  siteKey: z.string().min(8).max(64),
  events: z.array(trackerEventSchema).min(1).max(20),
});

// ---------- WhatsApp ----------
export const createWhatsappAccountSchema = z.discriminatedUnion('provider', [
  z.object({
    provider: z.literal('EVOLUTION'),
    name: z.string().min(2).max(80),
  }),
  z.object({
    provider: z.literal('CLOUD_API'),
    name: z.string().min(2).max(80),
    phoneNumber: z.string().min(8).max(20),
    phoneNumberId: z.string().min(5).max(40),
    businessAccountId: z.string().min(5).max(40),
    accessToken: z.string().min(20).max(1000),
  }),
]);
export type CreateWhatsappAccountInput = z.infer<typeof createWhatsappAccountSchema>;

export const sendMessageSchema = z
  .object({
    conversationId: uuid,
    type: z.enum(['text', 'image', 'document', 'audio', 'video', 'template']).default('text'),
    text: z.string().max(4096).optional(),
    mediaId: z.string().max(200).optional(),
    fileName: z.string().max(200).optional(),
    templateName: z.string().max(200).optional(),
    templateLanguage: z.string().max(10).optional(),
    templateParams: z.array(z.string().max(1000)).max(20).optional(),
  })
  .refine((v) => (v.type === 'text' ? !!v.text?.trim() : true), 'Texto obrigatório')
  .refine((v) => (v.type === 'template' ? !!v.templateName : true), 'Template obrigatório')
  .refine((v) => (['image', 'document', 'audio', 'video'].includes(v.type) ? !!v.mediaId : true), 'Mídia obrigatória');

export const assignConversationSchema = z.object({
  userId: uuid.nullable(),
  teamId: uuid.nullable().optional(),
});
export const conversationStatusSchema = z.object({ status: z.enum(['OPEN', 'PENDING', 'CLOSED']) });
export const quickReplySchema = z.object({
  shortcut: z.string().min(1).max(40).regex(/^[a-z0-9_-]+$/i),
  content: z.string().min(1).max(4096),
});

// ---------- CRM ----------
export const createContactSchema = z.object({
  name: z.string().max(200).optional(),
  phone: z.string().min(8).max(20),
  email: z.string().email().optional(),
  companyName: z.string().max(200).optional(),
});
export const updateContactSchema = createContactSchema.partial();

export const createLeadSchema = z.object({
  contactId: uuid.optional(),
  contact: createContactSchema.optional(),
  websiteId: uuid.optional(),
  assignedUserId: uuid.optional(),
  estimatedValue: money.optional(),
  declaredSource: z.string().max(200).optional(),
}).refine((v) => v.contactId || v.contact, 'Informe contactId ou contact');

export const updateLeadSchema = z.object({
  status: z.enum(LEAD_STATUSES).optional(),
  qualificationStatus: z.enum(['PENDING', 'QUALIFIED', 'DISQUALIFIED']).optional(),
  assignedUserId: uuid.nullable().optional(),
  assignedTeamId: uuid.nullable().optional(),
  estimatedValue: money.nullable().optional(),
  saleValue: money.nullable().optional(),
  lostReason: z.string().max(500).nullable().optional(),
  declaredSource: z.string().max(200).nullable().optional(),
}).refine((v) => v.status !== 'WON' || v.saleValue != null, {
  message: 'Informe o valor da venda ao marcar como Venda',
  path: ['saleValue'],
}).refine((v) => v.status !== 'LOST' || !!v.lostReason, {
  message: 'Informe o motivo da perda',
  path: ['lostReason'],
});

export const leadNoteSchema = z.object({ content: z.string().min(1).max(5000) });
export const quoteSchema = z.object({
  amount: money,
  description: z.string().max(2000).optional(),
  markSent: z.boolean().default(true),
});

export const leadListQuerySchema = paginationSchema.extend({
  status: z.enum(LEAD_STATUSES).optional(),
  assignedUserId: uuid.optional(),
  websiteId: uuid.optional(),
  /** Filtra leads que tenham esta etiqueta. */
  tagId: uuid.optional(),
});

// ---------- Etiquetas de lead ----------
export const hexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Cor inválida (use #rrggbb)')
  .transform((v) => v.toLowerCase());

export const leadTagSchema = z.object({
  name: z.string().trim().min(1).max(40),
  color: hexColorSchema,
  description: z.string().trim().max(200).nullable().optional(),
});
export const updateLeadTagSchema = leadTagSchema.partial();

/** Substitui o conjunto de etiquetas do lead. */
export const setLeadTagsSchema = z.object({
  tagIds: z.array(uuid).max(20).transform((ids) => [...new Set(ids)]),
});

// ---------- Marca e domínio próprio ----------
export const brandingSchema = z.object({
  primaryColor: hexColorSchema.nullable(),
});

/** Hostname completo (sem protocolo, porta ou caminho), ex.: painel.empresa.com.br */
export const customDomainSchema = z.object({
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => v.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, ''))
    .refine(
      (v) => v.length <= 253 && /^(?=.{1,253}$)(?!-)([a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/.test(v),
      'Domínio inválido. Use apenas o endereço, ex.: painel.suaempresa.com.br',
    ),
});

// ---------- Integrações e anúncios ----------
export const createAdAccountSchema = z.object({
  platform: z.enum(AD_PLATFORMS),
  externalAccountId: z.string().min(3).max(40),
  accountName: z.string().max(200).optional(),
  currency: z.string().length(3).default('BRL'),
  /** Google: { developerToken, clientId, clientSecret, refreshToken, loginCustomerId? } | Meta: { accessToken } */
  credentials: z.record(z.string().max(2000)),
});

/** Contas escolhidas após o login com Google/Facebook (IDs numéricos, sem act_ nem hífens). */
export const adOAuthConnectSchema = z.object({
  externalAccountIds: z.array(z.string().regex(/^\d{3,25}$/)).min(1).max(50),
});
export const AD_OAUTH_PROVIDERS = ['google', 'meta'] as const;
export type AdOAuthProvider = (typeof AD_OAUTH_PROVIDERS)[number];

export const createIntegrationSchema = z.object({
  provider: z.enum(INTEGRATION_PROVIDERS),
  name: z.string().min(2).max(80),
  /** GA4: { measurementId } | META_CAPI: { pixelId, testEventCode? } | GOOGLE_ADS_CONVERSIONS: { adAccountId } */
  config: z.record(z.string().max(500)),
  /** GA4: { apiSecret } | META_CAPI: { accessToken } | GOOGLE_ADS_CONVERSIONS: {} (usa credenciais da conta) */
  credentials: z.record(z.string().max(2000)).default({}),
});

export const conversionMappingSchema = z.object({
  integrationId: uuid,
  internalEvent: z.enum(INTERNAL_EVENTS),
  /** Google: resource name da conversion action | Meta: nome do evento (Lead, Purchase...) | GA4: nome do evento */
  externalName: z.string().min(2).max(300),
  enabled: z.boolean().default(true),
});

// ---------- Relatórios ----------
export const dashboardQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  leadDefinition: z.enum(['created', 'conversation_started']).default('created'),
  websiteId: uuid.optional(),
});
export type DashboardQuery = z.infer<typeof dashboardQuerySchema>;

// ---------- LGPD ----------
export const dataSubjectRequestSchema = z.object({
  contactId: uuid,
  type: z.enum(['ACCESS', 'DELETION', 'ANONYMIZATION']),
  notes: z.string().max(2000).optional(),
});
