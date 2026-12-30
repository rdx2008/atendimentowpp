import type { EmailJob } from '@lead/shared';

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export interface RenderOptions {
  platformName: string;
}

/** Escapa texto para HTML (conteúdo e atributos). */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Só links http(s) viram botão; qualquer outra coisa é descartada. */
function safeUrl(url: string): string | null {
  try {
    const u = new URL(String(url));
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Remove quebras de linha do assunto (evita injeção de cabeçalho) e limita o tamanho. */
function subjectLine(s: string): string {
  return s.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const MAX_ALERT_ITEMS = 20;

interface Block {
  /** Parágrafos de texto (já como texto puro; o layout escapa). */
  paragraphs: string[];
  button?: { label: string; url: string };
  list?: string[];
  after?: string[];
}

interface Content {
  subject: string;
  preheader: string;
  heading: string;
  greetingName: string;
  body: Block;
  footer: string;
}

function contentFor(job: EmailJob, platform: string): Content {
  switch (job.template) {
    case 'password_reset': {
      const d = job.data;
      const minutes = d.expiresInMinutes;
      return {
        subject: `Redefinição de senha — ${platform}`,
        preheader: 'Use o link para criar uma nova senha.',
        heading: 'Redefinir sua senha',
        greetingName: d.name,
        body: {
          paragraphs: [`Recebemos um pedido para redefinir a senha da sua conta na ${platform}.`, 'Clique no botão abaixo para criar uma nova senha:'],
          button: { label: 'Criar nova senha', url: d.resetUrl },
          after: [
            `O link vale por ${plural(minutes, 'minuto', 'minutos')} e só pode ser usado uma vez.`,
            'Se você não pediu a redefinição, ignore este e-mail: sua senha continua a mesma.',
          ],
        },
        footer: `Você recebeu este e-mail porque foi solicitada a redefinição de senha da sua conta na ${platform}.`,
      };
    }
    case 'invite': {
      const d = job.data;
      return {
        subject: `${d.invitedBy} convidou você para ${d.tenantName}`,
        preheader: `Conclua seu cadastro para acessar ${d.tenantName}.`,
        heading: 'Você recebeu um convite',
        greetingName: d.name,
        body: {
          paragraphs: [
            `${d.invitedBy} convidou você para acessar a empresa ${d.tenantName} na ${platform}.`,
            'Para aceitar, clique no botão abaixo e defina sua senha:',
          ],
          button: { label: 'Aceitar convite', url: d.acceptUrl },
          after: [`O convite vale por ${plural(d.expiresInDays, 'dia', 'dias')}. Se você não esperava este convite, ignore este e-mail.`],
        },
        footer: `Você recebeu este e-mail porque ${d.invitedBy} convidou este endereço para a empresa ${d.tenantName} na ${platform}.`,
      };
    }
    case 'member_added': {
      const d = job.data;
      return {
        subject: `Você foi adicionado(a) a ${d.tenantName}`,
        preheader: `Agora você tem acesso a ${d.tenantName}.`,
        heading: 'Novo acesso liberado',
        greetingName: d.name,
        body: {
          paragraphs: [
            `${d.invitedBy} adicionou você à empresa ${d.tenantName} na ${platform}.`,
            'Entre com o seu e-mail e a senha que você já usa:',
          ],
          button: { label: 'Acessar o painel', url: d.loginUrl },
        },
        footer: `Você recebeu este e-mail porque este endereço foi adicionado à empresa ${d.tenantName} na ${platform}.`,
      };
    }
    case 'alert': {
      const d = job.data;
      const items = (d.items ?? []).filter((i) => i != null && String(i).trim() !== '').map(String);
      const shown = items.slice(0, MAX_ALERT_ITEMS);
      const rest = items.length - shown.length;
      return {
        subject: `${d.title} — ${d.tenantName}`,
        preheader: items.length ? plural(items.length, 'ocorrência', 'ocorrências') : d.title,
        heading: d.title,
        greetingName: d.name,
        body: {
          paragraphs: [`Detectamos ${items.length ? plural(items.length, 'problema', 'problemas') : 'um problema'} na empresa ${d.tenantName}:`],
          list: rest > 0 ? [...shown, `… e mais ${rest}`] : shown,
          button: { label: 'Ver no painel', url: d.panelUrl },
          after: ['Enquanto o problema continuar, você receberá no máximo um aviso a cada 6 horas.'],
        },
        footer: `Você recebeu este e-mail porque é proprietário(a) ou administrador(a) da empresa ${d.tenantName} e os alertas por e-mail estão ativados. Para desativá-los, acesse Configurações no painel.`,
      };
    }
    case 'test': {
      const d = job.data;
      return {
        subject: `E-mail de teste — ${platform}`,
        preheader: 'O envio de e-mails está funcionando.',
        heading: 'Envio de e-mail funcionando',
        greetingName: d.name,
        body: { paragraphs: [`Este é um e-mail de teste da ${platform}. Se você o recebeu, a configuração SMTP está correta.`] },
        footer: `Você recebeu este e-mail porque um teste de envio foi solicitado no painel da ${platform}.`,
      };
    }
  }
  throw new Error(`Modelo de e-mail desconhecido: ${(job as { template?: string }).template}`);
}

function renderHtml(c: Content, platform: string): string {
  const p = (t: string) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#334155;">${escapeHtml(t)}</p>`;
  const url = c.body.button ? safeUrl(c.body.button.url) : null;
  const button =
    c.body.button && url
      ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:8px 0 24px;"><tr><td style="border-radius:8px;background:#2563eb;">` +
        `<a href="${escapeHtml(url)}" target="_blank" rel="noopener" style="display:inline-block;padding:12px 24px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">${escapeHtml(c.body.button.label)}</a>` +
        `</td></tr></table>` +
        `<p style="margin:0 0 16px;font-size:12px;line-height:1.5;color:#64748b;">Se o botão não funcionar, copie e cole este endereço no navegador:<br><a href="${escapeHtml(url)}" style="color:#2563eb;word-break:break-all;">${escapeHtml(url)}</a></p>`
      : '';
  const list = c.body.list?.length
    ? `<ul style="margin:0 0 20px;padding-left:20px;font-size:14px;line-height:1.6;color:#334155;">${c.body.list.map((i) => `<li style="margin:0 0 6px;">${escapeHtml(i)}</li>`).join('')}</ul>`
    : '';
  const greeting = c.greetingName?.trim() ? `Olá, ${c.greetingName.trim()}!` : 'Olá!';

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(c.subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(c.preheader)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f1f5f9;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;">
<tr><td style="padding:0 4px 16px;font-size:16px;font-weight:700;color:#0f172a;">${escapeHtml(platform)}</td></tr>
<tr><td style="background:#ffffff;border-radius:12px;padding:32px 28px;border:1px solid #e2e8f0;">
<h1 style="margin:0 0 20px;font-size:20px;line-height:1.3;color:#0f172a;">${escapeHtml(c.heading)}</h1>
${p(greeting)}
${c.body.paragraphs.map(p).join('\n')}
${list}
${button}
${(c.body.after ?? []).map(p).join('\n')}
</td></tr>
<tr><td style="padding:16px 4px 0;font-size:12px;line-height:1.5;color:#64748b;">${escapeHtml(c.footer)}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function renderText(c: Content, platform: string): string {
  const lines: string[] = [];
  lines.push(c.greetingName?.trim() ? `Olá, ${c.greetingName.trim()}!` : 'Olá!', '');
  for (const t of c.body.paragraphs) lines.push(t, '');
  if (c.body.list?.length) {
    for (const i of c.body.list) lines.push(`- ${i}`);
    lines.push('');
  }
  const url = c.body.button ? safeUrl(c.body.button.url) : null;
  if (c.body.button && url) lines.push(`${c.body.button.label}: ${url}`, '');
  for (const t of c.body.after ?? []) lines.push(t, '');
  lines.push('--', c.footer, platform);
  return lines.join('\n');
}

/** Monta assunto, HTML e texto de um e-mail transacional. Função pura: não envia nada. */
export function renderEmail(job: EmailJob, opts: RenderOptions): RenderedEmail {
  const platform = opts.platformName?.trim() || 'Lead Platform';
  const c = contentFor(job, platform);
  return { subject: subjectLine(c.subject), html: renderHtml(c, platform), text: renderText(c, platform) };
}
