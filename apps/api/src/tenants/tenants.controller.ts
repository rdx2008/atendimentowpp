import { BadRequestException, Body, Controller, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { hash } from '@node-rs/argon2';
import { randomToken } from '@lead/integrations';
import { createTenantSchema, updateTenantSchema } from '@lead/shared';
import type { z } from 'zod';
import { ENV, Env } from '../config/env';
import type { AuthUser } from '../common/auth-user';
import { AuditService } from '../common/audit.service';
import { DbService } from '../common/db.service';
import { CurrentUser, SuperAdminOnly } from '../common/decorators';
import { RedisService } from '../common/redis.service';
import { zod } from '../common/zod.pipe';
import { AuthTokensService } from '../email/auth-tokens.service';
import { EmailService } from '../email/email.service';

/** Cadastro administrativo de empresas (Super Admin). Usa o cliente de sistema, sempre auditado. */
@SuperAdminOnly()
@Controller()
export class TenantsController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly redis: RedisService,
    private readonly email: EmailService,
    private readonly tokens: AuthTokensService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get('plans')
  plans() {
    return this.db.system.plan.findMany({ where: { active: true }, orderBy: { createdAt: 'asc' } });
  }

  @Get('tenants')
  async list() {
    const rows = await this.db.system.tenant.findMany({
      orderBy: { createdAt: 'desc' },
      include: { plan: { select: { code: true, name: true } }, _count: { select: { members: true } } },
    });
    return rows.map(({ _count, customDomainToken: _t, logoKey: _k, ...t }) => ({ ...t, membersCount: _count.members }));
  }

  @Get('tenants/:id')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    const t = await this.db.system.tenant.findUnique({
      where: { id },
      include: {
        plan: true,
        members: { include: { user: { select: { id: true, name: true, email: true, status: true, lastLoginAt: true } } } },
      },
    });
    if (!t) throw new NotFoundException();
    const { customDomainToken: _t, logoKey: _k, ...rest } = t;
    return rest;
  }

  @Post('tenants')
  async create(@CurrentUser() admin: AuthUser, @Body(zod(createTenantSchema)) body: z.infer<typeof createTenantSchema>) {
    const plan = body.planCode ? await this.db.system.plan.findUnique({ where: { code: body.planCode } }) : null;
    if (body.planCode && !plan) throw new BadRequestException('Plano inexistente');

    const ownerPassword = body.owner.password;
    // Sem senha: proprietário convidado, com senha aleatória inutilizável até aceitar o convite.
    const passwordHash = await hash(ownerPassword ?? randomToken(32));
    const tenant = await this.db.system.$transaction(async (tx) => {
      const t = await tx.tenant.create({
        data: {
          name: body.name,
          legalName: body.legalName,
          documentNumber: body.documentNumber,
          timezone: body.timezone,
          currency: body.currency,
          planId: plan?.id,
        },
      });
      const existing = await tx.user.findUnique({ where: { email: body.owner.email } });
      // Desfaz a criação da empresa: sem senha, o proprietário novo só entra por convite.
      if (!existing && !ownerPassword && !this.email.enabled) {
        throw new BadRequestException('Informe a senha do proprietário (o envio de e-mail não está configurado)');
      }
      let owner =
        existing ??
        (await tx.user.create({
          data: { name: body.owner.name, email: body.owner.email, passwordHash, ...(ownerPassword ? {} : { status: 'INVITED' as const }) },
        }));
      // Proprietário já cadastrado, mas com convite pendente: a senha informada ativa a conta (sem novo convite).
      const ownerActivated = !!existing && existing.status === 'INVITED' && !!ownerPassword && (await this.tokens.activateInvited(tx, existing.id, passwordHash));
      if (ownerActivated) owner = { ...owner, status: 'ACTIVE', passwordHash };
      await tx.tenantUser.create({ data: { tenantId: t.id, userId: owner.id, role: 'OWNER' } });
      return { t, owner, ownerExisted: !!existing, ownerActivated };
    });
    const { t: created, owner, ownerExisted, ownerActivated } = tenant;
    if (ownerActivated) await this.tokens.flushMembershipCache(owner.id);

    // Proprietário pendente recebe convite; conta já existente e ativa recebe aviso de acesso.
    const ownerInvited = owner.status === 'INVITED' && this.email.enabled;
    if (ownerInvited || (ownerExisted && owner.status === 'ACTIVE' && this.email.enabled)) {
      const inviter = await this.db.system.user.findUniqueOrThrow({ where: { id: admin.userId }, select: { name: true } });
      if (ownerInvited) {
        await this.tokens.sendInvite({
          user: owner,
          tenantId: created.id,
          tenantName: created.name,
          invitedBy: inviter.name,
          createdBy: admin.userId,
          baseUrl: this.env.APP_URL,
        });
      } else {
        await this.email.enqueue({
          template: 'member_added',
          to: owner.email,
          data: { name: owner.name, tenantName: created.name, invitedBy: inviter.name, loginUrl: `${this.env.APP_URL}/login` },
        });
      }
    }

    await this.audit.log({
      tenantId: created.id,
      userId: admin.userId,
      action: 'tenant.created',
      entityType: 'tenant',
      entityId: created.id,
      ip: admin.ip,
      metadata: { name: body.name, ownerEmail: body.owner.email, ownerInvited },
    });
    return { ...created, ownerId: owner.id, ownerExisted, ownerInvited };
  }

  @Patch('tenants/:id')
  async update(
    @CurrentUser() admin: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(updateTenantSchema)) body: z.infer<typeof updateTenantSchema>,
  ) {
    const { planCode, ...rest } = body;
    let planId: string | null | undefined;
    if (planCode !== undefined) {
      planId = planCode ? (await this.db.system.plan.findUnique({ where: { code: planCode } }))?.id ?? null : null;
      if (planCode && !planId) throw new BadRequestException('Plano inexistente');
    }
    const t = await this.db.system.tenant.update({
      where: { id },
      data: {
        ...rest,
        ...(planId !== undefined ? { planId } : {}),
        ...(rest.status === 'SUSPENDED' ? { suspendedAt: new Date() } : rest.status === 'ACTIVE' ? { suspendedAt: null } : {}),
      },
    });
    await this.flushMembershipCache(id);
    await this.audit.log({ tenantId: id, userId: admin.userId, action: 'tenant.updated', entityType: 'tenant', entityId: id, ip: admin.ip, metadata: body });
    return t;
  }

  private async flushMembershipCache(tenantId: string) {
    const stream = this.redis.client.scanStream({ match: `auth:member:${tenantId}:*`, count: 200 });
    for await (const keys of stream as AsyncIterable<string[]>) if (keys.length) await this.redis.client.del(...keys);
  }
}
