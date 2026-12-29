import { hashEmail, hashPhoneGoogle } from '../crypto';
import { fetchJson, IntegrationError } from '../http';
import type { CampaignDailyMetric } from '../meta/marketing';

export interface GoogleAdsCredentials {
  developerToken: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** ID da MCC quando a conta é gerenciada (sem hífens). */
  loginCustomerId?: string;
}

const tokenCache = new Map<string, { token: string; exp: number }>();

export async function getGoogleAccessToken(c: GoogleAdsCredentials): Promise<string> {
  const cacheKey = `${c.clientId}:${c.refreshToken.slice(-12)}`;
  const hit = tokenCache.get(cacheKey);
  if (hit && hit.exp > Date.now() + 60000) return hit.token;
  const { data } = await fetchJson('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    rawBody: new URLSearchParams({
      client_id: c.clientId,
      client_secret: c.clientSecret,
      refresh_token: c.refreshToken,
      grant_type: 'refresh_token',
    }).toString(),
  });
  if (!data?.access_token) throw new IntegrationError('OAuth Google sem access_token', 200, null, false);
  tokenCache.set(cacheKey, { token: data.access_token, exp: Date.now() + Number(data.expires_in || 3600) * 1000 });
  return data.access_token;
}

function cleanId(id: string) {
  return id.replace(/-/g, '');
}

function headers(c: GoogleAdsCredentials, token: string) {
  const h: Record<string, string> = { Authorization: `Bearer ${token}`, 'developer-token': c.developerToken };
  if (c.loginCustomerId) h['login-customer-id'] = cleanId(c.loginCustomerId);
  return h;
}

/** Formato exigido: yyyy-mm-dd hh:mm:ss+|-hh:mm */
export function formatGoogleDateTime(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${p(date.getUTCMonth() + 1)}-${p(date.getUTCDate())} ${p(date.getUTCHours())}:${p(
    date.getUTCMinutes(),
  )}:${p(date.getUTCSeconds())}+00:00`;
}

export interface ClickConversionInput {
  customerId: string;
  conversionAction: string; // customers/{id}/conversionActions/{id}
  occurredAt: Date;
  value?: string | null;
  currency?: string;
  orderId: string;
  gclid?: string | null;
  gbraid?: string | null;
  wbraid?: string | null;
  phone?: string | null;
  email?: string | null;
  apiVersion?: string;
  validateOnly?: boolean;
}

/**
 * Conversões offline (upload de click conversions). Sem gclid/gbraid/wbraid,
 * envia identificadores com hash (Enhanced Conversions for Leads).
 * `orderId` = event_id interno → deduplicação no Google.
 */
export async function uploadGoogleClickConversion(c: GoogleAdsCredentials, input: ClickConversionInput) {
  const token = await getGoogleAccessToken(c);
  const conversion: Record<string, unknown> = {
    conversionAction: input.conversionAction,
    conversionDateTime: formatGoogleDateTime(input.occurredAt),
    orderId: input.orderId,
  };
  if (input.value) {
    conversion.conversionValue = Number(input.value);
    conversion.currencyCode = input.currency || 'BRL';
  }
  if (input.gclid) conversion.gclid = input.gclid;
  else if (input.gbraid) conversion.gbraid = input.gbraid;
  else if (input.wbraid) conversion.wbraid = input.wbraid;
  else {
    const ids: Record<string, string>[] = [];
    const ph = hashPhoneGoogle(input.phone);
    const em = hashEmail(input.email);
    if (ph) ids.push({ hashedPhoneNumber: ph });
    if (em) ids.push({ hashedEmail: em });
    if (!ids.length) throw new IntegrationError('Sem click id nem identificador do usuário para o Google Ads', null, null, false);
    conversion.userIdentifiers = ids;
  }

  const version = input.apiVersion || 'v21';
  const { data } = await fetchJson(
    `https://googleads.googleapis.com/${version}/customers/${cleanId(input.customerId)}:uploadClickConversions`,
    {
      method: 'POST',
      headers: headers(c, token),
      body: { conversions: [conversion], partialFailure: true, validateOnly: !!input.validateOnly },
    },
  );
  if (data?.partialFailureError) {
    throw new IntegrationError(data.partialFailureError.message || 'Falha parcial no Google Ads', 200, data, false);
  }
  return data;
}

/** Investimento diário por campanha via GAQL (searchStream). */
export async function fetchGoogleCampaignMetrics(
  c: GoogleAdsCredentials,
  customerId: string,
  since: string,
  until: string,
  apiVersion = 'v21',
): Promise<CampaignDailyMetric[]> {
  const token = await getGoogleAccessToken(c);
  const query = `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, segments.date,
    metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions
    FROM campaign WHERE segments.date BETWEEN '${since}' AND '${until}'`;
  const { data } = await fetchJson(`https://googleads.googleapis.com/${apiVersion}/customers/${cleanId(customerId)}/googleAds:searchStream`, {
    method: 'POST',
    headers: headers(c, token),
    body: { query },
    timeoutMs: 60000,
  });
  const out: CampaignDailyMetric[] = [];
  for (const chunk of Array.isArray(data) ? data : [data]) {
    for (const r of chunk?.results || []) {
      out.push({
        externalCampaignId: String(r.campaign.id),
        campaignName: r.campaign.name,
        status: r.campaign.status,
        objective: r.campaign.advertisingChannelType,
        date: r.segments.date,
        spend: (Number(r.metrics.costMicros || 0) / 1_000_000).toFixed(2),
        impressions: Number(r.metrics.impressions || 0),
        clicks: Number(r.metrics.clicks || 0),
        conversions: String(r.metrics.conversions || 0),
      });
    }
  }
  return out;
}
