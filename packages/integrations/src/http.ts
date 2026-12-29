export class IntegrationError extends Error {
  constructor(
    message: string,
    public readonly status: number | null,
    public readonly body: unknown,
    /** Erros 4xx (exceto 408/429) não devem ser reprocessados. */
    public readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'IntegrationError';
  }
}

export interface FetchJsonOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  /** Corpo já serializado (ex.: form-urlencoded). */
  rawBody?: string;
}

export async function fetchJson<T = any>(url: string, opts: FetchJsonOptions = {}): Promise<{ status: number; data: T }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 20000);
  try {
    const headers: Record<string, string> = { Accept: 'application/json', ...(opts.headers || {}) };
    let body: string | undefined = opts.rawBody;
    if (opts.body !== undefined && body === undefined) {
      body = JSON.stringify(opts.body);
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    }
    const res = await fetch(url, { method: opts.method || (body ? 'POST' : 'GET'), headers, body, signal: controller.signal });
    const text = await res.text();
    let data: any = text;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      /* resposta não-JSON */
    }
    if (!res.ok) {
      const retryable = res.status >= 500 || res.status === 408 || res.status === 429;
      const msg = (data && (data.error?.message || data.message || data.error)) || `HTTP ${res.status}`;
      throw new IntegrationError(typeof msg === 'string' ? msg : JSON.stringify(msg), res.status, data, retryable);
    }
    return { status: res.status, data: data as T };
  } catch (err: any) {
    if (err instanceof IntegrationError) throw err;
    const aborted = err?.name === 'AbortError';
    throw new IntegrationError(aborted ? 'Timeout na integração' : `Falha de rede: ${err?.message || err}`, null, null, true);
  } finally {
    clearTimeout(timer);
  }
}

/** Remove segredos de objetos antes de persistir logs/respostas. */
export function redact<T>(value: T): T {
  const SECRET_KEYS = /token|secret|password|apikey|api_key|authorization|access_token/i;
  const walk = (v: any): any => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out: any = {};
      for (const [k, val] of Object.entries(v)) out[k] = SECRET_KEYS.test(k) ? '[REDACTED]' : walk(val);
      return out;
    }
    return v;
  };
  return walk(value);
}
