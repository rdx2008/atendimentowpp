import { Injectable } from '@nestjs/common';
import { recordConversionEvent, type LeadStatus, type TxClient } from '@lead/database';
import { ConversionJob, InternalEventName, QUEUES, queueJobId } from '@lead/shared';
import { QueueService } from '../common/queue.service';

export const STATUS_EVENTS: Partial<Record<LeadStatus, InternalEventName>> = {
  QUALIFIED: 'lead_qualified',
  QUOTE_SENT: 'quote_sent',
  WON: 'sale_completed',
  LOST: 'lead_lost',
};

/**
 * Motor de conversões (seção 7). O event_id é determinístico por lead+evento:
 * reenvios e cliques repetidos preservam a identidade original (deduplicação).
 */
@Injectable()
export class ConversionsService {
  constructor(private readonly queues: QueueService) {}

  record(
    tx: TxClient,
    input: { tenantId: string; leadId: string; eventName: InternalEventName; value?: string | null; currency?: string; occurredAt?: Date; userId?: string | null },
  ) {
    return recordConversionEvent(tx, input);
  }

  /** Enfileirar somente após o commit da transação. */
  dispatch(tenantId: string, conversionEventId: string) {
    return this.queues.add<ConversionJob>(QUEUES.CONVERSIONS, 'dispatch', { tenantId, conversionEventId }, { jobId: queueJobId('conv', conversionEventId) });
  }

  /** Reenvio manual: mesmo event_id, nova tentativa. */
  redispatch(tenantId: string, conversionEventId: string) {
    return this.queues.add<ConversionJob>(QUEUES.CONVERSIONS, 'retry', { tenantId, conversionEventId });
  }
}
