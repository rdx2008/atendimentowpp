import { createHmac } from 'node:crypto';
import { fetchJson, IntegrationError } from '../http';

export const DEFAULT_META_GRAPH_VERSION = 'v27.0';
/** Leitura de contas e métricas de anúncio. */
export const META_ADS_SCOPES = ['ads_read'];

/** appsecret_proof: exigido quando o app tem "Exigir chave secreta do app" ativado (recomendado). */
export function appSecretProof(accessToken: string, appSecret?: string): string | undefined {
  return appSecret ? createHmac('sha256', appSecret).update(accessToken).digest('hex') : undefined;
}

export function metaAuthUrl(opts: { appId: string; redirectUri: string; state: string; graphVersion?: string }) {
  const params = new URLSearchParams({
    client_id: opts.appId,
    redirect_uri: opts.redirectUri,
    state: opts.state,
    response_type: 'code',
    scope: META_ADS_SCOPES.join(','),
  });
  return `https://www.facebook.com/${opts.graphVersion || DEFAULT_META_GRAPH_VERSION}/dialog/oauth?${params}`;
}

/** Troca o código por um token de longa duração (~60 dias). */
export async function exchangeMetaCode(opts: {
  appId: string;
  appSecret: string;
  redirectUri: string;
  code: string;
  graphVersion?: string;
}): Promise<{ accessToken: string; expiresAt: Date | null; userName?: string }> {
  const base = `https://graph.facebook.com/${opts.graphVersion || DEFAULT_META_GRAPH_VERSION}`;
  const short = await fetchJson(
    `${base}/oauth/access_token?${new URLSearchParams({ client_id: opts.appId, client_secret: opts.appSecret, redirect_uri: opts.redirectUri, code: opts.code })}`,
  );
  const shortToken = short.data?.access_token;
  if (!shortToken) throw new IntegrationError('Meta não devolveu access_token', 200, null, false);

  const long = await fetchJson(
    `${base}/oauth/access_token?${new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: opts.appId, client_secret: opts.appSecret, fb_exchange_token: shortToken })}`,
  );
  const accessToken: string = long.data?.access_token || shortToken;
  const expiresIn = Number(long.data?.expires_in || 0);

  let userName: string | undefined;
  try {
    const me = await fetchJson(`${base}/me?${new URLSearchParams({ fields: 'name', access_token: accessToken, ...proofParam(accessToken, opts.appSecret) })}`);
    userName = me.data?.name;
  } catch {
    /* nome é só informativo */
  }
  return { accessToken, expiresAt: expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000) : null, userName };
}

function proofParam(token: string, appSecret?: string): Record<string, string> {
  const p = appSecretProof(token, appSecret);
  return p ? { appsecret_proof: p } : {};
}

export interface MetaAdAccountOption {
  externalAccountId: string;
  name: string | null;
  currency: string | null;
  /** 1 = ativa (demais: desativada, pendente de pagamento etc.). */
  accountStatus: number | null;
  businessName: string | null;
}

export async function listMetaAdAccounts(opts: { accessToken: string; appSecret?: string; graphVersion?: string }): Promise<MetaAdAccountOption[]> {
  const base = `https://graph.facebook.com/${opts.graphVersion || DEFAULT_META_GRAPH_VERSION}`;
  const params = new URLSearchParams({
    fields: 'account_id,name,currency,account_status,business{name}',
    limit: '200',
    access_token: opts.accessToken,
    ...proofParam(opts.accessToken, opts.appSecret),
  });
  const out: MetaAdAccountOption[] = [];
  let next: string | null = `${base}/me/adaccounts?${params}`;
  let guard = 0;
  while (next && guard++ < 10) {
    const res: { data: any } = await fetchJson(next);
    for (const a of res.data?.data || []) {
      out.push({
        externalAccountId: String(a.account_id),
        name: a.name ?? null,
        currency: a.currency ?? null,
        accountStatus: typeof a.account_status === 'number' ? a.account_status : null,
        businessName: a.business?.name ?? null,
      });
    }
    next = res.data?.paging?.next || null;
  }
  return out;
}
