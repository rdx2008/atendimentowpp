/**
 * Cliente HTTP do painel. O navegador fala apenas com a origem do web
 * (`/api/v1/...`), que é repassada à API pelo proxy em `app/api/[...path]`.
 *
 * - Access token apenas em memória.
 * - 401 => um único refresh compartilhado entre requisições concorrentes e nova tentativa.
 * - Refresh falhou => limpa o estado e o AuthProvider redireciona para /login.
 */

export const API_PREFIX = '/api/v1';
const CSRF_HEADER = { 'X-Requested-With': 'lead-platform' };

export interface FieldIssue {
  path: string;
  message: string;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  issues?: FieldIssue[];
  data?: unknown;

  constructor(status: number, message: string, opts: { code?: string; issues?: FieldIssue[]; data?: unknown } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = opts.code;
    this.issues = opts.issues;
    this.data = opts.data;
  }

  /** Mapa campo => mensagem (para formulários). */
  fieldErrors(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const i of this.issues || []) if (i.path && !out[i.path]) out[i.path] = i.message;
    return out;
  }
}

// ------------------------------------------------------------------ token
let accessToken: string | null = null;
const tokenListeners = new Set<(token: string | null) => void>();

export function getAccessToken() {
  return accessToken;
}

export function setAccessToken(token: string | null) {
  if (token === accessToken) return;
  accessToken = token;
  for (const l of tokenListeners) l(token);
}

export function onTokenChange(listener: (token: string | null) => void): () => void {
  tokenListeners.add(listener);
  return () => tokenListeners.delete(listener);
}

// -------------------------------------------------------------- handlers
type Handler = (err: ApiError) => void;
let authFailureHandler: (() => void) | null = null;
let errorCodeHandler: Handler | null = null;

/** Chamado quando a sessão não pode ser renovada. */
export function setAuthFailureHandler(fn: (() => void) | null) {
  authFailureHandler = fn;
}

/** Chamado para erros com códigos especiais (MFA_REQUIRED, TENANT_REQUIRED...). */
export function setErrorCodeHandler(fn: Handler | null) {
  errorCodeHandler = fn;
}

// --------------------------------------------------------------- refresh
let refreshPromise: Promise<string | null> | null = null;

