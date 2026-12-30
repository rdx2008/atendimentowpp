import nodemailer, { type Transporter } from 'nodemailer';

/** Configuração SMTP lida das variáveis SMTP_*. O envio fica desligado sem SMTP_HOST. */
export interface MailerConfig {
  host: string;
  port: number;
  secure: boolean;
  /** Recusa enviar sem STARTTLS (evita que um intermediário remova o STARTTLS e capture a senha). */
  requireTLS: boolean;
  user?: string;
  password?: string;
  from: string;
  platformName: string;
}

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface Mailer {
  readonly from: string;
  readonly platformName: string;
  send(msg: MailMessage): Promise<{ messageId: string; accepted: string[]; rejected: string[] }>;
  /** Testa conexão e autenticação com o servidor SMTP. */
  verify(): Promise<void>;
  close(): void;
}

type Env = Record<string, string | undefined>;

const clean = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);

export function platformNameFromEnv(env: Env = process.env): string {
  return clean(env.PLATFORM_NAME) || 'Lead Platform';
}

export function emailEnabledFromEnv(env: Env = process.env): boolean {
  return !!clean(env.SMTP_HOST);
}

/**
 * Remetente: SMTP_FROM, ou "<PLATFORM_NAME>" <SMTP_USER>. Sem usuário SMTP (relay sem
 * autenticação), usa no-reply@<SMTP_HOST>.
 */
export function mailFromEnv(env: Env = process.env): string | null {
  const host = clean(env.SMTP_HOST);
  if (!host) return null;
  const explicit = clean(env.SMTP_FROM);
  if (explicit) return explicit;
  const name = platformNameFromEnv(env).replace(/["\\\r\n]/g, '');
  const user = clean(env.SMTP_USER);
  const address = user && user.includes('@') ? user : `no-reply@${host}`;
  return `"${name}" <${address}>`;
}

export function mailerConfigFromEnv(env: Env = process.env): MailerConfig | null {
  const host = clean(env.SMTP_HOST);
  if (!host) return null;
  const port = Number(clean(env.SMTP_PORT) || 587);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('SMTP_PORT inválida');
  const secureFlag = clean(env.SMTP_SECURE)?.toLowerCase();
  const user = clean(env.SMTP_USER);
  // SMTP_SECURE: vazio = automático (TLS direto na porta 465; nas demais, STARTTLS);
  // "true" = TLS direto; "false" = STARTTLS; "none" = sem exigir TLS (só para relay local
  // confiável, ex.: Mailpit). Com autenticação (SMTP_USER) e sem TLS direto, o STARTTLS é
  // obrigatório: se o servidor não oferecer, o envio falha em vez de mandar a senha e os
  // links de redefinição/convite em texto puro. Sem autenticação, segue o STARTTLS oportunista.
  const secure = secureFlag === 'true' || (secureFlag !== 'false' && secureFlag !== 'none' && port === 465);
  return {
    host,
    port,
    secure,
    requireTLS: !secure && !!user && secureFlag !== 'none',
    user,
    password: user ? env.SMTP_PASSWORD ?? '' : undefined,
    from: mailFromEnv(env)!,
    platformName: platformNameFromEnv(env),
  };
}

export function createMailerFromConfig(config: MailerConfig): Mailer {
  const transport: Transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: config.requireTLS,
    auth: config.user ? { user: config.user, pass: config.password ?? '' } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    pool: true,
    maxConnections: 3,
  });
  return {
    from: config.from,
    platformName: config.platformName,
    async send(msg) {
      const info = await transport.sendMail({ from: config.from, to: msg.to, subject: msg.subject, html: msg.html, text: msg.text });
      const addr = (a: unknown) => (typeof a === 'string' ? a : (a as { address?: string })?.address ?? '');
      return {
        messageId: String(info.messageId ?? ''),
        accepted: ((info.accepted as unknown[]) ?? []).map(addr),
        rejected: ((info.rejected as unknown[]) ?? []).map(addr),
      };
    },
    async verify() {
      await transport.verify();
    },
    close() {
      transport.close();
    },
  };
}

/** Cria o cliente SMTP a partir das variáveis de ambiente; null quando SMTP_HOST não está definido. */
export function createMailer(env: Env = process.env): Mailer | null {
  const config = mailerConfigFromEnv(env);
  return config ? createMailerFromConfig(config) : null;
}

/** Erro SMTP definitivo (destinatário recusado): repetir o envio não adianta. */
export function isPermanentSmtpError(err: unknown): boolean {
  const e = err as { responseCode?: number; command?: string; code?: string } | null;
  if (!e) return false;
  if (e.code === 'EENVELOPE') return true;
  return typeof e.responseCode === 'number' && e.responseCode >= 550 && e.responseCode <= 553 && e.command === 'RCPT TO';
}

/** Mascara o endereço para logs: jo***@empresa.com.br. */
export function maskEmail(email: string): string {
  const [local, domain] = String(email).split('@');
  if (!domain) return '***';
  return `${local.slice(0, 2)}***@${domain}`;
}
