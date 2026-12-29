import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Cabeçalhos da requisição que não devem ser repassados à API. */
const SKIP_REQUEST = new Set([
  'host',
  'connection',
  'content-length',
  'accept-encoding',
  // hop-by-hop: o fetch (undici) rejeita alguns deles (ex.: expect, transfer-encoding)
  'expect',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);
/** Cabeçalhos hop-by-hop / de codificação que não devem voltar ao navegador. */
const SKIP_RESPONSE = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'content-encoding',
  'content-length',
  'set-cookie',
]);

function apiBase() {
  return (process.env.API_INTERNAL_URL || 'http://localhost:3001').replace(/\/+$/, '');
}

type Ctx = { params: Promise<{ path: string[] }> };

async function proxy(req: NextRequest, ctx: Ctx): Promise<Response> {
  const { path = [] } = await ctx.params;
  if (path.some((s) => s === '..' || s === '.')) {
    return Response.json({ message: 'Caminho inválido' }, { status: 400 });
  }
  const search = req.nextUrl.search;
  const target = `${apiBase()}/api/${path.map(encodeURIComponent).join('/')}${search}`;

  const headers = new Headers();
  req.headers.forEach((value, key) => {
    if (!SKIP_REQUEST.has(key.toLowerCase())) headers.set(key, value);
  });

  const clientIp =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || undefined;
  const priorXff = req.headers.get('x-forwarded-for');
  if (priorXff) headers.set('x-forwarded-for', priorXff);
  else if (clientIp) headers.set('x-forwarded-for', clientIp);
  headers.set('x-forwarded-host', req.headers.get('x-forwarded-host') || req.headers.get('host') || req.nextUrl.host);
  headers.set('x-forwarded-proto', req.headers.get('x-forwarded-proto') || req.nextUrl.protocol.replace(/:$/, ''));

  const method = req.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD' && req.body !== null;

  const init: RequestInit & { duplex?: 'half' } = {
    method,
    headers,
    redirect: 'manual',
    cache: 'no-store',
    signal: req.signal,
  };
  if (hasBody) {
    init.body = req.body;
    init.duplex = 'half';
  }

  let upstream: Response;
  try {
    upstream = await fetch(target, init);
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') return new Response(null, { status: 499 });
    console.error(`[proxy] ${method} ${target} falhou:`, (err as Error)?.message, (err as { cause?: unknown })?.cause ?? '');
    return Response.json({ message: 'Não foi possível conectar à API. Tente novamente em instantes.' }, { status: 502 });
  }

  const resHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    if (!SKIP_RESPONSE.has(key.toLowerCase())) resHeaders.set(key, value);
  });
  for (const cookie of upstream.headers.getSetCookie()) resHeaders.append('set-cookie', cookie);

  const noBody = method === 'HEAD' || upstream.status === 204 || upstream.status === 304;
  return new Response(noBody ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: resHeaders,
  });
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
export const HEAD = proxy;
export const OPTIONS = proxy;
