import { createHash, randomBytes } from 'node:crypto';
import { fetchJson, IntegrationError } from '../http';
import { getGoogleAccessToken, type GoogleAdsCredentials } from './ads';

export const DEFAULT_GOOGLE_ADS_API_VERSION = 'v26';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
/** Acesso à API do Google Ads + e-mail de quem autorizou (exibido no painel). */
export const GOOGLE_ADS_SCOPES = ['https://www.googleapis.com/auth/adwords', 'openid', 'email'];

/** Configuração do app OAuth da plataforma (variáveis de ambiente, uma vez para todas as empresas). */
export interface GooglePlatformApp {
  clientId: string;
  clientSecret: string;
  developerToken: string;
}

export function googlePlatformAppFromEnv(env: Record<string, string | undefined>): Partial<GooglePlatformApp> {
  return {
    clientId: env.GOOGLE_OAUTH_CLIENT_ID || undefined,
    clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET || undefined,
    developerToken: env.GOOGLE_ADS_DEVELOPER_TOKEN || undefined,
  };
}

/** Credenciais guardadas por conta: login (OAuth) ou modo manual (legado/avançado). */
export type StoredGoogleCredentials =
  | { authType: 'oauth'; refreshToken: string; loginCustomerId?: string }
  | (GoogleAdsCredentials & { authType?: 'manual' });

/** Monta as credenciais completas: OAuth usa o app da plataforma; manual usa o que foi informado. */
export function resolveGoogleAdsCredentials(stored: StoredGoogleCredentials, app?: Partial<GooglePlatformApp>): GoogleAdsCredentials {
  if (stored.authType === 'oauth') {
    if (!app?.clientId || !app.clientSecret || !app.developerToken) {
      throw new IntegrationError('Login com Google não configurado na plataforma (GOOGLE_OAUTH_CLIENT_ID/SECRET e GOOGLE_ADS_DEVELOPER_TOKEN)', null, null, false);
    }
    return {
      clientId: app.clientId,
      clientSecret: app.clientSecret,
      developerToken: app.developerToken,
      refreshToken: stored.refreshToken,
      loginCustomerId: stored.loginCustomerId,
    };
  }
  return stored;
}

export function pkcePair() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function googleAuthUrl(opts: { clientId: string; redirectUri: string; state: string; codeChallenge: string }) {
  const params = new URLSearchParams({
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    response_type: 'code',
    scope: GOOGLE_ADS_SCOPES.join(' '),
    // offline + consent: garante o refresh_token mesmo se o usuário já autorizou antes.
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state: opts.state,
    code_challenge: opts.codeChallenge,
    code_challenge_method: 'S256',
  });
  return `${AUTH_URL}?${params}`;
}

/** E-mail do id_token recebido diretamente do endpoint de token do Google (canal TLS). */
function emailFromIdToken(idToken?: string): string | undefined {
  if (!idToken) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString('utf8'));
    return typeof payload.email === 'string' ? payload.email : undefined;
  } catch {
    return undefined;
  }
}

export async function exchangeGoogleCode(opts: {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  code: string;
  codeVerifier: string;
}): Promise<{ refreshToken: string; accessToken: string; email?: string; scopes: string[] }> {
  const { data } = await fetchJson(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    rawBody: new URLSearchParams({
      client_id: opts.clientId,
      client_secret: opts.clientSecret,
      redirect_uri: opts.redirectUri,
      code: opts.code,
      code_verifier: opts.codeVerifier,
      grant_type: 'authorization_code',
    }).toString(),
  });
  if (!data?.access_token) throw new IntegrationError('Google não devolveu access_token', 200, null, false);
  if (!data.refresh_token) throw new IntegrationError('Google não devolveu refresh_token', 200, null, false);
  return {
    refreshToken: data.refresh_token,
    accessToken: data.access_token,
    email: emailFromIdToken(data.id_token),
    scopes: String(data.scope || '').split(' ').filter(Boolean),
  };
}

export interface GoogleAdsAccountOption {
  externalAccountId: string;
  name: string | null;
  currency: string | null;
  /** MCC pela qual a conta é acessada (header login-customer-id). */
  loginCustomerId?: string;
  testAccount: boolean;
  /** Aviso quando não foi possível ler os detalhes (ex.: developer token sem aprovação). */
  warning?: string;
}

function adsHeaders(accessToken: string, developerToken: string, loginCustomerId?: string) {
  const h: Record<string, string> = { Authorization: `Bearer ${accessToken}`, 'developer-token': developerToken };
  if (loginCustomerId) h['login-customer-id'] = loginCustomerId;
  return h;
}

