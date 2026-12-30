import { Injectable } from '@nestjs/common';
import type { AuthTokenType, TxClient } from '@lead/database';
import { randomToken, sha256Hex } from '@lead/integrations';
import { DbService } from '../common/db.service';
import { EmailService } from './email.service';

export const PASSWORD_RESET_TTL_MINUTES = 60;
export const INVITE_TTL_DAYS = 7;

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
  constructor(private readonly db: DbService, private readonly email: EmailService) {}

  /** Cria um token novo, invalidando os anteriores ainda não usados do mesmo tipo. Retorna o valor bruto. */
  async issue(
    userId: string,
    type: AuthTokenType,
    opts: { ttlMs: number; inviteTenantId?: string | null; createdBy?: string | null },
  ): Promise<string> {
    const raw = randomToken(32);
    const now = new Date();
    await this.db.system.$transaction([
      this.db.system.authToken.updateMany({
        where: { userId, type, usedAt: null, expiresAt: { gt: now } },
        data: { expiresAt: now },
      }),
      this.db.system.authToken.create({
        data: {
          userId,
          type,
          tokenHash: sha256Hex(raw),
          inviteTenantId: opts.inviteTenantId ?? null,
          createdBy: opts.createdBy ?? null,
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
  async invalidateInvites(userId: string, tenantId: string) {
    const now = new Date();
    await this.db.system.authToken.updateMany({
      where: { userId, type: 'INVITE', inviteTenantId: tenantId, usedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now },
    });
  }

  /** Gera o convite (7 dias) e enfileira o e-mail com o link de aceite. */
  async sendInvite(t: InviteTarget) {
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
  }
}
