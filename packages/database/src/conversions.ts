import { Prisma } from '@prisma/client';
import type { ConversionEvent } from '@prisma/client';

type Tx = Prisma.TransactionClient;

export interface RecordConversionInput {
  tenantId: string;
  leadId: string;
  eventName: string;
  value?: string | null;
  currency?: string;
  occurredAt?: Date;
  userId?: string | null;
}

/**
 * Cria um evento de conversão com identidade determinística (`leadId:eventName`).
 * Chamado pela API (mudança de status) e pelo worker (lead criado / mensagem recebida).
 * Idempotente: se o evento já existe, devolve o original — reenvios preservam o event_id.
 */
export async function recordConversionEvent(tx: Tx, input: RecordConversionInput): Promise<{ event: ConversionEvent; created: boolean }> {
  const eventId = `${input.leadId}:${input.eventName}`;
  const where = { tenantId_eventId: { tenantId: input.tenantId, eventId } };
  const existing = await tx.conversionEvent.findUnique({ where });
  if (existing) return { event: existing, created: false };

  const attribution = await tx.leadAttribution.findFirst({
    where: { tenantId: input.tenantId, leadId: input.leadId, attributionType: { in: ['CTWA', 'LAST_NON_DIRECT', 'FIRST_TOUCH'] } },
    orderBy: { attributionType: 'desc' },
  });

  // ON CONFLICT DO NOTHING evita abortar a transação em corridas (um erro de unicidade
  // dentro de uma transação interativa invalida as instruções seguintes no PostgreSQL).
  const inserted = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO conversion_events (id, tenant_id, lead_id, event_name, event_id, conversion_value, currency, occurred_at, attribution_id, status, created_by, created_at)
    VALUES (gen_random_uuid(), ${input.tenantId}::uuid, ${input.leadId}::uuid, ${input.eventName}, ${eventId},
            ${input.value ?? null}::numeric, ${input.currency || 'BRL'}, ${input.occurredAt || new Date()},
            ${attribution?.id ?? null}::uuid, 'CREATED', ${input.userId ?? null}::uuid, now())
    ON CONFLICT (tenant_id, event_id) DO NOTHING
    RETURNING id`;
  const event = await tx.conversionEvent.findUniqueOrThrow({ where });
  return { event, created: inserted.length > 0 };
}
