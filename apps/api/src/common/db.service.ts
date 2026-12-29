import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { createPrismaClient, PrismaClient, TxClient, withTenant } from '@lead/database';
import { ENV, Env } from '../config/env';

/**
 * Dois clientes de banco:
 *  - `tenant(id, fn)`: papel app_user, sujeito a RLS, contexto via set_config local.
 *  - `system`: papel app_system (BYPASSRLS). Uso restrito a autenticação, webhooks,
 *    resolução de site_key e operações de Super Admin (sempre auditadas).
 */
@Injectable()
export class DbService implements OnModuleDestroy {
  private readonly app: PrismaClient;
  readonly system: PrismaClient;

  constructor(@Inject(ENV) env: Env) {
    this.app = createPrismaClient(env.DATABASE_URL);
    this.system = createPrismaClient(env.DATABASE_SYSTEM_URL);
  }

  tenant<T>(tenantId: string, fn: (tx: TxClient) => Promise<T>, opts?: { timeout?: number }): Promise<T> {
    return withTenant(this.app, tenantId, fn, opts);
  }

  async ping(): Promise<boolean> {
    await this.system.$queryRaw`SELECT 1`;
    return true;
  }

  async onModuleDestroy() {
    await Promise.all([this.app.$disconnect(), this.system.$disconnect()]);
  }
}
