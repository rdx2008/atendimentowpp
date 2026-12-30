import { UnrecoverableError } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import type { WorkerContext } from './context';
import { alertKey, processEmail, sendTenantAlert } from './processors/emails';

function fakeCtx(over: Record<string, unknown> = {}) {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const added: any[] = [];
  const store = new Map<string, string>();
  const ctx = {
    log,
    appUrl: 'https://painel.exemplo.com',
    mailer: { from: '"P" <p@x.com>', platformName: 'P', send: vi.fn(async () => ({ messageId: 'm1', accepted: ['a@b.com'], rejected: [] })), verify: vi.fn(), close: vi.fn() },
    redis: {
      set: vi.fn(async (k: string, v: string, _ex: string, _s: number, _nx: string) => (store.has(k) ? null : (store.set(k, v), 'OK'))),
      del: vi.fn(async (k: string) => store.delete(k)),
    },
    system: {
      tenant: { findUnique: vi.fn(async () => ({ name: 'Loja', status: 'ACTIVE', notifyEmailAlerts: true, customDomain: null, customDomainStatus: null })) },
      tenantUser: { findMany: vi.fn(async () => [{ user: { name: 'Ana', email: 'ana@x.com' } }, { user: { name: 'Bia', email: 'bia@x.com' } }]) },
    },
    queue: vi.fn(() => ({ addBulk: vi.fn(async (jobs: any[]) => added.push(...jobs)) })),
    ...over,
  };
  return { ctx: ctx as unknown as WorkerContext, raw: ctx, added, log };
}

const job = (data: any) => ({ data, attemptsMade: 0 }) as any;

