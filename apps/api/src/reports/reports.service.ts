import { Injectable } from '@nestjs/common';
import { Prisma } from '@lead/database';
import type { DashboardQuery } from '@lead/shared';
import type { TenantUser } from '../common/auth-user';
import { DbService } from '../common/db.service';

const n = (v: unknown) => Number(v ?? 0);
const div = (a: number, b: number) => (b > 0 ? a / b : null);
const round = (v: number | null, d = 2) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);

/**
 * Indicadores (seção 8). Regras de cálculo (8.5):
 *  CPL = Investimento / Leads válidos · CPA = Investimento / Vendas atribuídas
 *  Conversão = Vendas / Leads × 100 · ROAS = Receita atribuída / Investimento
 * Períodos interpretados no fuso horário da empresa.
 */
@Injectable()
export class ReportsService {
  constructor(private readonly db: DbService) {}

  private async range(u: TenantUser, q: { from: string; to: string }) {
    const t = await this.db.system.tenant.findUniqueOrThrow({ where: { id: u.tenantId }, select: { timezone: true, currency: true } });
    return { tz: t.timezone, currency: t.currency, from: q.from, to: q.to };
  }

  async dashboard(u: TenantUser, q: DashboardQuery) {
    const r = await this.range(u, q);
    const start = Prisma.sql`((${r.from}::date)::timestamp AT TIME ZONE ${r.tz})`;
    const end = Prisma.sql`(((${r.to}::date + 1))::timestamp AT TIME ZONE ${r.tz})`;
    const site = q.websiteId ? Prisma.sql`AND l.website_id = ${q.websiteId}::uuid` : Prisma.empty;
    const leadDate = q.leadDefinition === 'conversation_started' ? Prisma.sql`l.first_message_at` : Prisma.sql`l.created_at`;

    return this.db.tenant(u.tenantId, async (tx) => {
      const [totals] = await tx.$queryRaw<any[]>`
        SELECT
          (SELECT count(*) FROM leads l WHERE l.deleted_at IS NULL AND ${leadDate} >= ${start} AND ${leadDate} < ${end} ${site}) AS leads,
          (SELECT count(*) FROM messages m WHERE m.direction = 'INBOUND' AND m.received_at >= ${start} AND m.received_at < ${end}) AS messages_received,
          (SELECT count(*) FROM conversion_events c JOIN leads l ON l.id = c.lead_id WHERE c.event_name = 'lead_qualified' AND c.occurred_at >= ${start} AND c.occurred_at < ${end} ${site}) AS qualified,
          (SELECT count(*) FROM conversion_events c JOIN leads l ON l.id = c.lead_id WHERE c.event_name = 'quote_sent' AND c.occurred_at >= ${start} AND c.occurred_at < ${end} ${site}) AS quotes,
          (SELECT count(*) FROM conversion_events c JOIN leads l ON l.id = c.lead_id WHERE c.event_name = 'sale_completed' AND c.occurred_at >= ${start} AND c.occurred_at < ${end} ${site}) AS sales,
          (SELECT coalesce(sum(c.conversion_value), 0) FROM conversion_events c JOIN leads l ON l.id = c.lead_id WHERE c.event_name = 'sale_completed' AND c.occurred_at >= ${start} AND c.occurred_at < ${end} ${site}) AS revenue,
          (SELECT coalesce(sum(spend), 0) FROM campaign_metrics_daily WHERE date >= ${r.from}::date AND date <= ${r.to}::date) AS spend`;

      const byCampaign = await tx.$queryRaw<any[]>`
        SELECT coalesce(a.campaign, '(sem campanha)') AS campaign,
               coalesce(a.source, '(desconhecida)') AS source,
               count(DISTINCT l.id) AS leads,
               count(DISTINCT l.id) FILTER (WHERE l.status = 'WON') AS sales,
               coalesce(sum(l.sale_value) FILTER (WHERE l.status = 'WON'), 0) AS revenue
        FROM leads l
        LEFT JOIN LATERAL (
          SELECT la.campaign, la.source FROM lead_attributions la
          WHERE la.lead_id = l.id AND la.attribution_type IN ('CTWA', 'LAST_NON_DIRECT', 'FIRST_TOUCH')
          ORDER BY CASE la.attribution_type WHEN 'CTWA' THEN 0 WHEN 'LAST_NON_DIRECT' THEN 1 ELSE 2 END
          LIMIT 1
        ) a ON true
        WHERE l.deleted_at IS NULL AND ${leadDate} >= ${start} AND ${leadDate} < ${end} ${site}
        GROUP BY 1, 2 ORDER BY leads DESC LIMIT 100`;

      const spendByCampaign = await tx.$queryRaw<any[]>`
        SELECT c.name, c.external_campaign_id, aa.platform, coalesce(sum(m.spend), 0) AS spend, coalesce(sum(m.clicks), 0) AS clicks
        FROM campaigns c
        JOIN ad_accounts aa ON aa.id = c.ad_account_id
        LEFT JOIN campaign_metrics_daily m ON m.campaign_id = c.id AND m.date >= ${r.from}::date AND m.date <= ${r.to}::date
        GROUP BY c.id, aa.platform HAVING coalesce(sum(m.spend), 0) > 0`;

      const attributionQuality = await tx.$queryRaw<any[]>`
        SELECT l.attribution_status AS status, count(*) AS total FROM leads l
        WHERE l.deleted_at IS NULL AND ${leadDate} >= ${start} AND ${leadDate} < ${end} ${site}
        GROUP BY 1`;

      // Investimento é casado com a campanha da UTM pelo nome ou pelo ID externo (utm_campaign={campaignid}).
      const spendIndex = new Map<string, { spend: number; platform: string; matched: boolean }>();
      for (const s of spendByCampaign) {
        const v = { spend: n(s.spend), platform: s.platform, matched: false };
        spendIndex.set(String(s.name).toLowerCase(), v);
        spendIndex.set(String(s.external_campaign_id), v);
      }
      const campaigns = byCampaign.map((c) => {
        const s = spendIndex.get(String(c.campaign).toLowerCase()) || spendIndex.get(String(c.campaign));
        if (s) s.matched = true;
        const spend = s?.spend ?? null;
        return {
          campaign: c.campaign,
          source: c.source,
          platform: s?.platform ?? null,
          leads: n(c.leads),
          sales: n(c.sales),
          revenue: n(c.revenue),
          spend,
          cpl: round(spend != null ? div(spend, n(c.leads)) : null),
          costPerSale: round(spend != null ? div(spend, n(c.sales)) : null),
          roas: round(spend != null ? div(n(c.revenue), spend) : null),
        };
      });
      const unmatchedSpend = spendByCampaign
        .filter((s) => !spendIndex.get(String(s.name).toLowerCase())?.matched)
        .map((s) => ({ campaign: s.name, platform: s.platform, spend: n(s.spend) }));

      const leads = n(totals.leads);
      const sales = n(totals.sales);
      const spend = n(totals.spend);
      const revenue = n(totals.revenue);
      return {
        period: { from: r.from, to: r.to, timezone: r.tz, currency: r.currency, leadDefinition: q.leadDefinition },
        totals: {
          leads,
          messagesReceived: n(totals.messages_received),
          qualified: n(totals.qualified),
          quotes: n(totals.quotes),
          sales,
          conversionRate: round(div(sales * 100, leads)),
          spend,
          cpl: round(div(spend, leads)),
          costPerSale: round(div(spend, sales)),
          revenue,
          roas: round(div(revenue, spend)),
        },
        campaigns,
        unmatchedSpend,
        attributionQuality: attributionQuality.map((a) => ({ status: a.status, total: n(a.total) })),
      };
    });
  }

