import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpException,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { hash } from '@node-rs/argon2';
import type { Request } from 'express';
import { randomToken } from '@lead/integrations';
import { createMemberSchema, hasPermission, teamSchema, updateMemberSchema } from '@lead/shared';
import type { z } from 'zod';
import type { TenantUser } from '../common/auth-user';
import { membershipCacheKey } from '../common/auth.guard';
import { AuditService } from '../common/audit.service';
import { requestHost } from '../common/custom-domain.service';
import { DbService } from '../common/db.service';
import { CurrentUser, RateLimit, RequirePermission } from '../common/decorators';
import { LimitsService } from '../common/limits.service';
import { RedisService } from '../common/redis.service';
import { zod } from '../common/zod.pipe';
import { AuthTokensService } from '../email/auth-tokens.service';
import { EmailService } from '../email/email.service';

@Controller()
export class UsersController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly limits: LimitsService,
    private readonly redis: RedisService,
    private readonly email: EmailService,
    private readonly tokens: AuthTokensService,
  ) {}

  /** Membros da empresa (users é tabela de sistema: consulta sempre filtrada por tenant). */
  @Get('members')
  async members(@CurrentUser() u: TenantUser) {
    const rows = await this.db.system.tenantUser.findMany({
      where: { tenantId: u.tenantId },
      include: { user: { select: { id: true, name: true, email: true, status: true, lastLoginAt: true, mfaEnabled: true } } },
      orderBy: { createdAt: 'asc' },
    });
    // Nome e papel para todos (atribuição/transferência); dados de contato só para quem gerencia usuários.
    const full = hasPermission(u.role, 'users.manage') || u.isSuperAdmin;
    return rows.map(({ user, ...m }) => ({
      id: m.userId,
      userId: m.userId,
      name: user.name,
      email: full ? user.email : null,
      lastLoginAt: full ? user.lastLoginAt : null,
      mfaEnabled: full ? user.mfaEnabled : null,
      role: m.role,
      /** Vínculo com a empresa (ACTIVE/DISABLED) */
      status: m.status,
      userStatus: user.status,
      /** Usuário convidado que ainda não definiu a senha pelo link do e-mail. */
      invitePending: user.status === 'INVITED',
    }));
  }

  @Post('members')
  @RequirePermission('users.manage')
  @RateLimit({ limit: 30, windowSeconds: 600, key: 'user' })
  async addMember(
    @CurrentUser() u: TenantUser,
    @Body(zod(createMemberSchema)) body: z.infer<typeof createMemberSchema>,
    @Req() req: Request,
  ) {
    if (body.role === 'OWNER' && u.role !== 'OWNER' && !u.isSuperAdmin) throw new ForbiddenException('Apenas o proprietário pode criar outro proprietário');
    await this.limits.assert(u.tenantId, 'users');

    let user = await this.db.system.user.findUnique({ where: { email: body.email } });
    const existed = !!user;
    if (!user) {
      if (body.password) {
        user = await this.db.system.user.create({ data: { name: body.name, email: body.email, passwordHash: await hash(body.password) } });
      } else {
        if (!this.email.enabled) throw new BadRequestException('Informe a senha inicial (o envio de e-mail não está configurado)');
        // Convidado: senha aleatória inutilizável até aceitar o convite pelo link do e-mail.
        user = await this.db.system.user.create({
          data: { name: body.name, email: body.email, status: 'INVITED', passwordHash: await hash(randomToken(32)) },
        });
      }
    } else if (user.status === 'INVITED' && body.password) {
      // Convidado que ainda não definiu a senha: o administrador pode definir a senha inicial e ativar a conta.
      // Só quando o convite é apenas desta empresa — senão o administrador conheceria a senha de uma conta
      // com acesso a outra empresa.
      const otherTenants = await this.db.system.tenantUser.count({ where: { userId: user.id, tenantId: { not: u.tenantId } } });
      if (user.isSuperAdmin || (otherTenants > 0 && !u.isSuperAdmin)) {
        throw new BadRequestException('Não é possível definir a senha deste usuário: ele deve concluir o cadastro pelo link do convite');
      }
      const passwordHash = await hash(body.password);
      const userId = user.id;
      const activated = await this.db.system.$transaction((tx) => this.tokens.activateInvited(tx, userId, passwordHash));
      await this.tokens.flushMembershipCache(user.id);
      if (activated) user = { ...user, status: 'ACTIVE', passwordHash };
      else user = await this.db.system.user.findUniqueOrThrow({ where: { id: user.id } });
    }
    const previous = await this.db.system.tenantUser.findUnique({ where: { tenantId_userId: { tenantId: u.tenantId, userId: user.id } } });
    const member = await this.db.system.tenantUser.upsert({
      where: { tenantId_userId: { tenantId: u.tenantId, userId: user.id } },
      update: { role: body.role, status: 'ACTIVE' },
      create: { tenantId: u.tenantId, userId: user.id, role: body.role },
    });
    await this.redis.client.del(membershipCacheKey(u.tenantId, user.id));

    // Só quando o vínculo é novo ou estava desativado: usuário pendente (novo sem senha ou convite anterior
    // não aceito) recebe convite; conta ativa recebe aviso. Reenvio para membro já ativo: resend-invite.
    const joined = previous?.status !== 'ACTIVE';
    let invited = false;
    if (joined && user.status === 'INVITED' && this.email.enabled) {
      invited = await this.tokens.sendInvite({ ...(await this.inviteContext(u, req)), user });
    } else if (joined && existed && this.email.enabled && user.status === 'ACTIVE') {
      const ctx = await this.inviteContext(u, req);
      await this.email.enqueue({
        template: 'member_added',
        to: user.email,
        data: { name: user.name, tenantName: ctx.tenantName, invitedBy: ctx.invitedBy, loginUrl: `${ctx.baseUrl}/login` },
      });
    }
    await this.audit.forUser(u, 'member.added', 'user', user.id, { role: body.role, email: body.email, invited });
    return { ...member, invited };
  }

  /** Gera um novo link de convite para um membro que ainda não concluiu o cadastro. */
  @Post('members/:userId/resend-invite')
  @RequirePermission('users.manage')
  @RateLimit({ limit: 10, windowSeconds: 600, key: 'user' })
  async resendInvite(@CurrentUser() u: TenantUser, @Param('userId', ParseUUIDPipe) userId: string, @Req() req: Request) {
    if (!this.email.enabled) throw new BadRequestException('O envio de e-mail não está configurado');
    const member = await this.db.system.tenantUser.findUnique({
      where: { tenantId_userId: { tenantId: u.tenantId, userId } },
      include: { user: { select: { id: true, name: true, email: true, status: true } } },
    });
    if (!member) throw new NotFoundException();
    if (member.status !== 'ACTIVE') throw new BadRequestException('Reative o membro antes de reenviar o convite');
    if (member.user.status !== 'INVITED') throw new BadRequestException('Este usuário não tem convite pendente');
    if (!(await this.tokens.sendInvite({ ...(await this.inviteContext(u, req)), user: member.user }))) {
      throw new HttpException(
        { message: 'Um convite foi enviado há pouco para este usuário. Aguarde alguns minutos para reenviar.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    await this.audit.forUser(u, 'member.invite_resent', 'user', userId);
    return { ok: true, invited: true, to: member.user.email };
  }

  /**
   * Empresa, remetente e endereço do painel usados nos e-mails de convite/aviso. O domínio próprio acessado
   * só entra no link se pertencer à empresa do convite; caso contrário, APP_URL.
   */
  private async inviteContext(u: TenantUser, req: Request) {
    const [tenant, inviter, baseUrl] = await Promise.all([
      this.db.system.tenant.findUniqueOrThrow({ where: { id: u.tenantId }, select: { name: true } }),
      this.db.system.user.findUniqueOrThrow({ where: { id: u.userId }, select: { name: true } }),
      this.email.panelBaseUrl(requestHost(req), u.tenantId),
    ]);
    return { tenantId: u.tenantId, tenantName: tenant.name, invitedBy: inviter.name, createdBy: u.userId, baseUrl };
  }

  @Patch('members/:userId')
  @RequirePermission('users.manage')
  async updateMember(
    @CurrentUser() u: TenantUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body(zod(updateMemberSchema)) body: z.infer<typeof updateMemberSchema>,
  ) {
    const member = await this.db.system.tenantUser.findUnique({ where: { tenantId_userId: { tenantId: u.tenantId, userId } } });
    if (!member) throw new NotFoundException();
    if ((body.role === 'OWNER' || member.role === 'OWNER') && u.role !== 'OWNER' && !u.isSuperAdmin) {
      throw new ForbiddenException('Apenas o proprietário altera proprietários');
    }
    if (member.role === 'OWNER' && (body.role && body.role !== 'OWNER' || body.status === 'DISABLED')) {
      const owners = await this.db.system.tenantUser.count({ where: { tenantId: u.tenantId, role: 'OWNER', status: 'ACTIVE' } });
      if (owners <= 1) throw new BadRequestException('A empresa precisa de ao menos um proprietário ativo');
    }
    const updated = await this.db.system.$transaction(async (tx) => {
      // Convites pendentes para esta empresa caem antes (e na mesma transação) da desativação do vínculo.
      if (body.status === 'DISABLED') await this.tokens.invalidateInvites(userId, u.tenantId, tx);
      return tx.tenantUser.update({ where: { id: member.id }, data: body });
    });
    await this.redis.client.del(membershipCacheKey(u.tenantId, userId));
    if (body.status === 'DISABLED') {
      // Remove sessões que estavam nesta empresa.
      await this.db.system.refreshToken.updateMany({ where: { userId, tenantId: u.tenantId, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    await this.audit.forUser(u, 'member.updated', 'user', userId, body);
    return updated;
  }

  @Delete('members/:userId')
  @RequirePermission('users.manage')
  removeMember(@CurrentUser() u: TenantUser, @Param('userId', ParseUUIDPipe) userId: string) {
    if (userId === u.userId) throw new BadRequestException('Você não pode remover a si mesmo');
    return this.updateMember(u, userId, { status: 'DISABLED' });
  }

  // ---------------------------------------------------------------- equipes
  @Get('teams')
  teams(@CurrentUser() u: TenantUser) {
    return this.db.tenant(u.tenantId, (tx) => tx.team.findMany({ include: { members: true }, orderBy: { name: 'asc' } }));
  }

  @Post('teams')
  @RequirePermission('teams.manage')
  async createTeam(@CurrentUser() u: TenantUser, @Body(zod(teamSchema)) body: z.infer<typeof teamSchema>) {
    await this.assertMembers(u.tenantId, body.memberIds);
    const team = await this.db.tenant(u.tenantId, (tx) =>
      tx.team.create({
        data: {
          tenantId: u.tenantId,
          name: body.name,
          description: body.description,
          members: { create: body.memberIds.map((userId) => ({ tenantId: u.tenantId, userId })) },
        },
        include: { members: true },
      }),
    );
    await this.audit.forUser(u, 'team.created', 'team', team.id);
    return team;
  }

  @Patch('teams/:id')
  @RequirePermission('teams.manage')
  async updateTeam(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string, @Body(zod(teamSchema)) body: z.infer<typeof teamSchema>) {
    await this.assertMembers(u.tenantId, body.memberIds);
    return this.db.tenant(u.tenantId, async (tx) => {
      const team = await tx.team.findFirst({ where: { id, tenantId: u.tenantId } });
      if (!team) throw new NotFoundException();
      await tx.teamMember.deleteMany({ where: { tenantId: u.tenantId, teamId: id } });
      return tx.team.update({
        where: { id },
        data: {
          name: body.name,
          description: body.description,
          members: { create: body.memberIds.map((userId) => ({ tenantId: u.tenantId, userId })) },
        },
        include: { members: true },
      });
    });
  }

  @Delete('teams/:id')
  @RequirePermission('teams.manage')
  async deleteTeam(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.db.tenant(u.tenantId, (tx) => tx.team.deleteMany({ where: { id, tenantId: u.tenantId } }));
    await this.audit.forUser(u, 'team.deleted', 'team', id);
    return { ok: true };
  }

  /** Impede vincular usuários de outra empresa (regra de integridade 8). */
  private async assertMembers(tenantId: string, userIds: string[]) {
    if (!userIds.length) return;
    const n = await this.db.system.tenantUser.count({ where: { tenantId, userId: { in: userIds } } });
    if (n !== new Set(userIds).size) throw new BadRequestException('Há usuários que não pertencem a esta empresa');
  }

  // ---------------------------------------------------------------- plano
  @Get('billing/usage')
  async usage(@CurrentUser() u: TenantUser) {
    const [limits, usage] = await Promise.all([this.limits.limitsFor(u.tenantId), this.limits.usage(u.tenantId)]);
    return { limits, usage, billingEnabled: false };
  }
}
