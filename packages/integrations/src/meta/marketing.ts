import { fetchJson } from '../http';
import { appSecretProof } from './oauth';

export interface CampaignDailyMetric {
  externalCampaignId: string;
  campaignName: string;
  status?: string;
  objective?: string;
  date: string; // YYYY-MM-DD
  spend: string;
  impressions: number;
  clicks: number;
  conversions?: string;
}

/** Meta Marketing API: investimento diário por campanha. */
export async function fetchMetaCampaignInsights(opts: {
  adAccountId: string; // sem o prefixo act_
  accessToken: string;
  since: string;
  until: string;
  graphVersion?: string;
  /** Com o segredo do app, envia appsecret_proof (obrigatório se o app exigir). */
  appSecret?: string;
}): Promise<CampaignDailyMetric[]> {
  const base = `https://graph.facebook.com/${opts.graphVersion || 'v27.0'}`;
  const acct = opts.adAccountId.replace(/^act_/, '');
  const params = new URLSearchParams({
    level: 'campaign',
    fields: 'campaign_id,campaign_name,objective,spend,impressions,clicks',
    time_increment: '1',
    time_range: JSON.stringify({ since: opts.since, until: opts.until }),
    limit: '500',
    access_token: opts.accessToken,
  });
  const proof = appSecretProof(opts.accessToken, opts.appSecret);
  if (proof) params.set('appsecret_proof', proof);
  const out: CampaignDailyMetric[] = [];
  let next: string | null = `${base}/act_${acct}/insights?${params}`;
  let guard = 0;
  while (next && guard++ < 50) {
    const res: { status: number; data: any } = await fetchJson(next);
    const data = res.data;
    for (const row of data?.data || []) {
      out.push({
        externalCampaignId: String(row.campaign_id),
        campaignName: row.campaign_name,
        objective: row.objective,
        date: row.date_start,
        spend: String(row.spend ?? '0'),
        impressions: Number(row.impressions || 0),
        clicks: Number(row.clicks || 0),
      });
    }
    next = data?.paging?.next || null;
  }
  return out;
}