  async attendance(u: TenantUser, q: { from: string; to: string }) {
    const r = await this.range(u, q);
    const start = Prisma.sql`((${r.from}::date)::timestamp AT TIME ZONE ${r.tz})`;
    const end = Prisma.sql`(((${r.to}::date + 1))::timestamp AT TIME ZONE ${r.tz})`;
    return this.db.tenant(u.tenantId, async (tx) => {
      const [t] = await tx.$queryRaw<any[]>`
        SELECT
          (SELECT count(*) FROM conversations WHERE status <> 'CLOSED') AS open,
          (SELECT count(*) FROM conversations WHERE status <> 'CLOSED' AND last_inbound_at IS NOT NULL AND last_inbound_at >= last_message_at) AS awaiting_reply,
          (SELECT count(*) FROM leads WHERE deleted_at IS NULL AND assigned_user_id IS NULL AND status NOT IN ('WON','LOST')) AS unassigned_leads,
          (SELECT avg(extract(epoch FROM first_response_at - created_at)) FROM conversations WHERE created_at >= ${start} AND created_at < ${end} AND first_response_at IS NOT NULL) AS avg_first_response_s,
          (SELECT avg(extract(epoch FROM closed_at - created_at)) FROM conversations WHERE created_at >= ${start} AND created_at < ${end} AND closed_at IS NOT NULL) AS avg_handling_s`;
      const perAgent = await tx.$queryRaw<any[]>`
        SELECT assigned_user_id AS user_id, count(*) AS leads, count(*) FILTER (WHERE status = 'WON') AS sales
        FROM leads WHERE deleted_at IS NULL AND created_at >= ${start} AND created_at < ${end} GROUP BY 1`;
      const perAccount = await tx.$queryRaw<any[]>`
        SELECT c.whatsapp_account_id AS account_id, w.name, count(*) AS conversations
        FROM conversations c JOIN whatsapp_accounts w ON w.id = c.whatsapp_account_id
        WHERE c.created_at >= ${start} AND c.created_at < ${end} GROUP BY 1, 2`;
      return {
        openConversations: n(t.open),
        awaitingReply: n(t.awaiting_reply),
        unassignedLeads: n(t.unassigned_leads),
        avgFirstResponseSeconds: t.avg_first_response_s == null ? null : Math.round(n(t.avg_first_response_s)),
        avgHandlingSeconds: t.avg_handling_s == null ? null : Math.round(n(t.avg_handling_s)),
        perAgent: perAgent.map((p) => ({ userId: p.user_id, leads: n(p.leads), sales: n(p.sales) })),
        perAccount: perAccount.map((p) => ({ accountId: p.account_id, name: p.name, conversations: n(p.conversations) })),
      };
    });
  }

