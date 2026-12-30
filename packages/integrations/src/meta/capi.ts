import { hashEmail, hashPhone, sha256Hex } from '../crypto';
import { fetchJson } from '../http';

export interface CapiEventInput {
  pixelId: string;
  accessToken: string;
  graphVersion?: string;
  testEventCode?: string;
  eventName: string;
  eventId: string;
  eventTime: Date;
  value?: string | null;
  currency?: string;
  /** website (padrão) ou business_messaging quando houver ctwa_clid. */
  phone?: string | null;
  email?: string | null;
  externalId?: string;
  fbc?: string | null;
  fbp?: string | null;
  ctwaClid?: string | null;
  pageId?: string | null;
  eventSourceUrl?: string | null;
}

export interface CapiResult {
  eventsReceived: number;
  fbtraceId?: string;
  messages?: unknown[];
}

/**
 * Meta Conversions API. `events_received` confirma recebimento — NÃO significa
 * que a Meta atribuiu a conversão a uma campanha (seção 7.4).
 */
export async function sendCapiEvent(input: CapiEventInput): Promise<CapiResult> {
  const ageDays = (Date.now() - input.eventTime.getTime()) / 86400000;
  if (ageDays > 7) throw new Error('A Meta aceita eventos com até 7 dias; evento fora da janela');

  const isMessaging = !!input.ctwaClid;
  const userData: Record<string, unknown> = {
    ph: input.phone ? [hashPhone(input.phone)] : undefined,
    em: input.email ? [hashEmail(input.email)] : undefined,
    external_id: input.externalId ? [sha256Hex(input.externalId)] : undefined,
    fbc: input.fbc || undefined,
    fbp: input.fbp || undefined,
  };
  if (isMessaging) {
    userData.ctwa_clid = input.ctwaClid;
    if (input.pageId) userData.page_id = input.pageId;
  }

  const event: Record<string, unknown> = {
    event_name: input.eventName,
    event_time: Math.floor(input.eventTime.getTime() / 1000),
    event_id: input.eventId,
    action_source: isMessaging ? 'business_messaging' : 'system_generated',
    user_data: userData,
    custom_data: input.value ? { value: Number(input.value), currency: input.currency || 'BRL' } : undefined,
  };
  if (isMessaging) event.messaging_channel = 'whatsapp';
  if (input.eventSourceUrl && !isMessaging) event.event_source_url = input.eventSourceUrl;

  const body: Record<string, unknown> = { data: [event] };
  if (input.testEventCode) body.test_event_code = input.testEventCode;

  const url = `https://graph.facebook.com/${input.graphVersion || 'v27.0'}/${input.pixelId}/events?access_token=${encodeURIComponent(input.accessToken)}`;
  const { data } = await fetchJson(url, { method: 'POST', body });
  return { eventsReceived: Number(data?.events_received || 0), fbtraceId: data?.fbtrace_id, messages: data?.messages };
}
