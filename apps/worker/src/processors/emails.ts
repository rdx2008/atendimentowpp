import { Job, UnrecoverableError } from 'bullmq';
import { isPermanentSmtpError, maskEmail, renderEmail, sha256Hex } from '@lead/integrations';
import { EmailJob, QUEUES } from '@lead/shared';
import type { WorkerContext } from '../context';

const TEMPLATES = new Set<EmailJob['template']>(['password_reset', 'invite', 'member_added', 'alert', 'test']);

/** Mesmas opções usadas pela API ao enfileirar e-mails. */
export const EMAIL_JOB_OPTIONS = { attempts: 5, backoff: { type: 'exponential', delay: 30000 }, removeOnComplete: 1000 } as const;

/** Intervalo mínimo entre alertas iguais por e-mail para a mesma empresa. */
const ALERT_DEDUPE_SECONDS = 6 * 3600;

/** Troca endereços de e-mail por versões mascaradas (mensagens de erro do SMTP citam o destinatário). */
function scrubEmails(text: string): string {
  return text.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, (m) => maskEmail(m));
}

/**
 * Monta e envia um e-mail transacional. Erros transitórios do SMTP são relançados para o
 * BullMQ tentar de novo; destinatário recusado encerra o job sem novas tentativas.
 * Nunca registra o corpo nem os links (redefinição de senha e convite dão acesso à conta).
 */
export async function processEmail(ctx: WorkerContext, job: Job<EmailJob>) {
  const mailer = ctx.mailer;
  if (!mailer) throw new Error('Envio de e-mail não configurado (defina SMTP_HOST)');
  const data = job.data;
  if (!data || !TEMPLATES.has(data.template) || typeof data.to !== 'string' || !data.to.includes('@')) {
    throw new UnrecoverableError('Job de e-mail inválido');
  }
  const to = maskEmail(data.to);
  const msg = renderEmail(data, { platformName: mailer.platformName });

  let info: Awaited<ReturnType<typeof mailer.send>>;
  try {
    info = await mailer.send({ to: data.to, subject: msg.subject, html: msg.html, text: msg.text });
  } catch (err: any) {
    const detail = scrubEmails(String(err?.response || err?.message || err)).slice(0, 300);
    if (isPermanentSmtpError(err)) {
      ctx.log.warn({ template: data.template, to, code: err?.responseCode }, 'e-mail recusado pelo servidor SMTP');
      throw new UnrecoverableError(`Destinatário recusado pelo servidor SMTP: ${detail}`);
    }
    throw new Error(`Falha no envio SMTP: ${detail}`);
  }
  if (!info.accepted.length && info.rejected.length) {
    throw new UnrecoverableError('Destinatário recusado pelo servidor SMTP');
  }
  ctx.log.info({ template: data.template, to, messageId: info.messageId, attempt: job.attemptsMade + 1 }, 'e-mail enviado');
  return { template: data.template, messageId: info.messageId };
}

export interface TenantAlert {
  /** Identifica o alerta para deduplicação (o mesmo key não gera novo e-mail em 6 h). */
  key: string;
  title: string;
  items: string[];
  /**
   * Opcional: chave de cada item (mesma ordem de `items`). Com ela, a deduplicação é por
   * item: o e-mail leva só os itens sem aviso nas últimas 6 h e não é enviado se nenhum
   * for novo. Sem ela, `key` deduplica o alerta inteiro.
   */
  itemKeys?: string[];
  /** Caminho no painel, ex.: "/tags". */
  path: string;
}

/**
 * Avisa por e-mail os proprietários e admins ativos da empresa. Respeita a preferência
 * da empresa (notifyEmailAlerts) e deduplica por 6 h no Redis (por alerta ou, com
 * `itemKeys`, por item). Nunca lança: falhar o
 * alerta não pode derrubar o monitoramento nem o envio de conversões.
 */
export async function sendTenantAlert(ctx: WorkerContext, tenantId: string, alert: TenantAlert): Promise<number> {
  if (!ctx.mailer || !alert.items.length) return 0;
  try {
    const tenant = await ctx.system.tenant.findUnique({
      where: { id: tenantId },
      select: { name: true, status: true, notifyEmailAlerts: true, customDomain: true, customDomainStatus: true },
    });
    if (!tenant || tenant.status !== 'ACTIVE' || !tenant.notifyEmailAlerts) return 0;

    const prefix = `alertmail:${tenantId}:${alert.key}`;
    // Chaves gravadas nesta chamada: liberadas se o agendamento falhar.
    const claimed: string[] = [];
    const claim = async (dedupeKey: string) => {
      const ok = (await ctx.redis.set(dedupeKey, '1', 'EX', ALERT_DEDUPE_SECONDS, 'NX')) === 'OK';
      if (ok) claimed.push(dedupeKey);
      return ok;
    };

    try {
      let pending: string[];
      if (alert.itemKeys) {
        const fresh = new Map<string, boolean>();
        pending = [];
        for (let i = 0; i < alert.items.length; i++) {
          const dedupeKey = `${prefix}:${alertKey([alert.itemKeys[i] ?? alert.items[i]])}`;
          let isNew = fresh.get(dedupeKey);
          if (isNew === undefined) fresh.set(dedupeKey, (isNew = await claim(dedupeKey)));
          if (isNew) pending.push(alert.items[i]);
        }
      } else {
        pending = (await claim(prefix)) ? alert.items : [];
      }
      if (!pending.length) return 0;

      const members = await ctx.system.tenantUser.findMany({
        where: { tenantId, status: 'ACTIVE', role: { in: ['OWNER', 'ADMIN'] }, user: { status: 'ACTIVE' } },
        select: { user: { select: { name: true, email: true } } },
      });
      if (!members.length) return 0;
      // Domínio próprio ativo: o link abre o painel com a marca da empresa.
      const base = tenant.customDomain && tenant.customDomainStatus === 'ACTIVE' ? `https://${tenant.customDomain}` : ctx.appUrl;
      const panelUrl = `${base}${alert.path.startsWith('/') ? alert.path : `/${alert.path}`}`;
      const items = pending.slice(0, 50).map((i) => String(i).slice(0, 500));
      await ctx.queue(QUEUES.EMAILS).addBulk(
        members.map(({ user }) => {
          const data: EmailJob = {
            template: 'alert',
            to: user.email,
            data: { name: user.name, tenantName: tenant.name, title: alert.title, items, panelUrl },
          };
          return { name: data.template, data, opts: { ...EMAIL_JOB_OPTIONS } };
        }),
      );
      ctx.log.info({ tenantId, key: alert.key, items: items.length, recipients: members.length }, 'alerta por e-mail agendado');
      return members.length;
    } catch (err) {
      // Libera a deduplicação para a próxima verificação tentar de novo.
      if (claimed.length) await ctx.redis.del(...claimed).catch(() => undefined);
      throw err;
    }
  } catch (err: any) {
    ctx.log.warn({ tenantId, key: alert.key, err: err?.message }, 'falha ao agendar alerta por e-mail');
    return 0;
  }
}

/** Chave estável para um conjunto de itens (independe da ordem). */
export function alertKey(parts: string[]): string {
  return sha256Hex([...new Set(parts)].sort().join('\n')).slice(0, 32);
}