describe('processEmail', () => {
  it('envia sem registrar o link nem o endereço completo', async () => {
    const { ctx, raw, log } = fakeCtx();
    const url = 'https://painel.exemplo.com/redefinir-senha?token=segredo';
    await processEmail(ctx, job({ template: 'password_reset', to: 'ana@x.com', data: { name: 'Ana', resetUrl: url, expiresInMinutes: 60 } }));
    expect(raw.mailer.send).toHaveBeenCalledOnce();
    const sent = (raw.mailer.send.mock.calls[0] as any[])[0];
    expect(sent.to).toBe('ana@x.com');
    expect(sent.text).toContain(url);
    const logged = JSON.stringify(log.info.mock.calls);
    expect(logged).not.toContain('segredo');
    expect(logged).not.toContain('ana@x.com');
  });

  it('erro transitório é relançado para nova tentativa', async () => {
    const { ctx, raw } = fakeCtx();
    raw.mailer.send.mockRejectedValueOnce(Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT' }));
    const p = processEmail(ctx, job({ template: 'test', to: 'ana@x.com', data: { name: 'Ana' } }));
    await expect(p).rejects.toThrow(/Falha no envio SMTP/);
    await expect(p).rejects.not.toBeInstanceOf(UnrecoverableError);
  });

  it('destinatário recusado encerra sem novas tentativas e mascara o endereço', async () => {
    const { ctx, raw } = fakeCtx();
    raw.mailer.send.mockRejectedValueOnce(Object.assign(new Error('x'), { responseCode: 550, command: 'RCPT TO', response: '550 5.1.1 <ana@x.com> no such user' }));
    const p = processEmail(ctx, job({ template: 'test', to: 'ana@x.com', data: { name: 'Ana' } }));
    await expect(p).rejects.toBeInstanceOf(UnrecoverableError);
    await expect(p).rejects.toThrow(/an\*\*\*@x\.com/);
  });
});

describe('sendTenantAlert', () => {
  const alert = { key: 'conv-1', title: 'Conversões rejeitadas', items: ['Meta: rejeitada'], path: '/integracoes?tab=destinos' };

  it('enfileira um e-mail por proprietário/admin e deduplica por 6 h', async () => {
    const { ctx, raw, added } = fakeCtx();
    expect(await sendTenantAlert(ctx, 't1', alert)).toBe(2);
    expect(added.map((j) => j.data.to)).toEqual(['ana@x.com', 'bia@x.com']);
    expect(added[0].data.data.panelUrl).toBe('https://painel.exemplo.com/integracoes?tab=destinos');
    expect(raw.redis.set).toHaveBeenCalledWith('alertmail:t1:conv-1', '1', 'EX', 21600, 'NX');
    expect(await sendTenantAlert(ctx, 't1', alert)).toBe(0);
    expect(added).toHaveLength(2);
  });

  it('com itemKeys deduplica por item: só itens novos entram no e-mail', async () => {
    const { ctx, raw, added } = fakeCtx();
    const health = (keys: string[]) => ({ key: 'health', title: 'Falhas', items: keys.map((k) => `Falha ${k}`), itemKeys: keys, path: '/tags' });
    // A persiste; B oscila entre erro e OK; C aparece depois.
    expect(await sendTenantAlert(ctx, 't1', health(['A']))).toBe(2);
    expect(await sendTenantAlert(ctx, 't1', health(['A', 'B']))).toBe(2);
    expect(await sendTenantAlert(ctx, 't1', health(['A']))).toBe(0);
    expect(await sendTenantAlert(ctx, 't1', health(['A', 'B']))).toBe(0);
    expect(await sendTenantAlert(ctx, 't1', health(['B', 'A', 'C']))).toBe(2);
    expect(added.map((j) => j.data.data.items)).toEqual([['Falha A'], ['Falha A'], ['Falha B'], ['Falha B'], ['Falha C'], ['Falha C']]);
    expect(raw.redis.set).toHaveBeenCalledWith(expect.stringMatching(/^alertmail:t1:health:[0-9a-f]{32}$/), '1', 'EX', 21600, 'NX');
  });

  it('com itemKeys libera só as chaves gravadas se o agendamento falhar', async () => {
    const { ctx, raw, added } = fakeCtx();
    const health = (keys: string[]) => ({ key: 'health', title: 'Falhas', items: keys.map((k) => `Falha ${k}`), itemKeys: keys, path: '/tags' });
    await sendTenantAlert(ctx, 't1', health(['A']));
    raw.system.tenantUser.findMany.mockRejectedValueOnce(new Error('db fora'));
    expect(await sendTenantAlert(ctx, 't1', health(['A', 'B']))).toBe(0);
    expect(raw.redis.del).toHaveBeenCalledOnce();
    expect((raw.redis.del.mock.calls[0] as any[]).length).toBe(1);
    expect(await sendTenantAlert(ctx, 't1', health(['A', 'B']))).toBe(2);
    expect(added.at(-1).data.data.items).toEqual(['Falha B']);
  });

  it('usa o domínio próprio ativo da empresa', async () => {
    const { ctx, raw, added } = fakeCtx();
    raw.system.tenant.findUnique.mockResolvedValueOnce({ name: 'Loja', status: 'ACTIVE', notifyEmailAlerts: true, customDomain: 'painel.loja.com', customDomainStatus: 'ACTIVE' } as any);
    await sendTenantAlert(ctx, 't1', { ...alert, path: '/tags' });
    expect(added[0].data.data.panelUrl).toBe('https://painel.loja.com/tags');
  });

  it('respeita a preferência da empresa e o SMTP desligado', async () => {
    const off = fakeCtx();
    off.raw.system.tenant.findUnique.mockResolvedValueOnce({ name: 'Loja', status: 'ACTIVE', notifyEmailAlerts: false, customDomain: null, customDomainStatus: null } as any);
    expect(await sendTenantAlert(off.ctx, 't1', alert)).toBe(0);
    expect(off.raw.redis.set).not.toHaveBeenCalled();
    const noSmtp = fakeCtx({ mailer: null });
    expect(await sendTenantAlert(noSmtp.ctx, 't1', alert)).toBe(0);
  });

  it('nunca lança e libera a deduplicação se o agendamento falhar', async () => {
    const { ctx, raw } = fakeCtx();
    raw.system.tenantUser.findMany.mockRejectedValueOnce(new Error('db fora'));
    expect(await sendTenantAlert(ctx, 't1', alert)).toBe(0);
    expect(raw.redis.del).toHaveBeenCalledWith('alertmail:t1:conv-1');
  });
});

describe('alertKey', () => {
  it('independe da ordem e de repetições', () => {
    expect(alertKey(['b', 'a', 'a'])).toBe(alertKey(['a', 'b']));
    expect(alertKey(['a'])).not.toBe(alertKey(['b']));
  });
});
