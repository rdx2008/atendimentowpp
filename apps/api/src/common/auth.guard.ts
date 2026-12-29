import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { hasPermission, type MemberRole, type Permission } from '@lead/shared';
import { ENV, Env } from '../config/env';
import type { AccessTokenPayload, AuthUser } from './auth-user';
import { DbService } from './db.service';
import { IS_PUBLIC, NO_TENANT, PERMISSION, SUPER_ADMIN } from './decorators';
import { RedisService } from './redis.service';

interface MembershipCache {
  role: MemberRole | null;
  active: boolean;
  tenantActive: boolean;
  userActive: boolean;
}

export const membershipCacheKey = (tenantId: string | null, userId: string) => `auth:member:${tenantId ?? '-'}:${userId}`;

/**
 * Guard global:
 * 1. Valida o JWT de acesso.
 * 2. Revalida a cada requisição (cache de 30s) se o usuário, o vínculo e a empresa
 *    continuam ativos — o papel vem do banco, não do token.
 * 3. Aplica @NoTenant, @SuperAdminOnly e @RequirePermission.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly db: DbService,
    private readonly redis: RedisService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    if (!token) throw new UnauthorizedException('Token ausente');

    let payload: AccessTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<AccessTokenPayload>(token, { secret: this.env.JWT_SECRET, algorithms: ['HS256'] });
    } catch {
      throw new UnauthorizedException('Token inválido ou expirado');
    }

    const membership = await this.loadMembership(payload.tid, payload.sub, payload.sa);
    if (!membership.userActive) throw new UnauthorizedException('Usuário desativado');

    const user: AuthUser = {
      userId: payload.sub,
      tenantId: payload.tid,
      role: membership.role,
      isSuperAdmin: payload.sa,
      mfaEnabled: payload.mfa,
      familyId: payload.fam,
      ip: req.ip,
    };
    req.user = user;

    if (this.reflector.getAllAndOverride<boolean>(SUPER_ADMIN, targets)) {
      if (!user.isSuperAdmin) throw new ForbiddenException('Acesso restrito ao Super Admin');
      if (this.env.REQUIRE_ADMIN_MFA && !user.mfaEnabled) {
        throw new ForbiddenException({ message: 'Ative o MFA para usar funções administrativas', code: 'MFA_REQUIRED' });
      }
      return true;
    }

    const noTenant = this.reflector.getAllAndOverride<boolean>(NO_TENANT, targets);
    if (!noTenant) {
      if (!user.tenantId) throw new ForbiddenException({ message: 'Selecione uma empresa', code: 'TENANT_REQUIRED' });
      if (!membership.tenantActive) throw new ForbiddenException({ message: 'Empresa suspensa', code: 'TENANT_SUSPENDED' });
      if (!membership.active || !membership.role) throw new ForbiddenException('Sem acesso a esta empresa');
    }

    const permission = this.reflector.getAllAndOverride<Permission>(PERMISSION, targets);
    if (permission && !hasPermission(user.role, permission)) {
      throw new ForbiddenException('Permissão insuficiente');
    }
    return true;
  }

  private async loadMembership(tenantId: string | null, userId: string, isSuperAdmin: boolean): Promise<MembershipCache> {
    const key = membershipCacheKey(tenantId, userId);
    const cached = await this.redis.getJson<MembershipCache>(key);
    if (cached) return cached;

    const user = await this.db.system.user.findUnique({ where: { id: userId }, select: { status: true } });
    let result: MembershipCache = { role: null, active: false, tenantActive: false, userActive: user?.status === 'ACTIVE' };

    if (tenantId && user) {
      const [member, tenant] = await Promise.all([
        this.db.system.tenantUser.findUnique({ where: { tenantId_userId: { tenantId, userId } } }),
        this.db.system.tenant.findUnique({ where: { id: tenantId }, select: { status: true } }),
      ]);
      result = {
        ...result,
        tenantActive: tenant?.status === 'ACTIVE',
        role: member ? member.role : isSuperAdmin ? 'ADMIN' : null,
        active: member ? member.status === 'ACTIVE' : isSuperAdmin,
      };
    }
    await this.redis.setJson(key, result, 30);
    return result;
  }
}
