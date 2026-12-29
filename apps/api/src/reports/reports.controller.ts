import { Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { Prisma } from '@lead/database';
import { dashboardQuerySchema, DashboardQuery, HealthCheckJob, paginationSchema, QUEUES, queueJobId } from '@lead/shared';
import { z } from 'zod';
import type { TenantUser } from '../common/auth-user';
import { DbService } from '../common/db.service';
import { CurrentUser, RequirePermission } from '../common/decorators';
import { QueueService } from '../common/queue.service';
import { zod } from '../common/zod.pipe';
import { ReportsService } from './reports.service';

const rangeSchema = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });

@RequirePermission('reports.read')
@Controller()
export class ReportsController {
  constructor(private readonly reports: ReportsService, private readonly db: DbService, private readonly queues: QueueService) {}

  @Get('reports/dashboard')
  dashboard(@CurrentUser() u: TenantUser, @Query(zod(dashboardQuerySchema)) q: DashboardQuery) {
    return this.reports.dashboard(u, q);
  }

  @Get('reports/attendance')
  attendance(@CurrentUser() u: TenantUser, @Query(zod(rangeSchema)) q: z.infer<typeof rangeSchema>) {
    return this.reports.attendance(u, q);
  }

  @Get('reports/tracking')
  tracking(@CurrentUser() u: TenantUser, @Query(zod(rangeSchema)) q: z.infer<typeof rangeSchema>) {
    return this.reports.tracking(u, q);
  }

  @Get('reports/conversions')
  conversions(@CurrentUser() u: TenantUser, @Query(zod(rangeSchema)) q: z.infer<typeof rangeSchema>) {
    return this.reports.conversions(u, q);
  }

  @Get('campaigns')
  async campaigns(@CurrentUser() u: TenantUser, @Query(zod(rangeSchema)) q: z.infer<typeof rangeSchema>) {
    return this.db.tenant(u.tenantId, (tx) =>
      tx.$queryRaw<any[]>`
        SELECT c.id, c.name, c.status, c.objective, c.external_campaign_id, aa.platform, aa.account_name,
               coalesce(sum(m.spend), 0)::float AS spend, coalesce(sum(m.impressions), 0)::bigint AS impressions,
               coalesce(sum(m.clicks), 0)::bigint AS clicks, max(c.synced_at) AS synced_at
        FROM campaigns c JOIN ad_accounts aa ON aa.id = c.ad_account_id
        LEFT JOIN campaign_metrics_daily m ON m.campaign_id = c.id AND m.date BETWEEN ${q.from}::date AND ${q.to}::date
        GROUP BY c.id, aa.platform, aa.account_name ORDER BY spend DESC`.then((rows) =>
        rows.map((r) => ({ ...r, impressions: Number(r.impressions), clicks: Number(r.clicks) })),
      ),
    );
  }

  // ------------------------------------------------------- monitoramento de tags
  /** Último resultado de cada verificação por site/integração. */
  @Get('tag-health')
  tagHealth(@CurrentUser() u: TenantUser) {
    return this.db.tenant(u.tenantId, (tx) =>
      tx.$queryRaw<any[]>`
        SELECT DISTINCT ON (coalesce(website_id::text, integration_id::text, integration_type), check_type)
          id, website_id, integration_type, integration_id, check_type, status, message, details_json, checked_at
        FROM tag_health_checks
        ORDER BY coalesce(website_id::text, integration_id::text, integration_type), check_type, checked_at DESC`,
    );
  }

  @Post('tag-health/run')
  @HttpCode(202)
  async runTagHealth(@CurrentUser() u: TenantUser) {
    await this.queues.add<HealthCheckJob>(QUEUES.HEALTH_CHECKS, 'tenant', { tenantId: u.tenantId }, { jobId: queueJobId('hc', u.tenantId, Math.floor(Date.now() / 60000)) });
    return { queued: true };
  }

  // ------------------------------------------------------------------ auditoria
  @Get('audit')
  @RequirePermission('audit.read')
  audit(@CurrentUser() u: TenantUser, @Query(zod(paginationSchema)) q: z.infer<typeof paginationSchema>) {
    const where: Prisma.AuditLogWhereInput = q.search ? { action: { contains: q.search } } : {};
    return this.db.tenant(u.tenantId, async (tx) => {
      const [items, total] = await Promise.all([
        tx.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
        tx.auditLog.count({ where }),
      ]);
      return { items, total, page: q.page, pageSize: q.pageSize };
    });
  }
}
