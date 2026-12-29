import { Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { paginationSchema } from '@lead/shared';
import { z } from 'zod';
import type { TenantUser } from '../common/auth-user';
import { AuditService } from '../common/audit.service';
import { DbService } from '../common/db.service';
import { CurrentUser, RequirePermission } from '../common/decorators';
import { zod } from '../common/zod.pipe';
import { ConversionsService } from './conversions.service';

const query = paginationSchema.extend({
  eventName: z.string().max(40).optional(),
  deliveryStatus: z.enum(['PENDING', 'SENT', 'ACCEPTED', 'REJECTED', 'FAILED', 'SKIPPED']).optional(),
});

@RequirePermission('reports.read')
@Controller('conversions')
export class ConversionsController {
  constructor(private readonly db: DbService, private readonly conversions: ConversionsService, private readonly audit: AuditService) {}

  /** Histórico comprovável: evento criado → enviado → aceito pela API (seção 7.4). */
  @Get()
  list(@CurrentUser() u: TenantUser, @Query(zod(query)) q: z.infer<typeof query>) {
    const where = {
      ...(q.eventName ? { eventName: q.eventName } : {}),
      ...(q.deliveryStatus ? { deliveries: { some: { deliveryStatus: q.deliveryStatus } } } : {}),
    };
    return this.db.tenant(u.tenantId, async (tx) => {
      const [items, total] = await Promise.all([
        tx.conversionEvent.findMany({
          where,
          include: { deliveries: { orderBy: { createdAt: 'asc' } } },
          orderBy: { occurredAt: 'desc' },
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
        }),
        tx.conversionEvent.count({ where }),
      ]);
      return { items, total, page: q.page, pageSize: q.pageSize };
    });
  }

  @Post(':id/retry')
  @HttpCode(202)
  @RequirePermission('integrations.manage')
  async retry(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    const ev = await this.db.tenant(u.tenantId, (tx) => tx.conversionEvent.findFirst({ where: { id } }));
    if (!ev) throw new NotFoundException();
    await this.conversions.redispatch(u.tenantId, id);
    await this.audit.forUser(u, 'conversion.retry', 'conversion_event', id);
    return { queued: true };
  }
}
