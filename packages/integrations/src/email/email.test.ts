import { describe, expect, it } from 'vitest';
import type { EmailJob } from '@lead/shared';
import { isPermanentSmtpError, mailerConfigFromEnv, mailFromEnv, maskEmail } from './mailer';
import { escapeHtml, renderEmail } from './templates';

const opts = { platformName: 'Lead Platform' };

const jobs: Array<{ job: EmailJob; url: string | null }> = [
  {
    job: { template: 'password_reset', to: 'ana@exemplo.com', data: { name: 'Ana', resetUrl: 'https://painel.exemplo.com/redefinir-senha?token=abc123', expiresInMinutes: 60 } },
    url: 'https://painel.exemplo.com/redefinir-senha?token=abc123',
  },
  {
    job: {
      template: 'invite',
      to: 'bia@exemplo.com',
      data: { name: 'Bia', tenantName: 'Loja X', invitedBy: 'Carlos', acceptUrl: 'https://painel.exemplo.com/convite?token=xyz789', expiresInDays: 7 },
    },
    url: 'https://painel.exemplo.com/convite?token=xyz789',
  },
  {
    job: { template: 'member_added', to: 'caio@exemplo.com', data: { name: 'Caio', tenantName: 'Loja X', invitedBy: 'Carlos', loginUrl: 'https://painel.exemplo.com/login' } },
    url: 'https://painel.exemplo.com/login',
  },
  {
    job: {
      template: 'alert',
      to: 'dani@exemplo.com',
      data: { name: 'Dani', tenantName: 'Loja X', title: 'Falhas no monitoramento', items: ['Site inacessível', 'WhatsApp desconectado'], panelUrl: 'https://painel.exemplo.com/tags' },
    },
    url: 'https://painel.exemplo.com/tags',
  },
  { job: { template: 'test', to: 'eva@exemplo.com', data: { name: 'Eva' } }, url: null },
];

