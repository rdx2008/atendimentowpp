/**
 * Pipeline ponta a ponta do worker contra PostgreSQL real (filas e Socket.IO simulados):
 * clique rastreado → mensagem Evolution → contato → conversa → lead → atribuição → conversões.
 * Requer banco migrado + setup-roles:  RUN_DB_TESTS=1 DATABASE_URL=... DATABASE_SYSTEM_URL=... pnpm --filter @lead/worker test
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient, PrismaClient, withTenant } from '@lead/database';
import { SecretBox, WhatsAppProviderRegistry } from '@lead/integrations';
import { processConversion } from '../src/processors/conversions';
import { processTrackingEvent } from '../src/processors/tracking';
import { processWhatsappInbound } from '../src/processors/whatsapp-inbound';

const run = process.env.RUN_DB_TESTS === '1';

describe.skipIf(!run)('pipeline do worker', () => {
  let system: PrismaClient;
  let app: PrismaClient;
  let ctx: any;
  const queued: { name: string; data: any }[] = [];
  const emitted: string[] = [];
  let tenantId = '';
  let websiteId = '';
  let account: any;
  const now = Date.now();
  const touch = { source: 'google', medium: 'cpc', campaign: 'verao', gclid: 'GCLID123', landingPage: 'https://exemplo.com.br/lp' };
  const click = {
    eventId: 'evt-click-1',
    eventName: 'whatsapp_click' as const,
    ts: now - 1000,
    visitorId: 'visitor-0001',
    sessionId: 'session-0001',
    url: 'https://exemplo.com.br/lp?utm_source=google&utm_medium=cpc&utm_campaign=verao&gclid=GCLID123',
    consent: 'granted' as const,
    touch,
    firstTouch: touch,
    lastTouch: touch,
    journeyCode: 'K7P2QX',
    targetPhone: '5511955554444',
    ids: { gaClientId: '111.222' },
  };
  const job = (data: any) => ({ id: String(Math.random()), name: 'x', data, attemptsMade: 0, opts: { attempts: 5 } }) as any;
  const track = (event: any) => processTrackingEvent(ctx, job({ tenantId, websiteId, receivedAt: new Date().toISOString(), event }));
  const upsert = (id: string, jid: string, text: string, name: string) => ({
    event: 'messages.upsert',
    instance: account.instanceName,
    data: { key: { remoteJid: jid, fromMe: false, id }, pushName: name, message: { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000) },
  });
  const deliver = async (payload: any, key: string) => {
    const ib = await system.webhookInbox.create({
      data: { provider: 'EVOLUTION', tenantId, accountId: account.id, eventType: payload.event, dedupKey: `${tenantId}:${key}`, payload },
    });
    return processWhatsappInbound(ctx, job({ webhookInboxId: ib.id }));
  };
  const leadOf = (phone: string) => system.lead.findFirst({ where: { tenantId, contact: { phone } }, include: { attributions: true } });

  beforeAll(async () => {
    system = createPrismaClient(process.env.DATABASE_SYSTEM_URL!);
    app = createPrismaClient(process.env.DATABASE_URL!);
    const secrets = new SecretBox('1', { '1': 'k'.repeat(40) });
    ctx = {
      log: { info() {}, warn() {}, error() {}, debug() {} },
      system,
      secrets,
      registry: new WhatsAppProviderRegistry({ evolution: { baseUrl: 'http://evo', globalApiKey: 'k', webhookBaseUrl: 'http://api:3001' } }),
      tenant: (t: string, fn: any) => withTenant(app, t, fn, { timeout: 30000 }),
      queue: () => ({ add: async (name: string, data: any) => queued.push({ name, data }) }),
      emit: (_rooms: string[], ev: string) => emitted.push(ev),
      storageEnabled: false,
      providerAccount: (a: any) => ({ ...a, credentials: secrets.decryptJson(a.credentialsEnc) }),
    };
    const tenant = await system.tenant.create({ data: { name: 'Pipeline Test' } });
    tenantId = tenant.id;
    const site = await system.website.create({ data: { tenantId, name: 'Site', domain: 'exemplo.com.br', siteKey: `st_pipe_${now}`, allowedDomains: [] } });
    websiteId = site.id;
    account = await system.whatsAppAccount.create({
      data: { tenantId, name: 'Comercial', provider: 'EVOLUTION', instanceName: `inst_${now}`, webhookToken: `tok_${now}`, connectionStatus: 'CONNECTED', phoneNumber: '5511955554444' },
    });
  });

  afterAll(async () => {
    await Promise.all([system?.$disconnect(), app?.$disconnect()]);
  });

  it('registra eventos, deduplica e cria o código de jornada', async () => {
    expect((await track({ ...click, eventId: 'evt-pv-1', eventName: 'page_view', journeyCode: undefined })).result).toBe('processed');
    expect((await track(click)).result).toBe('processed');
    expect((await track(click)).result).toBe('duplicate');
    expect(await system.journeyToken.count({ where: { tenantId, code: 'K7P2QX' } })).toBe(1);
  });

  it('mensagem com código gera contato, lead, atribuição confirmada e conversões', async () => {
    await deliver(upsert('MSG1', '551187654321@s.whatsapp.net', 'Olá, quero orçamento (ref: K7P2QX)', 'Maria'), 'k1');
    const lead = await leadOf('5511987654321'); // nono dígito acrescentado
    expect(lead?.attributionStatus).toBe('CONFIRMED');
    expect(lead?.websiteId).toBe(websiteId);
    expect(lead!.attributions.map((a) => a.attributionType).sort()).toEqual(['CONVERSION_SESSION', 'FIRST_TOUCH', 'LAST_NON_DIRECT']);
    expect(lead!.attributions.every((a) => a.gclid === 'GCLID123' && a.gaClientId === '111.222')).toBe(true);
    const convs = await system.conversionEvent.findMany({ where: { tenantId, leadId: lead!.id } });
    expect(convs.map((c) => c.eventName).sort()).toEqual(['lead_created', 'whatsapp_message_received']);
    expect(queued.filter((q) => q.name === 'dispatch')).toHaveLength(2);
    expect(emitted).toContain('message.new');
  });

  it('webhook reenviado não duplica a mensagem', async () => {
    await deliver(upsert('MSG1', '551187654321@s.whatsapp.net', 'Olá, quero orçamento (ref: K7P2QX)', 'Maria'), 'k1-retry');
    expect(await system.message.count({ where: { tenantId, providerMessageId: 'MSG1' } })).toBe(1);
  });

  it('webhooks concorrentes do mesmo contato não duplicam contato, conversa nem lead', async () => {
    await Promise.all([1, 2, 3, 4].map((n) => deliver(upsert(`CC${n}`, '5521999990000@s.whatsapp.net', `mensagem ${n}`, 'João'), `cc${n}`)));
    const contacts = await system.contact.findMany({ where: { tenantId, phone: '5521999990000' } });
    expect(contacts).toHaveLength(1);
    expect(await system.conversation.count({ where: { tenantId, contactId: contacts[0].id } })).toBe(1);
    expect(await system.lead.count({ where: { tenantId, contactId: contacts[0].id } })).toBe(1);
    expect(await system.message.count({ where: { tenantId, providerMessageId: { startsWith: 'CC' } } })).toBe(4);
    expect((await leadOf('5521999990000'))?.attributionStatus).toBe('UNKNOWN');
  });

  it('clique recente único sem código gera atribuição parcial', async () => {
    await track({ ...click, eventId: 'evt-click-2', sessionId: 'session-0002', visitorId: 'visitor-0002', journeyCode: 'ABCDEF' });
    await deliver(upsert('P1', '5531988887777@s.whatsapp.net', 'Bom dia', 'Ana'), 'p1');
    expect((await leadOf('5531988887777'))?.attributionStatus).toBe('PARTIAL');
  });

  it('atualiza status de entrega e marca conversão sem destino', async () => {
    await deliver({ event: 'messages.update', instance: account.instanceName, data: { keyId: 'MSG1', status: 'READ' } }, 's1');
    expect((await system.message.findFirst({ where: { tenantId, providerMessageId: 'MSG1' } }))?.deliveryStatus).toBe('READ');
    const ev = await system.conversionEvent.findFirstOrThrow({ where: { tenantId } });
    await processConversion(ctx, job({ tenantId, conversionEventId: ev.id }));
    expect((await system.conversionEvent.findUnique({ where: { id: ev.id } }))?.status).toBe('NO_DESTINATION');
  });
});
