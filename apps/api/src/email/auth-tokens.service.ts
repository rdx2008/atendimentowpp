import { Injectable } from '@nestjs/common';
import type { AuthTokenType, TxClient } from '@lead/database';
import { randomToken, sha256Hex } from '@lead/integrations';
import { membershipCacheKey } from '../common/auth.guard';
import { DbService } from '../common/db.service';
import { RedisService } from '../common/redis.service';
import { EmailService } from './email.service';

export const PASSWORD_RESET_TTL_MINUTES = 60;
export const INVITE_TTL_DAYS = 7;
/** Intervalo mínimo entre dois e-mails de convite para o mesmo usuário na mesma empresa. */
export const INVITE_COOLDOWN_SECONDS = 120;

interface InviteTarget {
  user: { id: string; name: string; email: string };
  tenantId: string;
  tenantName: string;
  /** Nome de quem convidou (aparece no e-mail). */
  invitedBy: string;
  /** Usuário que gerou o convite (auditoria). */
  createdBy: string;
  /** Endereço do painel usado no link (domínio próprio ou APP_URL). */
  baseUrl: string;
}

/**
 * Tokens de uso único enviados por e-mail (redefinição de senha e convite).
 * Só o hash SHA-256 é gravado; a tabela auth_tokens é de sistema (somente db.system).
 */
@Injectable()
export class AuthTokensService {
  constructor(
    private readonly db: DbService,
    private readonly email: EmailService,
    private readonly redis: RedisService,
  ) {}

  /**
   * Cria um token novo, invalidando os anteriores ainda não usados do mesmo tipo. Retorna o valor bruto.
   * Convites só invalidam os convites anteriores da mesma empresa (convites de outras empresas seguem valendo).
   */
  async issue(
    userId: string,
    type: AuthTokenType,
    opts: { ttlMs: number; inviteTenantId?: string | null; createdBy?: string | null },
  ): Promise<string> {
    const raw = randomToken(32);
    const now = new Date();
    const inviteTenantId = opts.inviteTenantId ?? null;
    await this.db.system.$transaction([
      this.db.system.authToken.updateMany({
        where: { userId, type, usedAt: null, expiresAt: { gt: now }, ...(type === 'INVITE' ? { inviteTenantId } : {}) },
        data: { expiresAt: now },
      }),
      this.db.system.authToken.create({
        data: {
          userId,
          type,
          tokenHash: sha256Hex(raw),
          inviteTenantId,
          createdBy: opts.createdBy ?? null,
          // Relógio da aplicação (o mesmo de passwordChangedAt), usado para descartar links anteriores à troca de senha.
          createdAt: now,
          expiresAt: new Date(now.getTime() + opts.ttlMs),
        },
      }),
    ]);
    return raw;
  }

  /** Token válido (não usado, não expirado) do tipo pedido, com o usuário. */
  async findValid(raw: string, type: AuthTokenType) {
    const row = await this.db.system.authToken.findUnique({ where: { tokenHash: sha256Hex(raw) }, include: { user: true } });
    if (!row || row.type !== type || row.usedAt || row.expiresAt <= new Date()) return null;
    return row;
  }

  /** Marca o token como usado (condicional: dois envios simultâneos do mesmo link não passam). */
  async consume(tx: TxClient, tokenId: string): Promise<boolean> {
    const now = new Date();
    const { count } = await tx.authToken.updateMany({ where: { id: tokenId, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
    return count === 1;
  }

  /** Invalida todos os tokens pendentes do usuário (ex.: após definir a senha). */
  invalidateAll(tx: TxClient, userId: string, type?: AuthTokenType) {
    const now = new Date();
    return tx.authToken.updateMany({ where: { userId, usedAt: null, expiresAt: { gt: now }, ...(type ? { type } : {}) }, data: { expiresAt: now } });
  }

  /** Invalida os convites pendentes de um usuário para uma empresa (vínculo desativado). */
  async invalidateInvites(userId: string, tenantId: string, tx: TxClient = this.db.system) {
    const now = new Date();
    await tx.authToken.updateMany({
      where: { userId, type: 'INVITE', inviteTenantId: tenantId, usedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now },
    });
  }

  /**
   * Gera o convite (7 dias) e enfileira o e-mail com o link de aceite.
   * Retorna false (sem enviar) se já houve um convite para o mesmo usuário e empresa há menos de
   * INVITE_COOLDOWN_SECONDS — evita disparo repetido de e-mails.
   */
  async sendInvite(t: InviteTarget): Promise<boolean> {
    const cooldownKey = `invite-cooldown:${t.tenantId}:${t.user.id}`;
    const acquired = await this.redis.client.set(cooldownKey, '1', 'EX', INVITE_COOLDOWN_SECONDS, 'NX');
    if (!acquired) return false;
    try {
      const raw = await this.issue(t.user.id, 'INVITE', {
        ttlMs: INVITE_TTL_DAYS * 86400000,
        inviteTenantId: t.tenantId,
        createdBy: t.createdBy,
      });
      await this.email.enqueue({
        template: 'invite',
        to: t.user.email,
        data: {
          name: t.user.name,
          tenantName: t.tenantName,
          invitedBy: t.invitedBy,
          acceptUrl: `${t.baseUrl}/convite?token=${encodeURIComponent(raw)}`,
          expiresInDays: INVITE_TTL_DAYS,
        },
      });
    } catch (err) {
      // Nada foi enviado: libera o intervalo para uma nova tentativa.
      await this.redis.client.del(cooldownKey).catch(() => undefined);
      throw err;
    }
    return true;
  }

  /**
   * Usuário convidado (ainda INVITED) recebe a senha definida pelo administrador e fica ativo.
   * Condicional ao status: não sobrescreve a senha de quem já concluiu o cadastro. Os links pendentes
   * (convites e redefinições) deixam de valer. Chame flushMembershipCache depois da transação.
   */
  async activateInvited(tx: TxClient, userId: string, passwordHash: string): Promise<boolean> {
    const { count } = await tx.user.updateMany({
      where: { id: userId, status: 'INVITED' },
      data: { passwordHash, status: 'ACTIVE', passwordChangedAt: new Date(), failedLoginCount: 0, lockedUntil: null },
    });
    if (count === 0) return false;
    await this.invalidateAll(tx, userId);
    return true;
  }

  /** Remove o cache de vínculo do usuário em todas as empresas (status do usuário mudou). */
  async flushMembershipCache(userId: string) {
    const rows = await this.db.system.tenantUser.findMany({ where: { userId }, select: { tenantId: true } });
    await this.redis.client.del(membershipCacheKey(null, userId), ...rows.map((r) => membershipCacheKey(r.tenantId, userId)));
  }
}
