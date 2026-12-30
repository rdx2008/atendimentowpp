import { Body, Controller, Get, Patch } from '@nestjs/common';
import { tenantNotificationsSchema } from '@lead/shared';
import type { z } from 'zod';
import type { TenantUser } from '../common/auth-user';
import { AuditService } from '../common/audit.service';
import { DbService } from '../common/db.service';
import { CurrentUser, RequirePermission } from '../common/decorators';
import { zod } from '../common/zod.pipe';
import { EmailService } from './email.service';

/** Preferências de notificação da empresa ativa (alertas de monitoramento por e-mail). */
@Controller('tenant')
export class TenantNotificationsController {
  constructor(private readonly db: DbService, private readonly email: EmailService, private readonly audit: AuditService) {}

  @Get('notifications')
  async get(@CurrentUser() u: TenantUser) {
    const t = await this.db.system.tenant.findUniqueOrThrow({ where: { id: u.tenantId }, select: { notifyEmailAlerts: true } });
    return { emailAlerts: t.notifyEmailAlerts, emailEnabled: this.email.enabled };
  }

  @Patch('notifications')
  @RequirePermission('tenant.manage')
  async update(@CurrentUser() u: TenantUser, @Body(zod(tenantNotificationsSchema)) body: z.infer<typeof tenantNotificationsSchema>) {
    const t = await this.db.system.tenant.update({
      where: { id: u.tenantId },
      data: { notifyEmailAlerts: body.emailAlerts },
      select: { notifyEmailAlerts: true },
    });
    await this.audit.forUser(u, 'tenant.notifications_updated', 'tenant', u.tenantId, body);
    return { emailAlerts: t.notifyEmailAlerts, emailEnabled: this.email.enabled };
  }
}
