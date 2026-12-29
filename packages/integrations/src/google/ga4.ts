import { fetchJson } from '../http';

export interface Ga4EventInput {
  measurementId: string;
  apiSecret: string;
  clientId: string;
  eventName: string;
  eventId: string;
  occurredAt: Date;
  value?: string | null;
  currency?: string;
  userId?: string;
  debug?: boolean;
}

/**
 * GA4 Measurement Protocol. O endpoint de produção sempre responde 2xx sem
 * validar o payload: o status máximo possível é SENT (não ACCEPTED).
 * Use `debug: true` para validar via /debug/mp/collect.
 */
export async function sendGa4Event(input: Ga4EventInput) {
  const host = input.debug ? 'https://www.google-analytics.com/debug/mp/collect' : 'https://www.google-analytics.com/mp/collect';
  const ageHours = (Date.now() - input.occurredAt.getTime()) / 3600000;
  const body: Record<string, unknown> = {
    client_id: input.clientId,
    user_id: input.userId,
    events: [
      {
        name: input.eventName,
        params: {
          transaction_id: input.eventId,
          value: input.value ? Number(input.value) : undefined,
          currency: input.value ? input.currency || 'BRL' : undefined,
          engagement_time_msec: 1,
        },
      },
    ],
  };
  // GA4 aceita timestamp retroativo de até 72h.
  if (ageHours < 72) body.timestamp_micros = input.occurredAt.getTime() * 1000;
  const qs = new URLSearchParams({ measurement_id: input.measurementId, api_secret: input.apiSecret });
  const { status, data } = await fetchJson(`${host}?${qs}`, { method: 'POST', body });
  return { status, validationMessages: data?.validationMessages };
}