  async tracking(u: TenantUser, q: { from: string; to: string }) {
    const r = await this.range(u, q);
    const start = Prisma.sql`((${r.from}::date)::timestamp AT TIME ZONE ${r.tz})`;
    const end = Prisma.sql`(((${r.to}::date + 1))::timestamp AT TIME ZONE ${r.tz})`;
    return this.db.tenant(u.tenantId, async (tx) => {
      const byStatus = await tx.$queryRaw<any[]>`
        SELECT processing_status AS status, count(*) AS total FROM tracking_events
        WHERE received_at >= ${start} AND received_at < ${end} GROUP BY 1`;
      const byName = await tx.$queryRaw<any[]>`
        SELECT event_name, count(*) AS total FROM tracking_events
        WHERE received_at >= ${start} AND received_at < ${end} GROUP BY 1 ORDER BY 2 DESC`;
      const sites = await tx.website.findMany({ where: { deletedAt: null }, select: { id: true, name: true, domain: true, lastEventAt: true, status: true } });
      const [integrations, whatsapp, adAccounts] = await Promise.all([
        tx.integrationConfig.findMany({ select: { id: true, name: true, provider: true, status: true, lastSuccessAt: true, statusReason: true } }),
        tx.whatsAppAccount.findMany({ where: { deletedAt: null }, select: { id: true, name: true, provider: true, connectionStatus: true, lastEventAt: true } }),
        tx.adAccount.findMany({ select: { id: true, accountName: true, platform: true, connectionStatus: true, lastSyncAt: true } }),
      ]);
      const total = (s: string) => n(byStatus.find((b) => b.status === s)?.total);
      return {
        received: byStatus.reduce((a, b) => a + n(b.total), 0),
        processed: total('PROCESSED'),
        rejected: total('REJECTED'),
        duplicated: total('DUPLICATE'),
        pending: total('PENDING'),
        byEvent: byName.map((b) => ({ eventName: b.event_name, total: n(b.total) })),
        sites,
        integrations,
        whatsapp,
        adAccounts,
      };
    });
  }

  async conversions(u: TenantUser, q: { from: string; to: string }) {
    const r = await this.range(u, q);
    const start = Prisma.sql`((${r.from}::date)::timestamp AT TIME ZONE ${r.tz})`;
    const end = Prisma.sql`(((${r.to}::date + 1))::timestamp AT TIME ZONE ${r.tz})`;
    return this.db.tenant(u.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<any[]>`
        SELECT c.event_name, d.platform, d.delivery_status, count(*) AS total, coalesce(sum(c.conversion_value), 0) AS value
        FROM conversion_events c LEFT JOIN conversion_deliveries d ON d.conversion_event_id = c.id
        WHERE c.occurred_at >= ${start} AND c.occurred_at < ${end}
        GROUP BY 1, 2, 3 ORDER BY 1, 2`;
      return rows.map((x) => ({ eventName: x.event_name, platform: x.platform, deliveryStatus: x.delivery_status, total: n(x.total), value: n(x.value) }));
    });
  }
}