describe('renderEmail', () => {
  it.each(jobs.map((j) => [j.job.template, j] as const))('%s: assunto, HTML e texto completos, com o link', (_t, { job, url }) => {
    const r = renderEmail(job, opts);
    expect(r.subject.length).toBeGreaterThan(5);
    expect(r.subject).not.toMatch(/[\r\n]/);
    expect(r.html).toContain('<!doctype html>');
    expect(r.html).toContain('Você recebeu este e-mail porque');
    expect(r.text).toContain('Você recebeu este e-mail porque');
    expect(r.html).toContain(`Olá, ${job.data.name}!`);
    for (const s of [r.subject, r.html, r.text]) {
      expect(s).not.toContain('undefined');
      expect(s).not.toContain('null');
      expect(s).not.toContain('NaN');
      expect(s).not.toContain('[object Object]');
    }
    if (url) {
      expect(r.text).toContain(url);
      expect(r.html).toContain(`href="${escapeHtml(url)}"`);
    }
  });

  it('escapa todos os textos informados por usuários', () => {
    const evil = '<script>alert("x")</script>';
    const r = renderEmail(
      {
        template: 'alert',
        to: 'a@b.com',
        data: { name: evil, tenantName: `Loja ${evil}`, title: `Título ${evil}`, items: [evil, "O'Brien & cia"], panelUrl: 'https://painel.exemplo.com/tags' },
      },
      { platformName: `Plataforma ${evil}` },
    );
    expect(r.html).not.toContain('<script>');
    expect(r.html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(r.html).toContain('O&#39;Brien &amp; cia');
  });

  it('escapa o link no atributo href e descarta esquemas que não sejam http(s)', () => {
    const r = renderEmail(
      { template: 'member_added', to: 'a@b.com', data: { name: 'A', tenantName: 'T', invitedBy: 'B', loginUrl: 'https://x.com/login?a=1&b="2"' } },
      opts,
    );
    expect(r.html).toContain('href="https://x.com/login?a=1&amp;b=%222%22"');
    const bad = renderEmail(
      { template: 'member_added', to: 'a@b.com', data: { name: 'A', tenantName: 'T', invitedBy: 'B', loginUrl: 'javascript:alert(1)' } },
      opts,
    );
    expect(bad.html).not.toContain('javascript:');
    expect(bad.text).not.toContain('javascript:');
  });

  it('remove quebras de linha do assunto', () => {
    const r = renderEmail({ template: 'invite', to: 'a@b.com', data: { name: 'A', tenantName: 'Loja\r\nBcc: x@y.com', invitedBy: 'B', acceptUrl: 'https://x.com/c', expiresInDays: 7 } }, opts);
    expect(r.subject).not.toMatch(/[\r\n]/);
  });

  it('limita a lista de itens do alerta', () => {
    const items = Array.from({ length: 30 }, (_, i) => `Falha ${i + 1}`);
    const r = renderEmail({ template: 'alert', to: 'a@b.com', data: { name: 'A', tenantName: 'T', title: 'Falhas', items, panelUrl: 'https://x.com/tags' } }, opts);
    expect(r.html).toContain('Falha 20');
    expect(r.html).not.toContain('Falha 21');
    expect(r.html).toContain('… e mais 10');
  });

  it('usa singular e plural corretos', () => {
    const one = renderEmail({ template: 'invite', to: 'a@b.com', data: { name: 'A', tenantName: 'T', invitedBy: 'B', acceptUrl: 'https://x.com/c', expiresInDays: 1 } }, opts);
    expect(one.text).toContain('1 dia.');
    const many = renderEmail({ template: 'password_reset', to: 'a@b.com', data: { name: 'A', resetUrl: 'https://x.com/r', expiresInMinutes: 60 } }, opts);
    expect(many.text).toContain('60 minutos');
  });
});

describe('configuração SMTP', () => {
  it('desligado sem SMTP_HOST (inclusive vazio)', () => {
    expect(mailerConfigFromEnv({})).toBeNull();
    expect(mailerConfigFromEnv({ SMTP_HOST: '  ' })).toBeNull();
    expect(mailFromEnv({ SMTP_HOST: '' })).toBeNull();
  });

  it('secure automático: TLS direto só na porta 465', () => {
    expect(mailerConfigFromEnv({ SMTP_HOST: 'smtp.x.com' })!.secure).toBe(false);
    expect(mailerConfigFromEnv({ SMTP_HOST: 'smtp.x.com' })!.port).toBe(587);
    expect(mailerConfigFromEnv({ SMTP_HOST: 'smtp.x.com', SMTP_PORT: '465' })!.secure).toBe(true);
    expect(mailerConfigFromEnv({ SMTP_HOST: 'smtp.x.com', SMTP_PORT: '465', SMTP_SECURE: 'false' })!.secure).toBe(false);
    expect(mailerConfigFromEnv({ SMTP_HOST: 'smtp.x.com', SMTP_PORT: '2525', SMTP_SECURE: 'true' })!.secure).toBe(true);
    expect(mailerConfigFromEnv({ SMTP_HOST: 'smtp.x.com', SMTP_PORT: '465', SMTP_SECURE: 'none' })!.secure).toBe(false);
  });

  it('STARTTLS obrigatório com autenticação e sem TLS direto', () => {
    const auth = { SMTP_HOST: 'smtp.x.com', SMTP_USER: 'u@x.com', SMTP_PASSWORD: 'p' };
    expect(mailerConfigFromEnv(auth)!.requireTLS).toBe(true);
    expect(mailerConfigFromEnv({ ...auth, SMTP_SECURE: 'false' })!.requireTLS).toBe(true);
    // TLS direto já protege a conexão inteira.
    expect(mailerConfigFromEnv({ ...auth, SMTP_PORT: '465' })!.requireTLS).toBe(false);
    expect(mailerConfigFromEnv({ ...auth, SMTP_SECURE: 'true' })!.requireTLS).toBe(false);
    // Opt-out explícito para relay local confiável.
    expect(mailerConfigFromEnv({ ...auth, SMTP_SECURE: 'none' })!.requireTLS).toBe(false);
    expect(mailerConfigFromEnv({ ...auth, SMTP_SECURE: ' NONE ' })!.requireTLS).toBe(false);
  });

  it('relay sem autenticação (ex.: Mailpit) não exige STARTTLS', () => {
    const c = mailerConfigFromEnv({ SMTP_HOST: 'mailpit', SMTP_PORT: '1025' })!;
    expect(c.secure).toBe(false);
    expect(c.requireTLS).toBe(false);
  });

  it('autenticação só com SMTP_USER', () => {
    expect(mailerConfigFromEnv({ SMTP_HOST: 'smtp.x.com', SMTP_PASSWORD: 'p' })!.user).toBeUndefined();
    const c = mailerConfigFromEnv({ SMTP_HOST: 'smtp.x.com', SMTP_USER: 'u@x.com', SMTP_PASSWORD: 'p' })!;
    expect(c.user).toBe('u@x.com');
    expect(c.password).toBe('p');
  });

  it('remetente: SMTP_FROM, senão nome da plataforma + SMTP_USER', () => {
    expect(mailFromEnv({ SMTP_HOST: 'h', SMTP_FROM: 'Painel <no-reply@x.com>', SMTP_USER: 'u@x.com' })).toBe('Painel <no-reply@x.com>');
    expect(mailFromEnv({ SMTP_HOST: 'h', SMTP_USER: 'u@x.com', PLATFORM_NAME: 'Minha "Plataforma"' })).toBe('"Minha Plataforma" <u@x.com>');
    expect(mailFromEnv({ SMTP_HOST: 'smtp.x.com' })).toBe('"Lead Platform" <no-reply@smtp.x.com>');
  });

  it('porta inválida', () => {
    expect(() => mailerConfigFromEnv({ SMTP_HOST: 'h', SMTP_PORT: 'abc' })).toThrow();
  });
});

describe('utilitários', () => {
  it('erros SMTP definitivos', () => {
    expect(isPermanentSmtpError({ responseCode: 550, command: 'RCPT TO' })).toBe(true);
    expect(isPermanentSmtpError({ code: 'EENVELOPE' })).toBe(true);
    expect(isPermanentSmtpError({ responseCode: 535, command: 'AUTH PLAIN' })).toBe(false);
    expect(isPermanentSmtpError({ code: 'ECONNECTION' })).toBe(false);
    expect(isPermanentSmtpError(null)).toBe(false);
  });

  it('mascara e-mail para logs', () => {
    expect(maskEmail('joana@empresa.com.br')).toBe('jo***@empresa.com.br');
    expect(maskEmail('invalido')).toBe('***');
  });
});
