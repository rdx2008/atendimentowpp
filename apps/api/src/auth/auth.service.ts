import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { hash, verify } from '@node-rs/argon2';
import { authenticator } from 'otplib';
import * as QRCode from 'qrcode';
import { randomUUID } from 'node:crypto';
import { randomToken, sha256Hex } from '@lead/integrations';
import type { LoginInput } from '@lead/shared';
import { ENV, Env } from '../config/env';
import type { AccessTokenPayload, AuthUser } from '../common/auth-user';
import { AuditService } from '../common/audit.service';
import { membershipCacheKey } from '../common/auth.guard';
import { CustomDomainService } from '../common/custom-domain.service';
import { DbService } from '../common/db.service';
import { RedisService } from '../common/redis.service';
import { SecretsService } from '../common/secrets.service';
import { AuthTokensService, PASSWORD_RESET_TTL_MINUTES } from '../email/auth-tokens.service';
import { EmailService } from '../email/email.service';

authenticator.options = { window: 1 };

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
const INVALID = 'E-mail ou senha inválidos';
const INVALID_RESET = 'Link inválido ou expirado';
const INVALID_INVITE = 'Convite inválido ou expirado';

export interface SessionResult {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
}

interface ClientInfo {
  ip?: string;
  userAgent?: string;
  /** Host acessado (domínio próprio de empresa ou o painel principal). */
  host?: string | null;
}

const TENANT_SELECT = { id: true, name: true, logoUrl: true, brandPrimaryColor: true, timezone: true, currency: true } as const;

@Injectable()
export class AuthService {
  private readonly logger = new Logger('Auth');

  constructor(
    private readonly db: DbService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
    private readonly secrets: SecretsService,
    private readonly redis: RedisService,
    private readonly domains: CustomDomainService,
    private readonly email: EmailService,
    private readonly tokens: AuthTokensService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  // ---------------------------------------------------------------- login
  async login(input: LoginInput, client: ClientInfo) {
    const user = await this.db.system.user.findUnique({ where: { email: input.email } });
    if (!user || user.status !== 'ACTIVE') {
      // Mesmo custo de CPU e a mesma resposta para usuários inexistentes, desativados ou convidados
      // ainda pendentes (evita enumeração por tempo ou por mensagem).
      await hash('dummy-password-timing');
      throw new UnauthorizedException(INVALID);
    }
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      throw new UnauthorizedException('Conta temporariamente bloqueada por tentativas inválidas. Tente mais tarde.');
    }

    const ok = await verify(user.passwordHash, input.password);
    if (!ok) {
      const failed = user.failedLoginCount + 1;
      await this.db.system.user.update({
        where: { id: user.id },
        data: {
          failedLoginCount: failed >= MAX_FAILED ? 0 : failed,
          lockedUntil: failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60000) : null,
        },
      });
      await this.audit.log({ userId: user.id, action: 'auth.login_failed', ip: client.ip });
      throw new UnauthorizedException(INVALID);
    }

    if (user.mfaEnabled) {
      if (!input.mfaCode) throw new UnauthorizedException({ message: 'Informe o código do autenticador', code: 'MFA_CODE_REQUIRED' });
      const secret = this.secrets.decrypt(user.mfaSecretEnc!);
      if (!authenticator.verify({ token: input.mfaCode, secret })) {
        await this.audit.log({ userId: user.id, action: 'auth.mfa_failed', ip: client.ip });
        throw new UnauthorizedException({ message: 'Código MFA inválido', code: 'MFA_CODE_INVALID' });
      }
    }

