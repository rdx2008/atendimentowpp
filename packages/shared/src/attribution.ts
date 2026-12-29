import type { TouchData } from './events';

const SEARCH_ENGINES = ['google.', 'bing.', 'yahoo.', 'duckduckgo.', 'ecosia.', 'yandex.', 'baidu.'];
const SOCIAL = ['facebook.', 'instagram.', 'fb.', 'l.instagram', 'lm.facebook', 'linkedin.', 't.co', 'twitter.', 'x.com', 'tiktok.', 'youtube.', 'pinterest.'];

function hostOf(url?: string): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Deriva source/medium quando não há UTM. Ordem: UTM > click id > referrer > direto.
 * Nunca sobrescreve UTMs explícitas.
 */
export function classifyTouch(touch: TouchData, ownHost?: string): TouchData {
  const out: TouchData = { ...touch };
  if (out.source) return out;

  if (out.gclid || out.gbraid || out.wbraid) return { ...out, source: 'google', medium: 'cpc' };
  if (out.fbclid) return { ...out, source: 'facebook', medium: out.medium || 'paid_social' };
  if (out.msclkid) return { ...out, source: 'bing', medium: 'cpc' };
  if (out.ttclid) return { ...out, source: 'tiktok', medium: 'paid_social' };

  const refHost = hostOf(out.referrer);
  if (refHost && (!ownHost || !refHost.endsWith(ownHost))) {
    if (SEARCH_ENGINES.some((s) => refHost.includes(s))) return { ...out, source: refHost.replace(/^www\./, ''), medium: 'organic' };
    if (SOCIAL.some((s) => refHost.includes(s))) return { ...out, source: refHost.replace(/^www\./, ''), medium: 'social' };
    return { ...out, source: refHost.replace(/^www\./, ''), medium: 'referral' };
  }
  return { ...out, source: '(direct)', medium: '(none)' };
}

export function isDirectTouch(touch?: TouchData | null): boolean {
  if (!touch) return true;
  return !touch.source || touch.source === '(direct)';
}

export function hasPaidClickId(touch?: TouchData | null): boolean {
  return !!(touch && (touch.gclid || touch.gbraid || touch.wbraid || touch.fbclid || touch.msclkid || touch.ttclid));
}

/** Constrói o cookie _fbc a partir do fbclid, conforme formato da Meta. */
export function buildFbc(fbclid: string, ts = Date.now()): string {
  return `fb.1.${ts}.${fbclid}`;
}

/** Extrai o client_id do GA4 a partir do cookie _ga (GA1.1.123.456 => 123.456). */
export function parseGaClientId(gaCookie?: string | null): string | undefined {
  if (!gaCookie) return undefined;
  const parts = gaCookie.split('.');
  if (parts.length >= 4) return `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  return undefined;
}
