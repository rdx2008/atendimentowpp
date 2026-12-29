import { describe, expect, it } from 'vitest';
import { extractJourneyCode } from '@lead/shared/src/journey';
import { appendJourneyRef, extractTargetPhone, hasSource, isWhatsAppLink, parseGaCookie, parseTouch, randomJourneyCode } from './core';

describe('parseTouch', () => {
  it('captura UTMs e click ids', () => {
    const t = parseTouch('https://site.com/lp?utm_source=google&utm_medium=cpc&utm_campaign=verao&gclid=ABC', 'https://www.google.com/');
    expect(t).toMatchObject({ source: 'google', medium: 'cpc', campaign: 'verao', gclid: 'ABC', referrer: 'https://www.google.com/', landingPage: 'https://site.com/lp' });
    expect(hasSource(t)).toBe(true);
  });
  it('ignora referrer do próprio site', () => {
    const t = parseTouch('https://site.com/b', 'https://site.com/a');
    expect(t.referrer).toBeUndefined();
    expect(hasSource(t)).toBe(false);
  });
});

describe('links do WhatsApp', () => {
  it('reconhece formatos', () => {
    expect(isWhatsAppLink('https://wa.me/5511999998888')).toBe(true);
    expect(isWhatsAppLink('https://api.whatsapp.com/send?phone=5511999998888')).toBe(true);
    expect(isWhatsAppLink('whatsapp://send?phone=5511999998888')).toBe(true);
    expect(isWhatsAppLink('https://chat.whatsapp.com/convite')).toBe(false);
    expect(isWhatsAppLink('https://example.com')).toBe(false);
  });
  it('extrai telefone de destino', () => {
    expect(extractTargetPhone('https://wa.me/5511999998888?text=oi')).toBe('5511999998888');
    expect(extractTargetPhone('https://api.whatsapp.com/send?phone=+55 11 99999-8888')).toBe('5511999998888');
  });
  it('acrescenta o código preservando o texto', () => {
    const code = randomJourneyCode();
    const out = appendJourneyRef('https://wa.me/5511999998888?text=Quero%20or%C3%A7amento', code);
    const text = new URL(out).searchParams.get('text')!;
    expect(text.startsWith('Quero orçamento')).toBe(true);
    // O backend precisa conseguir extrair o mesmo código da mensagem recebida.
    expect(extractJourneyCode(text)).toBe(code);
  });
  it('mantém links curtos intactos', () => {
    expect(appendJourneyRef('https://wa.me/message/ABCDEF', 'K7P2QX')).toBe('https://wa.me/message/ABCDEF');
  });
  it('funciona com o esquema whatsapp://', () => {
    const out = appendJourneyRef('whatsapp://send?phone=5511999998888', 'K7P2QX');
    expect(out.startsWith('whatsapp://send?')).toBe(true);
    expect(out).toContain('K7P2QX');
  });
});

describe('cookies de terceiros', () => {
  it('extrai client id do _ga', () => {
    expect(parseGaCookie('GA1.2.111.222')).toBe('111.222');
  });
});