    await this.db.system.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() },
    });

    const memberships = await this.activeMemberships(user.id);
    let tenantId: string | null = memberships[0]?.tenantId ?? null;
    // Domínio próprio: só os usuários daquela empresa entram por ele.
    const domainTenant = await this.domains.tenantForHost(client.host);
    if (domainTenant) {
      if (memberships.some((m) => m.tenantId === domainTenant.id)) tenantId = domainTenant.id;
      else if (user.isSuperAdmin) tenantId = null;
      else throw new ForbiddenException(`Este endereço é exclusivo da empresa ${domainTenant.name}. Use o endereço principal da plataforma.`);
    }
    if (!tenantId && !user.isSuperAdmin) throw new ForbiddenException('Usuário sem empresa ativa');

    const session = await this.createSession(user.id, tenantId, randomUUID(), client);
    await this.audit.log({ tenantId, userId: user.id, action: 'auth.login', ip: client.ip });
    return { session, mfaSetupRequired: user.isSuperAdmin && this.env.REQUIRE_ADMIN_MFA && !user.mfaEnabled };
  }

  private async activeMemberships(userId: string) {
    const rows = await this.db.system.tenantUser.findMany({
      where: { userId, status: 'ACTIVE', tenant: { status: 'ACTIVE' } },
      include: { tenant: { select: TENANT_SELECT } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => ({ tenantId: r.tenantId, role: r.role, tenant: r.tenant }));
  }

  // -------------------------------------------------------------- sessões
  private async createSession(userId: string, tenantId: string | null, familyId: string, client: ClientInfo): Promise<SessionResult> {
    const refreshToken = randomToken(48);
    const refreshExpiresAt = new Date(Date.now() + this.env.REFRESH_TTL_DAYS * 86400000);
    await this.db.system.refreshToken.create({
      data: {
        userId,
        familyId,
        tenantId,
        tokenHash: sha256Hex(refreshToken),
        expiresAt: refreshExpiresAt,
        ip: client.ip,
        userAgent: client.userAgent?.slice(0, 300),
      },
    });
    const accessToken = await this.signAccess(userId, tenantId, familyId);
    return { accessToken, expiresIn: this.env.JWT_ACCESS_TTL, refreshToken, refreshExpiresAt };
  }

  private async signAccess(userId: string, tenantId: string | null, familyId: string) {
    const user = await this.db.system.user.findUniqueOrThrow({ where: { id: userId }, select: { isSuperAdmin: true, mfaEnabled: true } });
    const payload: AccessTokenPayload = { sub: userId, tid: tenantId, sa: user.isSuperAdmin, mfa: user.mfaEnabled, fam: familyId };
    return this.jwt.signAsync(payload, { secret: this.env.JWT_SECRET, expiresIn: this.env.JWT_ACCESS_TTL, algorithm: 'HS256' });
  }

  /** Rotação de refresh token com detecção de reuso (revoga a família inteira). */
  async refresh(rawToken: string | undefined, client: ClientInfo): Promise<SessionResult> {
    if (!rawToken) throw new UnauthorizedException('Sessão expirada');
    const current = await this.db.system.refreshToken.findUnique({ where: { tokenHash: sha256Hex(rawToken) }, include: { user: true } });
    if (!current) throw new UnauthorizedException('Sessão expirada');

    if (current.revokedAt) {
      await this.revokeFamily(current.familyId);
      await this.audit.log({ userId: current.userId, action: 'auth.refresh_reuse_detected', ip: client.ip, metadata: { familyId: current.familyId } });
      throw new UnauthorizedException('Sessão revogada por segurança. Faça login novamente.');
    }
    if (current.expiresAt < new Date() || current.user.status !== 'ACTIVE') throw new UnauthorizedException('Sessão expirada');

    const next = await this.createSession(current.userId, current.tenantId, current.familyId, client);
    const nextRow = await this.db.system.refreshToken.findUniqueOrThrow({ where: { tokenHash: sha256Hex(next.refreshToken) } });
    // Revogação condicional: duas abas renovando ao mesmo tempo não derrubam a sessão inteira.
    const { count } = await this.db.system.refreshToken.updateMany({
      where: { id: current.id, revokedAt: null },
      data: { revokedAt: new Date(), replacedById: nextRow.id },
    });
    if (count === 0) {
      await this.db.system.refreshToken.update({ where: { id: nextRow.id }, data: { revokedAt: new Date() } });
      throw new UnauthorizedException({ message: 'Sessão já renovada em outra aba', code: 'REFRESH_RACE' });
    }
    return next;
  }

  async logout(rawToken: string | undefined) {
    if (!rawToken) return;
    const row = await this.db.system.refreshToken.findUnique({ where: { tokenHash: sha256Hex(rawToken) } });
    if (row) {
      await this.revokeFamily(row.familyId);
      await this.audit.log({ userId: row.userId, tenantId: row.tenantId, action: 'auth.logout' });
    }
  }

  private revokeFamily(familyId: string) {
    return this.db.system.refreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  async revokeAllForUser(userId: string) {
    await this.db.system.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  // ----------------------------------------------------------- tenant/me
  async me(user: AuthUser, host?: string | null) {
    const u = await this.db.system.user.findUniqueOrThrow({
      where: { id: user.userId },
      select: { id: true, name: true, email: true, isSuperAdmin: true, mfaEnabled: true, lastLoginAt: true },
    });
    const memberships = await this.activeMemberships(user.userId);
    let activeTenant = memberships.find((m) => m.tenantId === user.tenantId)?.tenant ?? null;
    if (!activeTenant && user.tenantId && user.isSuperAdmin) {
      activeTenant = await this.db.system.tenant.findUnique({
        where: { id: user.tenantId },
        select: TENANT_SELECT,
      });
    }
    const domainTenant = await this.domains.tenantForHost(host);
    return {
      /** Empresa dona do domínio acessado (o painel não oferece troca de empresa nele). */
      domainTenant: domainTenant ? { id: domainTenant.id, name: domainTenant.name } : null,
      user: u,
      role: user.role,
      activeTenant,
      memberships,
      mfaSetupRequired: u.isSuperAdmin && this.env.REQUIRE_ADMIN_MFA && !u.mfaEnabled,
    };
  }

  async switchTenant(user: AuthUser, tenantId: string, host?: string | null) {
    const domainTenant = await this.domains.tenantForHost(host);
    if (domainTenant && domainTenant.id !== tenantId) {
      throw new ForbiddenException(`Neste endereço só é possível acessar a empresa ${domainTenant.name}`);
    }
    const member = await this.db.system.tenantUser.findUnique({ where: { tenantId_userId: { tenantId, userId: user.userId } } });
    const tenant = await this.db.system.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new BadRequestException('Empresa não encontrada');
    if (!member || member.status !== 'ACTIVE') {
      if (!user.isSuperAdmin) throw new ForbiddenException('Sem acesso a esta empresa');
      if (this.env.REQUIRE_ADMIN_MFA && !user.mfaEnabled) throw new ForbiddenException({ message: 'Ative o MFA', code: 'MFA_REQUIRED' });
      await this.audit.log({ tenantId, userId: user.userId, action: 'superadmin.tenant_access', ip: user.ip });
    }
    await this.db.system.refreshToken.updateMany({ where: { familyId: user.familyId, revokedAt: null }, data: { tenantId } });
    await this.redis.client.del(membershipCacheKey(tenantId, user.userId));
    return { accessToken: await this.signAccess(user.userId, tenantId, user.familyId), expiresIn: this.env.JWT_ACCESS_TTL };
  }

  // ------------------------------------------------------------------ MFA
  async mfaSetup(user: AuthUser) {
    const u = await this.db.system.user.findUniqueOrThrow({ where: { id: user.userId } });
    if (u.mfaEnabled) throw new BadRequestException('MFA já está ativo');
    const secret = authenticator.generateSecret();
    await this.db.system.user.update({ where: { id: u.id }, data: { mfaSecretEnc: this.secrets.encrypt(secret) } });
    const otpauthUrl = authenticator.keyuri(u.email, this.env.PLATFORM_NAME, secret);
    return { otpauthUrl, qrCodeDataUrl: await QRCode.toDataURL(otpauthUrl), secret };
  }

  async mfaEnable(user: AuthUser, code: string) {
    const u = await this.db.system.user.findUniqueOrThrow({ where: { id: user.userId } });
    if (!u.mfaSecretEnc) throw new BadRequestException('Inicie a configuração do MFA primeiro');
    if (!authenticator.verify({ token: code, secret: this.secrets.decrypt(u.mfaSecretEnc) })) {
      throw new BadRequestException('Código inválido');
    }
    await this.db.system.user.update({ where: { id: u.id }, data: { mfaEnabled: true } });
    await this.audit.log({ tenantId: user.tenantId, userId: u.id, action: 'auth.mfa_enabled', ip: user.ip });
    return { accessToken: await this.signAccess(u.id, user.tenantId, user.familyId), expiresIn: this.env.JWT_ACCESS_TTL };
  }

  async mfaDisable(user: AuthUser, code: string) {
    const u = await this.db.system.user.findUniqueOrThrow({ where: { id: user.userId } });
    if (u.isSuperAdmin && this.env.REQUIRE_ADMIN_MFA) throw new ForbiddenException('MFA é obrigatório para Super Admin');
    if (!u.mfaEnabled || !u.mfaSecretEnc) throw new BadRequestException('MFA não está ativo');
    if (!authenticator.verify({ token: code, secret: this.secrets.decrypt(u.mfaSecretEnc) })) throw new BadRequestException('Código inválido');
    await this.db.system.user.update({ where: { id: u.id }, data: { mfaEnabled: false, mfaSecretEnc: null } });
    await this.audit.log({ tenantId: user.tenantId, userId: u.id, action: 'auth.mfa_disabled', ip: user.ip });
    return { ok: true };
  }

  async changePassword(user: AuthUser, currentPassword: string, newPassword: string, client: ClientInfo) {
    const u = await this.db.system.user.findUniqueOrThrow({ where: { id: user.userId } });
    if (!(await verify(u.passwordHash, currentPassword))) throw new BadRequestException('Senha atual incorreta');
    const passwordHash = await hash(newPassword);
    await this.db.system.$transaction(async (tx) => {
      await tx.user.update({ where: { id: u.id }, data: { passwordHash, passwordChangedAt: new Date() } });
      // Links de redefinição pedidos antes da troca deixam de valer.
      await this.tokens.invalidateAll(tx, u.id, 'PASSWORD_RESET');
    });
    await this.revokeAllForUser(u.id);
    await this.audit.log({ tenantId: user.tenantId, userId: u.id, action: 'auth.password_changed', ip: user.ip });
    return this.createSession(u.id, user.tenantId, randomUUID(), client);
  }

  // ------------------------------------------------- redefinição de senha
  /**
   * Pedido de redefinição. Nunca revela se o e-mail existe: o controller responde `{ ok: true }`
   * sem aguardar este método (o tempo de resposta também não varia).
   */
  async requestPasswordReset(email: string, client: ClientInfo) {
    if (!this.email.enabled) return;
    const user = await this.db.system.user.findUnique({
      where: { email },
      select: { id: true, name: true, email: true, status: true, isSuperAdmin: true },
    });
    if (!user || user.status === 'DISABLED') return;
    const raw = await this.tokens.issue(user.id, 'PASSWORD_RESET', { ttlMs: PASSWORD_RESET_TTL_MINUTES * 60000 });
    // O host vem da requisição: o domínio próprio só é usado no link se o usuário for membro ativo da empresa
    // dona dele (nunca para Super Admin). Caso contrário, APP_URL — o link não pode cair no domínio de outra empresa.
    const domainTenant = user.isSuperAdmin ? null : await this.domains.tenantForHost(client.host);
    const member = domainTenant
      ? await this.db.system.tenantUser.findUnique({
          where: { tenantId_userId: { tenantId: domainTenant.id, userId: user.id } },
          select: { status: true },
        })
      : null;
    const base = await this.email.panelBaseUrl(client.host, member?.status === 'ACTIVE' ? domainTenant!.id : null);
    await this.email.enqueue({
      template: 'password_reset',
      to: user.email,
      data: { name: user.name, resetUrl: `${base}/redefinir-senha?token=${encodeURIComponent(raw)}`, expiresInMinutes: PASSWORD_RESET_TTL_MINUTES },
    });
    await this.audit.log({ userId: user.id, action: 'auth.password_reset_requested', ip: client.ip });
  }

  /** Dispara o pedido em segundo plano (resposta constante, sem enumeração de contas). */
  requestPasswordResetInBackground(email: string, client: ClientInfo) {
    void this.requestPasswordReset(email, client).catch((err) =>
      this.logger.error(`Falha ao processar pedido de redefinição de senha: ${(err as Error).message}`),
    );
  }

  async resetPassword(rawToken: string, password: string, client: ClientInfo) {
    const token = await this.tokens.findValid(rawToken, 'PASSWORD_RESET');
    if (!token || token.user.status === 'DISABLED') throw new BadRequestException(INVALID_RESET);
    // Link pedido antes da última troca de senha não vale mais.
    if (token.user.passwordChangedAt && token.createdAt < token.user.passwordChangedAt) throw new BadRequestException(INVALID_RESET);
    const passwordHash = await hash(password);
    await this.db.system.$transaction(async (tx) => {
      if (!(await this.tokens.consume(tx, token.id))) throw new BadRequestException(INVALID_RESET);
      await tx.user.update({
        where: { id: token.userId },
        data: {
          passwordHash,
          passwordChangedAt: new Date(),
          failedLoginCount: 0,
          lockedUntil: null,
          ...(token.user.status === 'INVITED' ? { status: 'ACTIVE' as const } : {}),
        },
      });
      // A senha foi definida: links pendentes (outras redefinições/convites) deixam de valer.
      await this.tokens.invalidateAll(tx, token.userId);
      await tx.refreshToken.updateMany({ where: { userId: token.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    });
    await this.flushUserCache(token.userId);
    await this.audit.log({ userId: token.userId, action: 'auth.password_reset', ip: client.ip });
    return { ok: true };
  }

  // -------------------------------------------------------------- convite
  /** Convite válido: usuário ainda pendente e vínculo com a empresa não desativado. */
  private async validInvite(rawToken: string) {
    const token = await this.tokens.findValid(rawToken, 'INVITE');
    if (!token || token.user.status !== 'INVITED' || !token.inviteTenantId) return null;
    const [tenant, member] = await Promise.all([
      this.db.system.tenant.findUnique({ where: { id: token.inviteTenantId }, select: { id: true, name: true } }),
      this.db.system.tenantUser.findUnique({ where: { tenantId_userId: { tenantId: token.inviteTenantId, userId: token.userId } } }),
    ]);
    if (!tenant || !member || member.status === 'DISABLED') return null;
    return { token, tenant };
  }

  async getInvite(rawToken: string) {
    const invite = await this.validInvite(rawToken);
    if (!invite) throw new NotFoundException(INVALID_INVITE);
    return { email: invite.token.user.email, name: invite.token.user.name, tenantName: invite.tenant.name, expiresAt: invite.token.expiresAt };
  }

  async acceptInvite(input: { token: string; password: string; name?: string }, client: ClientInfo) {
    const invite = await this.validInvite(input.token);
    if (!invite) throw new BadRequestException(INVALID_INVITE);
    const { token, tenant } = invite;
    const passwordHash = await hash(input.password);
    await this.db.system.$transaction(async (tx) => {
      if (!(await this.tokens.consume(tx, token.id))) throw new BadRequestException(INVALID_INVITE);
      await tx.user.update({
        where: { id: token.userId },
        data: {
          passwordHash,
          ...(input.name ? { name: input.name } : {}),
          status: 'ACTIVE',
          passwordChangedAt: new Date(),
          failedLoginCount: 0,
          lockedUntil: null,
        },
      });
      await this.tokens.invalidateAll(tx, token.userId);
      // Condicional: um vínculo desativado ao mesmo tempo pelo administrador não é reativado pelo aceite.
      const { count } = await tx.tenantUser.updateMany({
        where: { tenantId: tenant.id, userId: token.userId, status: { not: 'DISABLED' } },
        data: { status: 'ACTIVE' },
      });
      if (count === 0) throw new BadRequestException(INVALID_INVITE);
    });
    await this.flushUserCache(token.userId);
    await this.audit.log({ tenantId: tenant.id, userId: token.userId, action: 'auth.invite_accepted', entityType: 'user', entityId: token.userId, ip: client.ip });
    return { ok: true, email: token.user.email };
  }

  /** Remove o cache de vínculo do usuário em todas as empresas (status do usuário mudou). */
  private async flushUserCache(userId: string) {
    const rows = await this.db.system.tenantUser.findMany({ where: { userId }, select: { tenantId: true } });
    await this.redis.client.del(membershipCacheKey(null, userId), ...rows.map((r) => membershipCacheKey(r.tenantId, userId)));
  }
}
