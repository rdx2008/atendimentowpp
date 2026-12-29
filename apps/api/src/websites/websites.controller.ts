import { Body, Controller, Delete, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { randomToken } from '@lead/integrations';
import { createWebsiteSchema, trackingConfigSchema, updateWebsiteSchema } from '@lead/shared';
import type { z } from 'zod';
import { ENV, Env } from '../config/env';
import type { TenantUser } from '../common/auth-user';
import { AuditService } from '../common/audit.service';
import { DbService } from '../common/db.service';
import { CurrentUser, RequirePermission } from '../common/decorators';
import { LimitsService } from '../common/limits.service';
import { RedisService } from '../common/redis.service';
import { zod } from '../common/zod.pipe';
import { siteCacheKey } from '../tracking/tracking.service';

@Controller('websites')
export class WebsitesController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly limits: LimitsService,
    private readonly redis: RedisService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private snippet(siteKey: string) {
    const src = `${this.env.API_PUBLIC_URL.replace(/\/$/, '')}/tracker.min.js`;
    return `<script src="${src}" data-site-id="${siteKey}" async></script>`;
  }

  @Get()
  async list(@CurrentUser() u: TenantUser) {
    const rows = await this.db.tenant(u.tenantId, (tx) =>
      tx.website.findMany({ where: { deletedAt: null }, include: { config: true }, orderBy: { createdAt: 'desc' } }),
    );
    return rows.map((w) => ({ ...w, snippet: this.snippet(w.siteKey) }));
  }

  @Get(':id')
  async get(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    const w = await this.db.tenant(u.tenantId, (tx) => tx.website.findFirst({ where: { id, deletedAt: null }, include: { config: true } }));
    if (!w) throw new NotFoundException();
    return { ...w, snippet: this.snippet(w.siteKey) };
  }

  @Post()
  @RequirePermission('websites.manage')
  async create(@CurrentUser() u: TenantUser, @Body(zod(createWebsiteSchema)) body: z.infer<typeof createWebsiteSchema>) {
    await this.limits.assert(u.tenantId, 'websites');
    const w = await this.db.tenant(u.tenantId, async (tx) => {
      const site = await tx.website.create({
        data: {
          tenantId: u.tenantId,
          name: body.name,
          domain: body.domain,
          allowedDomains: body.allowedDomains.map((d) => d.trim().toLowerCase()).filter(Boolean),
          timezone: body.timezone,
          siteKey: `st_${randomToken(12)}`,
        },
      });
      await tx.trackingConfig.create({ data: { tenantId: u.tenantId, websiteId: site.id } });
      return tx.website.findUniqueOrThrow({ where: { id: site.id }, include: { config: true } });
    });
    await this.audit.forUser(u, 'website.created', 'website', w.id, { domain: w.domain });
    return { ...w, snippet: this.snippet(w.siteKey) };
  }

  @Patch(':id')
  @RequirePermission('websites.manage')
  async update(
    @CurrentUser() u: TenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(updateWebsiteSchema)) body: z.infer<typeof updateWebsiteSchema>,
  ) {
    const w = await this.db.tenant(u.tenantId, async (tx) => {
      const found = await tx.website.findFirst({ where: { id, deletedAt: null } });
      if (!found) throw new NotFoundException();
      return tx.website.update({ where: { id }, data: body });
    });
    await this.redis.client.del(siteCacheKey(w.siteKey));
    await this.audit.forUser(u, 'website.updated', 'website', id, body);
    return w;
  }

  @Patch(':id/config')
  @RequirePermission('websites.manage')
  async updateConfig(
    @CurrentUser() u: TenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(trackingConfigSchema)) body: z.infer<typeof trackingConfigSchema>,
  ) {
    const cfg = await this.db.tenant(u.tenantId, async (tx) => {
      const w = await tx.website.findFirst({ where: { id, deletedAt: null } });
      if (!w) throw new NotFoundException();
      const c = await tx.trackingConfig.upsert({
        where: { websiteId: id },
        update: body,
        create: { tenantId: u.tenantId, websiteId: id, ...body },
      });
      return { c, siteKey: w.siteKey };
    });
    await this.redis.client.del(siteCacheKey(cfg.siteKey));
    await this.audit.forUser(u, 'website.config_updated', 'website', id, body);
    return cfg.c;
  }

  /** Gera nova chave pública (o snippet precisa ser reinstalado). */
  @Post(':id/rotate-key')
  @RequirePermission('websites.manage')
  async rotate(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    const { before, after } = await this.db.tenant(u.tenantId, async (tx) => {
      const w = await tx.website.findFirst({ where: { id, deletedAt: null } });
      if (!w) throw new NotFoundException();
      const updated = await tx.website.update({ where: { id }, data: { siteKey: `st_${randomToken(12)}` } });
      return { before: w.siteKey, after: updated };
    });
    await this.redis.client.del(siteCacheKey(before));
    await this.audit.forUser(u, 'website.key_rotated', 'website', id);
    return { ...after, snippet: this.snippet(after.siteKey) };
  }

  @Delete(':id')
  @RequirePermission('websites.manage')
  async remove(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    const w = await this.db.tenant(u.tenantId, async (tx) => {
      const found = await tx.website.findFirst({ where: { id, deletedAt: null } });
      if (!found) throw new NotFoundException();
      return tx.website.update({ where: { id }, data: { deletedAt: new Date(), status: 'PAUSED' } });
    });
    await this.redis.client.del(siteCacheKey(w.siteKey));
    await this.audit.forUser(u, 'website.deleted', 'website', id);
    return { ok: true };
  }
}
