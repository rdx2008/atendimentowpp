import { Prisma, PrismaClient } from '@prisma/client';

export * from '@prisma/client';
export * from './conversions';

export type TxClient = Prisma.TransactionClient;

export function createPrismaClient(url: string, opts: { log?: Prisma.LogLevel[] } = {}): PrismaClient {
  return new PrismaClient({ datasourceUrl: url, log: opts.log ?? ['warn', 'error'] });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Executa `fn` dentro de uma transação com `app.tenant_id` definido via
 * set_config(..., true) — equivalente a SET LOCAL, seguro com pool de conexões.
 * As políticas RLS (migrations/0002_rls) usam esse valor para isolar os dados.
 */
export async function withTenant<T>(
  client: PrismaClient,
  tenantId: string,
  fn: (tx: TxClient) => Promise<T>,
  options: { timeout?: number; maxWait?: number } = {},
): Promise<T> {
  if (!UUID_RE.test(tenantId)) throw new Error('tenantId inválido para contexto RLS');
  return client.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return fn(tx);
    },
    { timeout: options.timeout ?? 15000, maxWait: options.maxWait ?? 5000 },
  );
}

/** Verifica se um erro do Prisma é violação de unicidade (P2002). */
export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

export const DEFAULT_PLAN_LIMITS = {
  maxWebsites: 5,
  maxWhatsappAccounts: 3,
  maxUsers: 10,
  maxEventsPerMonth: 500000,
  maxStorageMb: 5120,
};
export type PlanLimits = typeof DEFAULT_PLAN_LIMITS;
