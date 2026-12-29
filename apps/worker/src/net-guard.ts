import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * Proteção contra SSRF: o domínio do site é informado pelo cliente, então o worker
 * não pode buscar endereços internos (postgres, redis, evolution, metadata da nuvem...).
 */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v === '::1' || v === '::') return true;
    if (v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80')) return true;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return mapped ? isPrivateAddress(mapped[1]) : false;
  }
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

export async function assertPublicHost(hostname: string) {
  if (!hostname.includes('.') || /\.(local|internal|localhost)$/i.test(hostname)) throw new Error('Host não público');
  const addrs = isIP(hostname) ? [{ address: hostname }] : await lookup(hostname, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new Error('Host resolve para endereço privado');
}

/** GET com limite de tamanho, timeout e validação de cada redirecionamento. */
export async function safeFetchText(url: string, opts: { timeoutMs?: number; maxBytes?: number; maxRedirects?: number } = {}) {
  let current = url;
  for (let i = 0; i <= (opts.maxRedirects ?? 3); i++) {
    const u = new URL(current);
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Protocolo não permitido');
    await assertPublicHost(u.hostname);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 10000);
    try {
      const res = await fetch(current, {
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'User-Agent': 'LeadPlatform-TagHealth/1.0', Accept: 'text/html' },
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        current = new URL(res.headers.get('location')!, current).toString();
        continue;
      }
      const reader = res.body?.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      const max = opts.maxBytes ?? 2 * 1024 * 1024;
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) {
          await reader.cancel();
          break;
        }
        chunks.push(value);
      }
      return { status: res.status, finalUrl: current, body: Buffer.concat(chunks).toString('utf8') };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Redirecionamentos demais');
}
