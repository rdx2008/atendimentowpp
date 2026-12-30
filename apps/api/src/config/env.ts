import { z } from 'zod';

const bool = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3001),
  // Sem barra final: os valores são comparados com o header Origin (CORS/Socket.IO).
  APP_URL: z.string().url().transform(noTrailingSlash),
  API_PUBLIC_URL: z.string().url().transform(noTrailingSlash),
  /** Hosts adicionais permitidos no CORS do painel (separados por vírgula). */
  CORS_EXTRA_ORIGINS: z.string().optional(),
  DATABASE_URL: z.string().min(1),
  DATABASE_SYSTEM_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET precisa de ao menos 32 caracteres'),
  JWT_ACCESS_TTL: z.coerce.number().default(900),
  REFRESH_TTL_DAYS: z.coerce.number().default(14),
  ENCRYPTION_KEY: z.string().min(32),
  ENCRYPTION_KEY_PREVIOUS: z.string().optional(),
  REQUIRE_ADMIN_MFA: z
    .string()
    .optional()
    .transform((v) => v !== 'false'),
  /** Vazio = automático: cookie Secure quando APP_URL é https (domínio sslip.io do Coolify é http). */
  COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => (v === 'true' ? true : v === 'false' ? false : undefined)),
  /**
   * Proxies confiáveis para obter o IP real do cliente (express "trust proxy").
   * Padrão: redes privadas (Traefik do Coolify + proxy do Next.js na rede Docker).
   */
  TRUST_PROXY: z
    .string()
    .default('loopback, linklocal, uniquelocal')
    .transform((v) => (/^\d+$/.test(v) ? Number(v) : v)),

  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().default('lead-platform'),
  S3_ACCESS_KEY: z.string().optional(),
  S3_SECRET_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: z
    .string()
    .optional()
    .transform((v) => v !== 'false'),

  META_APP_SECRET: z.string().optional(),
  META_WEBHOOK_VERIFY_TOKEN: z.string().optional(),
  META_GRAPH_VERSION: z.string().default('v27.0'),
  /** App da Meta da plataforma (login com Facebook para contas de anúncio). META_APP_SECRET acima. */
  META_APP_ID: z.string().optional(),
  /** App OAuth do Google da plataforma (login com Google para o Google Ads). */
  GOOGLE_OAUTH_CLIENT_ID: z.string().optional(),
  GOOGLE_OAUTH_CLIENT_SECRET: z.string().optional(),
  /** Developer token da MCC da plataforma (obrigatório para qualquer chamada à API do Google Ads). */
  GOOGLE_ADS_DEVELOPER_TOKEN: z.string().optional(),
  GOOGLE_ADS_API_VERSION: z.string().default('v26'),

  EVOLUTION_API_URL: z.string().optional().transform((v) => (v ? noTrailingSlash(v) : v)),
  EVOLUTION_API_KEY: z.string().optional(),
  EVOLUTION_WEBHOOK_BASE_URL: z.string().default('http://api:3001'),

  /** SMTP para e-mails (redefinição de senha, convites, alertas). Sem SMTP_HOST, o envio fica desligado. */
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  /** true = TLS direto (porta 465). Vazio = automático pela porta. */
  SMTP_SECURE: z.string().optional(),
  /** Remetente, ex.: "Lead Platform <no-reply@seudominio.com.br>". */
  SMTP_FROM: z.string().optional(),
  /** Nome exibido nos e-mails e no autenticador (MFA). */
  PLATFORM_NAME: z.string().default('Lead Platform'),

  TRACKER_DIST_PATH: z.string().optional(),
  SENTRY_DSN: z.string().optional(),
  LOG_JSON: bool,
});

function noTrailingSlash(v: string) {
  return v.replace(/\/+$/, '');
}

export type Env = Omit<z.infer<typeof schema>, 'COOKIE_SECURE'> & { COOKIE_SECURE: boolean };

let cached: Env | null = null;

export function loadEnv(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    // Falha cedo e com mensagem clara (comum ao configurar variáveis no Coolify).
    throw new Error(`Configuração inválida da API:\n${issues}`);
  }
  const data = parsed.data;
  cached = { ...data, COOKIE_SECURE: data.COOKIE_SECURE ?? data.APP_URL.startsWith('https://') };
  return cached;
}

export const ENV = Symbol('ENV');
