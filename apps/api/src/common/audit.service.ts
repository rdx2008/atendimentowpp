import { Injectable, Logger } from '@nestjs/common';
import { redact } from '@lead/integrations';
import { DbService } from './db.service';
import type { AuthUser } from './auth-user';

export interface AuditEntry {
  tenantId?: string | null;
  userId?: string | null;
  action: string;
  entityType?: string;
  entityId?: string;
  ip?: string;
  metadata?: Record<string, unknown>;
}

/** Registro de auditoria append-only (operações críticas — critério 16). */
@Injectable()
export class AuditService {
  private readonly logger = new Logger('Audit');

  constructor(private readonly db: DbService) {}

  async log(entry: AuditEntry) {
    try {
      await this.db.system.auditLog.create({
        data: {
          tenantId: entry.tenantId ?? null,
          userId: entry.userId ?? null,
          action: entry.action,
          entityType: entry.entityType,
          entityId: entry.entityId,
          ip: entry.ip,
          metadataJson: entry.metadata ? (redact(entry.metadata) as object) : undefined,
        },
      });
    } catch (err) {
      // Auditoria não pode derrubar a operação, mas a falha precisa aparecer nos logs/Sentry.
      this.logger.error(`Falha ao registrar auditoria ${entry.action}: ${(err as Error).message}`);
    }
  }

  forUser(user: AuthUser, action: string, entityType?: string, entityId?: string, metadata?: Record<string, unknown>) {
    return this.log({ tenantId: user.tenantId, userId: user.userId, action, entityType, entityId, ip: user.ip, metadata });
  }
}