async function gaqlSearch(version: string, customerId: string, query: string, headers: Record<string, string>): Promise<any[]> {
  const out: any[] = [];
  let pageToken: string | undefined;
  let guard = 0;
  do {
    const { data } = await fetchJson(`https://googleads.googleapis.com/${version}/customers/${customerId}/googleAds:search`, {
      method: 'POST',
      headers,
      body: { query, ...(pageToken ? { pageToken } : {}) },
      timeoutMs: 30000,
    });
    out.push(...(data?.results || []));
    pageToken = data?.nextPageToken || undefined;
  } while (pageToken && guard++ < 20);
  return out;
}

const MAX_ACCOUNTS = 300;

/**
 * Contas que o usuário pode usar: as acessíveis diretamente e, nas MCCs, as contas-clientes
 * (nível 1). Contas gerenciadoras em si não recebem campanhas e ficam de fora.
 */
export async function listGoogleAdsAccounts(opts: {
  accessToken: string;
  developerToken: string;
  apiVersion?: string;
}): Promise<GoogleAdsAccountOption[]> {
  const version = opts.apiVersion || DEFAULT_GOOGLE_ADS_API_VERSION;
  const { data } = await fetchJson(`https://googleads.googleapis.com/${version}/customers:listAccessibleCustomers`, {
    headers: adsHeaders(opts.accessToken, opts.developerToken),
  });
  const ids: string[] = (data?.resourceNames || []).map((r: string) => r.split('/')[1]).filter(Boolean);
  const found = new Map<string, GoogleAdsAccountOption>();

  for (const id of ids.slice(0, 50)) {
    if (found.size >= MAX_ACCOUNTS) break;
    try {
      const [row] = await gaqlSearch(
        version,
        id,
        'SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.manager, customer.test_account FROM customer',
        adsHeaders(opts.accessToken, opts.developerToken),
      );
      const c = row?.customer;
      if (c?.manager) {
        const clients = await gaqlSearch(
          version,
          id,
          "SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.manager, customer_client.test_account FROM customer_client WHERE customer_client.level <= 1 AND customer_client.status = 'ENABLED'",
          adsHeaders(opts.accessToken, opts.developerToken, id),
        );
        for (const r of clients) {
          const cc = r.customerClient;
          const ccId = String(cc?.id || '');
          if (!ccId || cc.manager || found.has(ccId)) continue;
          found.set(ccId, { externalAccountId: ccId, name: cc.descriptiveName ?? null, currency: cc.currencyCode ?? null, loginCustomerId: id, testAccount: !!cc.testAccount });
          if (found.size >= MAX_ACCOUNTS) break;
        }
      } else if (!found.has(id)) {
        found.set(id, { externalAccountId: id, name: c?.descriptiveName ?? null, currency: c?.currencyCode ?? null, testAccount: !!c?.testAccount });
      }
    } catch (err: any) {
      // Ex.: developer token só com acesso de teste lendo conta real. A conta ainda aparece, com aviso.
      if (!found.has(id)) found.set(id, { externalAccountId: id, name: null, currency: null, testAccount: false, warning: String(err?.message || err).slice(0, 200) });
    }
  }
  return [...found.values()];
}

export interface GoogleConversionAction {
  resourceName: string;
  name: string;
  type: string;
  category: string | null;
  /** Só ações do tipo UPLOAD_CLICKS aceitam conversões enviadas pela plataforma. */
  uploadable: boolean;
}

export async function listGoogleConversionActions(c: GoogleAdsCredentials, customerId: string, apiVersion?: string): Promise<GoogleConversionAction[]> {
  const version = apiVersion || DEFAULT_GOOGLE_ADS_API_VERSION;
  const token = await getGoogleAccessToken(c);
  const rows = await gaqlSearch(
    version,
    customerId.replace(/-/g, ''),
    "SELECT conversion_action.resource_name, conversion_action.name, conversion_action.type, conversion_action.category FROM conversion_action WHERE conversion_action.status = 'ENABLED'",
    adsHeaders(token, c.developerToken, c.loginCustomerId?.replace(/-/g, '')),
  );
  return rows
    .map((r) => r.conversionAction)
    .filter(Boolean)
    .map((a) => ({ resourceName: a.resourceName, name: a.name, type: a.type, category: a.category ?? null, uploadable: a.type === 'UPLOAD_CLICKS' }))
    .sort((a, b) => Number(b.uploadable) - Number(a.uploadable) || a.name.localeCompare(b.name));
}
