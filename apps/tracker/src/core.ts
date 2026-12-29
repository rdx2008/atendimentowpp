import { DEFAULT_WA_REF_TEMPLATE, JOURNEY_ALPHABET, JOURNEY_CODE_LENGTH } from '@lead/shared/src/journey';
import type { TouchData } from '@lead/shared/src/events';

/** Funções puras do tracker (testáveis sem navegador). */

export const UTM_KEYS: Record<string, keyof TouchData> = {
  utm_source: 'source',
  utm_medium: 'medium',
  utm_campaign: 'campaign',
  utm_content: 'content',
  utm_term: 'term',
  utm_id: 'utmId',
};
export const CLICK_ID_KEYS = ['gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'ttclid'] as const;

export function randomId(): string {
  const c: Crypto | undefined = typeof crypto !== 'undefined' ? crypto : undefined;
  if (c && typeof (c as any).randomUUID === 'function') return (c as any).randomUUID();
  const b = new Uint8Array(16);
  if (c) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export function randomJourneyCode(): string {
  const b = new Uint8Array(JOURNEY_CODE_LENGTH);
  if (typeof crypto !== 'undefined') crypto.getRandomValues(b);
  else for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256);
  return Array.from(b, (x) => JOURNEY_ALPHABET[x % JOURNEY_ALPHABET.length]).join('');
}

/** Extrai UTMs e identificadores de clique da URL atual. */
export function parseTouch(href: string, referrer: string): TouchData {
  const out: TouchData = {};
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return out;
  }
  url.searchParams.forEach((value, key) => {
    const k = key.toLowerCase();
    if (!value) return;
    if (UTM_KEYS[k]) (out as any)[UTM_KEYS[k]] = value.slice(0, 300);
    if ((CLICK_ID_KEYS as readonly string[]).includes(k)) (out as any)[k] = value.slice(0, 500);
  });
  if (referrer) {
    try {
      const r = new URL(referrer);
      if (r.hostname !== url.hostname) out.referrer = referrer.slice(0, 2000);
    } catch {
      /* referrer inválido */
    }
  }
  out.landingPage = `${url.origin}${url.pathname}`.slice(0, 2000);
  out.capturedAt = new Date().toISOString();
  return out;
}

/** Toque com origem identificável (não direto). */
export function hasSource(t: TouchData): boolean {
  return !!(t.source || t.gclid || t.gbraid || t.wbraid || t.fbclid || t.msclkid || t.ttclid || t.referrer);
}

const WA_HOSTS = ['wa.me', 'api.whatsapp.com', 'web.whatsapp.com', 'whatsapp.com', 'www.whatsapp.com', 'chat.whatsapp.com'];

export function isWhatsAppLink(href: string | null | undefined): boolean {
  if (!href) return false;
  if (/^whatsapp:\/\//i.test(href)) return true;
  try {
    const u = new URL(href);
    return WA_HOSTS.includes(u.hostname.toLowerCase()) && !u.hostname.startsWith('chat.');
  } catch {
    return false;
  }
}

/** Telefone de destino do link (wa.me/<tel> ou ?phone=). */
export function extractTargetPhone(href: string): string | undefined {
  try {
    const u = new URL(href.replace(/^whatsapp:\/\//i, 'https://api.whatsapp.com/'));
    const fromParam = u.searchParams.get('phone');
    if (fromParam) return fromParam.replace(/\D/g, '') || undefined;
    if (u.hostname === 'wa.me') {
      const seg = u.pathname.split('/').filter(Boolean)[0] || '';
      if (/^\d{8,15}$/.test(seg)) return seg;
    }
  } catch {
    /* link inválido */
  }
  return undefined;
}

/**
 * Acrescenta o código de jornada ao texto pré-preenchido. Links curtos
 * (wa.me/message/...) não aceitam texto e são mantidos intactos.
 */
export function appendJourneyRef(href: string, code: string, template = DEFAULT_WA_REF_TEMPLATE): string {
  const ref = template.includes('{code}') ? template.replace('{code}', code) : `${template} ${code}`;
  const isScheme = /^whatsapp:\/\//i.test(href);
  try {
    const u = new URL(isScheme ? href.replace(/^whatsapp:\/\//i, 'https://whatsapp-scheme.invalid/') : href);
    if (u.hostname === 'wa.me' && u.pathname.startsWith('/message/')) return href;
    const text = u.searchParams.get('text');
    u.searchParams.set('text', text ? `${text} ${ref}` : ref);
    const out = u.toString();
    return isScheme ? out.replace('https://whatsapp-scheme.invalid/', 'whatsapp://') : out;
  } catch {
    return href;
  }
}

export function parseGaCookie(value?: string | null): string | undefined {
  if (!value) return undefined;
  const p = value.split('.');
  return p.length >= 4 ? `${p[p.length - 2]}.${p[p.length - 1]}` : undefined;
}
