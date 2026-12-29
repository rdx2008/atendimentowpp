import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { hash } from '@node-rs/argon2';
import { createMemberSchema, hasPermission, teamSchema, updateMemberSchema } from '@lead/shared';
import type { z } from 'zod';
import type { TenantUser } from '../common/auth-user';
import { membershipCacheKey } from '../common/auth.guard';
import { AuditService } from '../common/audit.service';
import { DbService } from '../common/db.service';
import { CurrentUser, RequirePermission } from '../common/decorators';
import { LimitsService } from '../common/limits.service';
import { RedisService } from '../common/redis.service';
import { zod } from '../common/zod.pipe';

@Controller()
export class UsersController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly limits: LimitsService,
    private readonly redis: RedisService,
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
    }));
  }

  @Post('members')
  @RequirePermission('users.manage')
  async addMember(@CurrentUser() u: TenantUser, @Body(zod(createMemberSchema)) body: z.infer<typeof createMemberSchema>) {
    if (body.role === 'OWNER' && u.role !== 'OWNER' && !u.isSuperAdmin) throw new ForbiddenException('Apenas o proprietário pode criar outro proprietário');
    await this.limits.assert(u.tenantId, 'users');

    let user = await this.db.system.user.findUnique({ where: { email: body.email } });
    if (!user) {
      if (!body.password) throw new BadRequestException('Senha inicial obrigatória para novo usuário');
      user = await this.db.system.user.create({ data: { name: body.name, email: body.email, passwordHash: await hash(body.password) } });
    }
    const member = await this.db.system.tenantUser.upsert({
      where: { tenantId_userId: { tenantId: u.tenantId, userId: user.id } },
      update: { role: body.role, status: 'ACTIVE' },
      create: { tenantId: u.tenantId, userId: user.id, role: body.role },
    });
    await this.redis.client.del(membershipCacheKey(u.tenantId, user.id));
    await this.audit.forUser(u, 'member.added', 'user', user.id, { role: body.role, email: body.email });
    return member;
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
    const updated = await this.db.system.tenantUser.update({ where: { id: member.id }, data: body });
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
