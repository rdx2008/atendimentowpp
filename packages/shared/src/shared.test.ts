import { describe, expect, it } from 'vitest';
import { normalizePhone, parseJid } from './phone';
import { classifyTouch, parseGaClientId } from './attribution';
import { extractJourneyCode } from './journey';
import { brandingSchema, customDomainSchema, leadTagSchema, setLeadTagsSchema, updateLeadSchema } from './schemas';
import { hasPermission } from './permissions';

describe('normalizePhone', () => {
  it('adiciona o nono dígito em celulares BR', () => {
    expect(normalizePhone('551187654321')).toBe('5511987654321');
  });
  it('mantém celulares BR já completos', () => {
    expect(normalizePhone('+55 (11) 98765-4321')).toBe('5511987654321');
  });
  it('não altera fixos BR', () => {
    expect(normalizePhone('551133334444')).toBe('551133334444');
  });
  it('aceita número nacional sem DDI', () => {
    expect(normalizePhone('(21) 99999-8888')).toBe('5521999998888');
  });
  it('rejeita lixo', () => {
    expect(normalizePhone('123')).toBeNull();
  });
});

describe('parseJid', () => {
  it('interpreta JID de usuário', () => {
    expect(parseJid('551187654321@s.whatsapp.net')).toEqual({ kind: 'user', id: '551187654321', phone: '5511987654321' });
  });
  it('identifica grupos e LIDs', () => {
    expect(parseJid('123-456@g.us').kind).toBe('group');
    expect(parseJid('2934823@lid').phone).toBeNull();
  });
});

describe('classifyTouch', () => {
  it('gclid vira google/cpc', () => {
    expect(classifyTouch({ gclid: 'abc' })).toMatchObject({ source: 'google', medium: 'cpc' });
  });
  it('preserva UTM explícita', () => {
    expect(classifyTouch({ source: 'news', medium: 'email', gclid: 'x' })).toMatchObject({ source: 'news', medium: 'email' });
  });
  it('referrer de busca vira organic', () => {
    expect(classifyTouch({ referrer: 'https://www.google.com/' })).toMatchObject({ source: 'google.com', medium: 'organic' });
  });
  it('sem nada é direto', () => {
    expect(classifyTouch({})).toMatchObject({ source: '(direct)' });
  });
});

describe('journey code', () => {
  it('extrai o código da mensagem', () => {
    expect(extractJourneyCode('Olá, quero um orçamento (ref: K7P2QX)')).toBe('K7P2QX');
  });
  it('ignora mensagens sem código', () => {
    expect(extractJourneyCode('Olá, bom dia')).toBeNull();
  });
});

describe('ga client id', () => {
  it('extrai do cookie _ga', () => {
    expect(parseGaClientId('GA1.1.1234567.7654321')).toBe('1234567.7654321');
  });
});

describe('updateLeadSchema', () => {
  it('exige valor de venda', () => {
    expect(updateLeadSchema.safeParse({ status: 'WON' }).success).toBe(false);
    expect(updateLeadSchema.safeParse({ status: 'WON', saleValue: '1500,90' }).success).toBe(true);
  });
  it('exige motivo de perda', () => {
    expect(updateLeadSchema.safeParse({ status: 'LOST' }).success).toBe(false);
  });
});

describe('permissions', () => {
  it('agente não gerencia integrações', () => {
    expect(hasPermission('AGENT', 'integrations.manage')).toBe(false);
    expect(hasPermission('ADMIN', 'integrations.manage')).toBe(true);
  });
});

describe('etiquetas', () => {
  it('normaliza a cor e exige #rrggbb', () => {
    expect(leadTagSchema.parse({ name: ' VIP ', color: '#AABBCC' })).toMatchObject({ name: 'VIP', color: '#aabbcc' });
    expect(leadTagSchema.safeParse({ name: 'VIP', color: 'red' }).success).toBe(false);
    expect(leadTagSchema.safeParse({ name: '', color: '#000000' }).success).toBe(false);
  });
  it('remove etiquetas repetidas e limita a 20', () => {
    const id = '7d0e8c3e-3b8f-4a43-9a51-0c6b3c1f2a10';
    expect(setLeadTagsSchema.parse({ tagIds: [id, id] }).tagIds).toEqual([id]);
    expect(setLeadTagsSchema.safeParse({ tagIds: Array.from({ length: 21 }, () => id) }).success).toBe(false);
  });
  it('agente aplica etiquetas, mas não cria', () => {
    expect(hasPermission('AGENT', 'leads.write')).toBe(true);
    expect(hasPermission('AGENT', 'tags.manage')).toBe(false);
    expect(hasPermission('MANAGER', 'tags.manage')).toBe(true);
  });
});

describe('marca e domínio próprio', () => {
  it('aceita cor nula (padrão da plataforma)', () => {
    expect(brandingSchema.parse({ primaryColor: null }).primaryColor).toBeNull();
    expect(brandingSchema.safeParse({ primaryColor: '#12345' }).success).toBe(false);
  });
  it('limpa protocolo, caminho e maiúsculas do domínio', () => {
    expect(customDomainSchema.parse({ domain: 'https://Painel.Empresa.com.br/login' }).domain).toBe('painel.empresa.com.br');
    expect(customDomainSchema.parse({ domain: 'crm.cliente.io.' }).domain).toBe('crm.cliente.io');
  });
  it('rejeita endereços inválidos', () => {
    for (const d of ['localhost', 'painel', '-x.com.br', 'a..b.com', 'painel.empresa.com.br:8443', '192.168.0.10']) {
      expect(customDomainSchema.safeParse({ domain: d }).success, d).toBe(false);
    }
  });
});
