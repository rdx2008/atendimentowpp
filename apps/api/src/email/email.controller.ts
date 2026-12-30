import { BadRequestException, Controller, ForbiddenException, Get, HttpCode, Post } from '@nestjs/common';
import { hasPermission } from '@lead/shared';
import type { AuthUser } from '../common/auth-user';
import { AuditService } from '../common/audit.service';
import { DbService } from '../common/db.service';
import { CurrentUser, NoTenant, RateLimit } from '../common/decorators';
import { EmailService } from './email.service';

@Controller('email')
export class EmailController {
  constructor(private readonly email: EmailService, private readonly db: DbService, private readonly audit: AuditService) {}

  /** Situação do envio de e-mail (o remetente só aparece para o Super Admin). */
  @NoTenant()
  @Get('status')
  status(@CurrentUser() u: AuthUser) {
    return { enabled: this.email.enabled, from: u.isSuperAdmin ? this.email.from : null };
  }

  /** Envia um e-mail de teste para o próprio usuário. */
  @NoTenant()
  @Post('test')
  @HttpCode(200)
  @RateLimit({ limit: 5, windowSeconds: 600, key: 'user' })
  async test(@CurrentUser() u: AuthUser) {
    if (!u.isSuperAdmin) {
      // Com @NoTenant o guard não confere o vínculo: exige vínculo ATIVO com permissão de gerenciar a empresa.
      const member = u.tenantId
        ? await this.db.system.tenantUser.findUnique({ where: { tenantId_userId: { tenantId: u.tenantId, userId: u.userId } } })
        : null;
      if (!member || member.status !== 'ACTIVE' || !hasPermission(member.role, 'tenant.manage')) {
        throw new ForbiddenException('Permissão insuficiente');
      }
    }
    if (!this.email.enabled) throw new BadRequestException('Envio de e-mail não configurado (defina SMTP_HOST)');
    const user = await this.db.system.user.findUniqueOrThrow({ where: { id: u.userId }, select: { name: true, email: true } });
    await this.email.enqueue({ template: 'test', to: user.email, data: { name: user.name } });
    await this.audit.forUser(u, 'email.test_sent', 'user', u.userId);
    return { queued: true, to: user.email };
  }
}
