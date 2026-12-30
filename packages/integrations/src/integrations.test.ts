import { describe, expect, it } from 'vitest';
import { SecretBox, hmacSha256Hex } from './crypto';
import { CloudApiProvider } from './whatsapp/cloud-api';
import { EvolutionProvider } from './whatsapp/evolution';
import type { ProviderAccount } from './whatsapp/types';
import { formatGoogleDateTime } from './google/ads';

const key = 'x'.repeat(40);

describe('SecretBox', () => {
  it('cifra e decifra', () => {
    const box = new SecretBox('1', { '1': key });
    const enc = box.encryptJson({ token: 'abc' });
    expect(enc.startsWith('v1.1.')).toBe(true);
    expect(box.decryptJson(enc)).toEqual({ token: 'abc' });
  });
  it('decifra com chave anterior após rotação', () => {
    const old = new SecretBox('0', { '0': key });
    const enc = old.encrypt('segredo');
    const rotated = new SecretBox('1', { '1': 'y'.repeat(40), '0': key });
    expect(rotated.decrypt(enc)).toBe('segredo');
  });
  it('detecta adulteração', () => {
    const box = new SecretBox('1', { '1': key });
    const enc = box.encrypt('segredo');
    const parts = enc.split('.');
    parts[4] = Buffer.from('outro').toString('base64url');
    expect(() => box.decrypt(parts.join('.'))).toThrow();
  });
});

const cloudAccount: ProviderAccount = {
  id: 'a1',
  tenantId: 't1',
  provider: 'CLOUD_API',
  phoneNumberId: '1111',
  credentials: { accessToken: 'tok' },
};