async function doRefresh(attempt = 0): Promise<string | null> {
  let res: Response;
  try {
    res = await fetch(`${API_PREFIX}/auth/refresh`, {
      method: 'POST',
      headers: CSRF_HEADER,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    // Falha de rede: não derruba a sessão, apenas não renova.
    return null;
  }
  if (res.ok) {
    const data = (await res.json().catch(() => null)) as { accessToken?: string } | null;
    const token = data?.accessToken ?? null;
    setAccessToken(token);
    return token;
  }
  const err = await parseError(res);
  // Outra aba renovou ao mesmo tempo: tenta de novo com o cookie atualizado.
  if (res.status === 401 && attempt === 0 && /outra aba/i.test(err.message)) {
    await new Promise((r) => setTimeout(r, 400));
    return doRefresh(1);
  }
  setAccessToken(null);
  return null;
}

/** Renova o access token. Chamadas concorrentes compartilham a mesma promessa. */
export function refreshAccessToken(): Promise<string | null> {
  if (!refreshPromise) {
    refreshPromise = doRefresh().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

// ---------------------------------------------------------------- errors
export async function parseError(res: Response): Promise<ApiError> {
  let body: any = null;
  const text = await res.text().catch(() => '');
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  let message: string =
    (Array.isArray(body?.message) ? body.message.join('; ') : body?.message) ||
    body?.error ||
    defaultMessage(res.status);
  if (typeof message !== 'string') message = defaultMessage(res.status);
  const issues: FieldIssue[] | undefined = Array.isArray(body?.issues)
    ? body.issues.map((i: any) => ({
        path: Array.isArray(i?.path) ? i.path.join('.') : String(i?.path ?? ''),
        message: String(i?.message ?? ''),
      }))
    : undefined;
  return new ApiError(res.status, message, { code: body?.code, issues, data: body });
}

function defaultMessage(status: number) {
  if (status === 401) return 'Sessão expirada. Faça login novamente.';
  if (status === 403) return 'Você não tem permissão para esta ação.';
  if (status === 404) return 'Registro não encontrado.';
  if (status === 413) return 'Arquivo muito grande.';
  if (status === 429) return 'Muitas requisições. Aguarde alguns instantes.';
  if (status >= 500) return 'Erro no servidor. Tente novamente.';
  return 'Não foi possível concluir a operação.';
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.issues?.length) return `${err.message}: ${err.issues.map((i) => (i.path ? `${i.path} — ${i.message}` : i.message)).join('; ')}`;
    return err.message;
  }
  if (err instanceof Error) return err.message;
  return 'Erro inesperado';
}

// ---------------------------------------------------------------- fetch
export interface ApiOptions extends Omit<RequestInit, 'body'> {
  /** Corpo JSON (serializado automaticamente). */
  json?: unknown;
  /** Corpo bruto (FormData, Blob...). */
  body?: BodyInit | null;
  /** Não tenta refresh em 401 (login/refresh). */
  noRetry?: boolean;
}

function url(path: string) {
  if (path.startsWith('/api/')) return path;
  return `${API_PREFIX}${path.startsWith('/') ? path : `/${path}`}`;
}

/** Requisição autenticada retornando o Response cru (para blobs/streams). */
export async function apiFetch(path: string, opts: ApiOptions = {}): Promise<Response> {
  const { json, noRetry, headers: extra, body, ...rest } = opts;

  const build = (token: string | null): RequestInit => {
    const headers = new Headers(extra);
    headers.set('X-Requested-With', 'lead-platform');
    if (token) headers.set('Authorization', `Bearer ${token}`);
    let finalBody: BodyInit | null | undefined = body;
    if (json !== undefined) {
      headers.set('Content-Type', 'application/json');
      finalBody = JSON.stringify(json);
    }
    return { ...rest, headers, body: finalBody, credentials: 'same-origin', cache: 'no-store' };
  };

  // Se um refresh está em andamento, espera por ele para não gerar 401 desnecessário.
  if (refreshPromise) await refreshPromise.catch(() => null);

  let res = await fetch(url(path), build(accessToken));
  if (res.status === 401 && !noRetry) {
    const token = await refreshAccessToken();
    if (!token) {
      authFailureHandler?.();
      return res;
    }
    res = await fetch(url(path), build(token));
    if (res.status === 401) authFailureHandler?.();
  }
  return res;
}

/** Requisição autenticada que retorna JSON e lança ApiError em falhas. */
export async function api<T = any>(path: string, opts: ApiOptions = {}): Promise<T> {
  const res = await apiFetch(path, opts);
  if (!res.ok) {
    const err = await parseError(res);
    if (err.code) errorCodeHandler?.(err);
    throw err;
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as unknown as T;
  }
}

api.get = <T = any>(path: string, opts: ApiOptions = {}) => api<T>(path, { ...opts, method: 'GET' });
api.post = <T = any>(path: string, json?: unknown, opts: ApiOptions = {}) => api<T>(path, { ...opts, method: 'POST', json });
api.patch = <T = any>(path: string, json?: unknown, opts: ApiOptions = {}) => api<T>(path, { ...opts, method: 'PATCH', json });
api.put = <T = any>(path: string, json?: unknown, opts: ApiOptions = {}) => api<T>(path, { ...opts, method: 'PUT', json });
api.delete = <T = any>(path: string, opts: ApiOptions = {}) => api<T>(path, { ...opts, method: 'DELETE' });

/** Fetcher do SWR: a chave é o caminho relativo a /api/v1. */
export const swrFetcher = <T = any>(key: string) => api<T>(key);

// ----------------------------------------------------------- auth calls
export interface LoginResponse {
  accessToken: string;
  expiresIn: number;
  mfaSetupRequired?: boolean;
}

export async function login(input: { email: string; password: string; mfaCode?: string }): Promise<LoginResponse> {
  const data = await api<LoginResponse>('/auth/login', { method: 'POST', json: input, noRetry: true });
  setAccessToken(data.accessToken);
  return data;
}

export async function logout() {
  try {
    await fetch(`${API_PREFIX}/auth/logout`, { method: 'POST', headers: CSRF_HEADER, credentials: 'same-origin' });
  } catch {
    /* ignora */
  }
  setAccessToken(null);
}
