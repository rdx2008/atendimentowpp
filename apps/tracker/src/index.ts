import type { BrowserIds, TouchData, TrackerEventPayload, TrackingEventName } from '@lead/shared/src/events';
import { appendJourneyRef, extractTargetPhone, hasSource, isWhatsAppLink, parseGaCookie, parseTouch, randomId, randomJourneyCode } from './core';

/**
 * Lead Platform Tracker — independente de GTM.
 * <script src="https://cdn.seudominio.com/tracker.min.js" data-site-id="SITE_KEY" async></script>
 *
 * API: window.leadPlatform.consent(true|false) · .track(nome, props) · .visitorId()
 */
(function () {
  const w = window as any;
  if (w.__leadPlatformLoaded) return;
  w.__leadPlatformLoaded = true;

  const script = (document.currentScript as HTMLScriptElement | null) || document.querySelector<HTMLScriptElement>('script[data-site-id]');
  const siteKey = script?.dataset.siteId;
  if (!script || !siteKey) return;
  const api = (script.dataset.api || new URL(script.src).origin).replace(/\/$/, '');

  const VISITOR = '_lpv';
  const SESSION = '_lps';
  const FIRST = '_lp_ft';
  const LAST = '_lp_lt';
  const SESSION_MS = 30 * 60000;

  type Consent = 'granted' | 'denied' | 'unknown';
  let cfg = { enabled: true, consentMode: 'OPTIONAL' as 'DISABLED' | 'OPTIONAL' | 'REQUIRED', waRef: { enabled: true, template: '(ref: {code})' } };
  let consent: Consent = (script.dataset.consent as Consent) || 'unknown';
  let ready = false;
  const queue: TrackerEventPayload[] = [];
  const pending: Array<() => void> = [];
  let flushTimer: ReturnType<typeof setTimeout> | undefined;

  // ------------------------------------------------------------ armazenamento
  function getCookie(name: string): string | undefined {
    const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
    return m ? decodeURIComponent(m[1]) : undefined;
  }
  /** Grava no domínio registrável (compartilha entre subdomínios do site). */
  function setCookie(name: string, value: string, days: number) {
    const exp = new Date(Date.now() + days * 86400000).toUTCString();
    const parts = location.hostname.split('.');
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    for (let i = parts.length - 2; i >= 0; i--) {
      const domain = parts.slice(i).join('.');
      document.cookie = `${name}=${encodeURIComponent(value)}; expires=${exp}; path=/; domain=${domain}; SameSite=Lax${secure}`;
      if (getCookie(name) === value) return;
    }
    document.cookie = `${name}=${encodeURIComponent(value)}; expires=${exp}; path=/; SameSite=Lax${secure}`;
  }
  const canPersist = () => cfg.consentMode !== 'REQUIRED' || consent === 'granted';
  function lsGet<T>(k: string): T | undefined {
    try {
      const v = localStorage.getItem(k);
      return v ? (JSON.parse(v) as T) : undefined;
    } catch {
      return undefined;
    }
  }
  function lsSet(k: string, v: unknown) {
    try {
      if (canPersist()) localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* modo privado */
    }
  }

  // --------------------------------------------------- visitante e sessão
  let memVisitor = '';
  let memSession = '';
  function visitorId(): string {
    let v = getCookie(VISITOR) || memVisitor;
    if (!v) v = randomId();
    memVisitor = v;
    if (canPersist()) setCookie(VISITOR, v, 390);
    return v;
  }
  let newSession = false;
  function sessionId(touch: TouchData): string {
    const raw = getCookie(SESSION) || memSession;
    const [id, last] = raw ? raw.split('.') : [];
    const expired = !id || !last || Date.now() - Number(last) > SESSION_MS;
    // Nova origem de campanha também inicia nova sessão (como no GA).
    const sid = expired || (hasSource(touch) && touch.source !== lsGet<TouchData>(LAST)?.source) ? randomId() : id;
    newSession = sid !== id;
    memSession = `${sid}.${Date.now()}`;
    if (canPersist()) setCookie(SESSION, memSession, 1);
    return sid;
  }

  function browserIds(touch: TouchData): BrowserIds {
    const fbp = getCookie('_fbp');
    let fbc = getCookie('_fbc');
    if (!fbc && touch.fbclid) fbc = `fb.1.${Date.now()}.${touch.fbclid}`;
    return { fbp, fbc, gaClientId: parseGaCookie(getCookie('_ga')) };
  }

  const pageTouch = parseTouch(location.href, document.referrer);
  const sid = sessionId(pageTouch);
  if (hasSource(pageTouch)) {
    if (!lsGet(FIRST)) lsSet(FIRST, pageTouch); // primeiro toque: nunca sobrescrito
    lsSet(LAST, pageTouch); // último toque não direto
  }

  // ------------------------------------------------------------------- envio
  function payload(eventName: TrackingEventName, extra: Partial<TrackerEventPayload> = {}): TrackerEventPayload {
    const touch = parseTouch(location.href, document.referrer);
    return {
      eventId: randomId(),
      eventName,
      ts: Date.now(),
      visitorId: visitorId(),
      sessionId: sid,
      url: location.href.slice(0, 2000),
      title: document.title.slice(0, 500),
      referrer: document.referrer.slice(0, 2000) || undefined,
      touch,
      firstTouch: lsGet<TouchData>(FIRST) || (hasSource(pageTouch) ? pageTouch : undefined),
      lastTouch: lsGet<TouchData>(LAST),
      ids: canPersist() ? browserIds(touch) : undefined,
      consent,
      ...extra,
    };
  }

  function flush(useBeacon = false) {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = undefined;
    if (!ready || !cfg.enabled || !queue.length) return;
    if (cfg.consentMode === 'REQUIRED' && consent !== 'granted') return;
    while (queue.length) {
      const body = JSON.stringify({ siteKey, events: queue.splice(0, 20) });
      const url = `${api}/api/v1/tracking/events`;
      // text/plain evita preflight CORS; sendBeacon sobrevive à troca de página.
      if (useBeacon && navigator.sendBeacon && navigator.sendBeacon(url, new Blob([body], { type: 'text/plain' }))) continue;
      fetch(url, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'text/plain' }, credentials: 'omit' }).catch(() => undefined);
    }
  }

  function track(eventName: TrackingEventName, extra: Partial<TrackerEventPayload> = {}, immediate = false) {
    const run = () => {
      if (!cfg.enabled) return;
      queue.push(payload(eventName, extra));
      if (queue.length > 50) queue.splice(0, queue.length - 50);
      if (immediate) flush(true);
      else if (!flushTimer) flushTimer = setTimeout(() => flush(), 1000);
    };
    if (ready) run();
    else pending.push(run);
  }

  // ------------------------------------------------------------- WhatsApp
  document.addEventListener(
    'click',
    (ev) => {
      const a = (ev.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || !isWhatsAppLink(a.href)) return;
      const code = randomJourneyCode();
      // O href é reescrito antes da navegação, ainda na fase de captura.
      if (cfg.waRef.enabled && cfg.enabled) a.href = appendJourneyRef(a.href, code, cfg.waRef.template);
      track('whatsapp_click', { journeyCode: code, targetPhone: extractTargetPhone(a.href), props: { linkText: (a.textContent || '').trim().slice(0, 100) } }, true);
    },
    true,
  );

  // ------------------------------------------------------------------ SPA
  let lastPath = location.pathname + location.search;
  const onRoute = () => {
    const p = location.pathname + location.search;
    if (p !== lastPath) {
      lastPath = p;
      track('page_view');
    }
  };
  for (const m of ['pushState', 'replaceState'] as const) {
    const orig = history[m];
    history[m] = function (this: History, ...args: any[]) {
      const r = orig.apply(this, args as any);
      setTimeout(onRoute, 0);
      return r;
    } as any;
  }
  addEventListener('popstate', onRoute);
  addEventListener('pagehide', () => flush(true));
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush(true));

  // ------------------------------------------------------------- API pública
  const publicApi = {
    consent(granted: boolean) {
      consent = granted ? 'granted' : 'denied';
      if (granted) {
        visitorId();
        lsSet(FIRST, lsGet(FIRST) || (hasSource(pageTouch) ? pageTouch : undefined));
      }
      flush();
    },
    track(name: string, props?: Record<string, string | number | boolean | null>) {
      track('custom', { props: { ...(props || {}), name: String(name).slice(0, 100) } });
    },
    visitorId: () => memVisitor || visitorId(),
  };
  const preQueued: any[] = Array.isArray(w.leadPlatform) ? w.leadPlatform : [];
  w.leadPlatform = publicApi;

  // -------------------------------------------------------------- inicialização
  fetch(`${api}/api/v1/tracking/config?siteKey=${encodeURIComponent(siteKey)}`, { credentials: 'omit' })
    .then((r) => (r.ok ? r.json() : null))
    .then((c) => {
      if (c) cfg = { ...cfg, ...c, waRef: { ...cfg.waRef, ...(c.waRef || {}) } };
    })
    .catch(() => undefined)
    .finally(() => {
      ready = true;
      if (newSession) track('session_start');
      track('page_view');
      pending.splice(0).forEach((fn) => fn());
      for (const item of preQueued) if (Array.isArray(item) && typeof (publicApi as any)[item[0]] === 'function') (publicApi as any)[item[0]](...item.slice(1));
    });
})();