describe('CloudApiProvider', () => {
  const p = new CloudApiProvider({ appSecret: 'shh' });
  it('valida assinatura do webhook', async () => {
    const raw = Buffer.from('{"a":1}');
    const ok = await p.validateWebhook({ rawBody: raw, headers: { 'x-hub-signature-256': `sha256=${hmacSha256Hex('shh', raw)}` } });
    const bad = await p.validateWebhook({ rawBody: raw, headers: { 'x-hub-signature-256': 'sha256=deadbeef' } });
    expect(ok).toBe(true);
    expect(bad).toBe(false);
  });
  it('normaliza mensagem com referral CTWA', async () => {
    const payload = {
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: '1111' },
                contacts: [{ wa_id: '551187654321', profile: { name: 'Maria' } }],
                messages: [
                  {
                    id: 'wamid.1',
                    from: '551187654321',
                    timestamp: '1700000000',
                    type: 'text',
                    text: { body: 'Olá (ref: K7P2QX)' },
                    referral: { ctwa_clid: 'CLID', source_id: '123', source_type: 'ad' },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    expect(CloudApiProvider.extractPhoneNumberIds(payload)).toEqual(['1111']);
    const [ev] = await p.normalizeWebhook(payload, cloudAccount);
    expect(ev.kind).toBe('message');
    if (ev.kind === 'message') {
      expect(ev.message.contactPhone).toBe('5511987654321');
      expect(ev.message.contactName).toBe('Maria');
      expect(ev.message.referral?.ctwaClid).toBe('CLID');
    }
  });
});

const evoAccount: ProviderAccount = {
  id: 'a2',
  tenantId: 't1',
  provider: 'EVOLUTION',
  instanceName: 'inst1',
  webhookToken: 'secret-token',
  credentials: {},
};

describe('EvolutionProvider', () => {
  const p = new EvolutionProvider({ baseUrl: 'http://evo', globalApiKey: 'k', webhookBaseUrl: 'http://api:3001' });

  it('monta a URL de webhook com token', () => {
    expect(p.webhookUrlFor(evoAccount)).toBe('http://api:3001/api/v1/webhooks/evolution/secret-token');
  });
  it('valida o token do caminho', async () => {
    expect(await p.validateWebhook({ headers: {}, rawBody: Buffer.alloc(0), pathToken: 'secret-token' }, evoAccount)).toBe(true);
    expect(await p.validateWebhook({ headers: {}, rawBody: Buffer.alloc(0), pathToken: 'errado' }, evoAccount)).toBe(false);
  });
  it('normaliza messages.upsert de texto', async () => {
    const [ev] = await p.normalizeWebhook(
      {
        event: 'messages.upsert',
        instance: 'inst1',
        data: {
          key: { remoteJid: '551187654321@s.whatsapp.net', fromMe: false, id: 'ABC' },
          pushName: 'João',
          message: { conversation: 'Quero orçamento (ref: K7P2QX)' },
          messageType: 'conversation',
          messageTimestamp: 1700000000,
        },
      },
      evoAccount,
    );
    expect(ev).toMatchObject({ kind: 'message', message: { providerMessageId: 'ABC', contactPhone: '5511987654321', type: 'TEXT', direction: 'INBOUND' } });
  });
  it('ignora grupos', async () => {
    const [ev] = await p.normalizeWebhook(
      { event: 'messages.upsert', instance: 'inst1', data: { key: { remoteJid: '123@g.us', id: 'X' }, message: { conversation: 'oi' } } },
      evoAccount,
    );
    expect(ev.kind).toBe('ignored');
  });
  it('mapeia connection.update e qrcode', async () => {
    const [c] = await p.normalizeWebhook({ event: 'connection.update', instance: 'inst1', data: { state: 'open', wuid: '5511987654321@s.whatsapp.net' } }, evoAccount);
    expect(c).toMatchObject({ kind: 'connection', status: 'CONNECTED', phoneNumber: '5511987654321' });
    const [q] = await p.normalizeWebhook({ event: 'QRCODE_UPDATED', instance: 'inst1', data: { qrcode: { base64: 'data:image/png;base64,AAA' } } }, evoAccount);
    expect(q).toMatchObject({ kind: 'qrcode', base64: 'data:image/png;base64,AAA' });
  });
  it('mapeia status de entrega', async () => {
    const [s] = await p.normalizeWebhook({ event: 'messages.update', instance: 'inst1', data: { keyId: 'ABC', status: 'READ' } }, evoAccount);
    expect(s).toMatchObject({ kind: 'status', status: { providerMessageId: 'ABC', status: 'READ' } });
  });
  it('rejeita payload de outra instância', async () => {
    const [ev] = await p.normalizeWebhook({ event: 'messages.upsert', instance: 'outra', data: {} }, evoAccount);
    expect(ev.kind).toBe('ignored');
  });
});

describe('google ads', () => {
  it('formata data no padrão exigido', () => {
    expect(formatGoogleDateTime(new Date(Date.UTC(2026, 0, 5, 3, 4, 5)))).toBe('2026-01-05 03:04:05+00:00');
  });
});

describe('login com Google (OAuth)', () => {
  it('monta a URL com offline, consent, PKCE e o escopo do Google Ads', async () => {
    const { googleAuthUrl, pkcePair } = await import('./google/oauth');
    const { verifier, challenge } = pkcePair();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    const url = new URL(googleAuthUrl({ clientId: 'cid', redirectUri: 'https://api.x/cb', state: 'st', codeChallenge: challenge }));
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('scope')).toContain('https://www.googleapis.com/auth/adwords');
  });
  it('credenciais OAuth usam o app da plataforma; manuais ficam como estão', async () => {
    const { resolveGoogleAdsCredentials } = await import('./google/oauth');
    const app = { clientId: 'c', clientSecret: 's', developerToken: 'd' };
    expect(resolveGoogleAdsCredentials({ authType: 'oauth', refreshToken: 'r', loginCustomerId: '123' }, app)).toEqual({ ...app, refreshToken: 'r', loginCustomerId: '123' });
    const manual = { developerToken: 'D', clientId: 'C', clientSecret: 'S', refreshToken: 'R' };
    expect(resolveGoogleAdsCredentials(manual, app)).toEqual(manual);
    expect(() => resolveGoogleAdsCredentials({ authType: 'oauth', refreshToken: 'r' }, {})).toThrow(/não configurado/);
  });
});

describe('login com Facebook (OAuth)', () => {
  it('monta a URL do diálogo com ads_read', async () => {
    const { metaAuthUrl } = await import('./meta/oauth');
    const url = new URL(metaAuthUrl({ appId: '1', redirectUri: 'https://api.x/cb', state: 'st', graphVersion: 'v27.0' }));
    expect(url.pathname).toBe('/v27.0/dialog/oauth');
    expect(url.searchParams.get('scope')).toBe('ads_read');
  });
  it('appsecret_proof é HMAC-SHA256 do token com o segredo do app', async () => {
    const { appSecretProof } = await import('./meta/oauth');
    const { createHmac } = await import('node:crypto');
    expect(appSecretProof('tok', 'sec')).toBe(createHmac('sha256', 'sec').update('tok').digest('hex'));
    expect(appSecretProof('tok')).toBeUndefined();
  });
});
