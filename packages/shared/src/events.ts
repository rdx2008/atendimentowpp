/**
 * Contratos de eventos compartilhados entre tracker, API, worker e frontend.
 */

/** Eventos de navegação emitidos pelo tracker. */
export const TRACKING_EVENT_NAMES = ['page_view', 'session_start', 'whatsapp_click', 'form_submit', 'custom'] as const;
export type TrackingEventName = (typeof TRACKING_EVENT_NAMES)[number];

/** Eventos internos padronizados (seção 7.1 da especificação). */
export const INTERNAL_EVENTS = [
  'whatsapp_click',
  'lead_created',
  'whatsapp_message_received',
  'lead_qualified',
  'quote_sent',
  'sale_completed',
  'lead_lost',
] as const;
export type InternalEventName = (typeof INTERNAL_EVENTS)[number];

/**
 * Eventos que só podem ocorrer uma vez por lead. O event_id é determinístico
 * (`leadId:eventName`) para que reenvios preservem o identificador original.
 */
export const SINGLE_OCCURRENCE_EVENTS: InternalEventName[] = [
  'lead_created',
  'lead_qualified',
  'quote_sent',
  'lead_lost',
];

export interface TouchData {
  source?: string;
  medium?: string;
  campaign?: string;
  content?: string;
  term?: string;
  utmId?: string;
  gclid?: string;
  gbraid?: string;
  wbraid?: string;
  fbclid?: string;
  msclkid?: string;
  ttclid?: string;
  referrer?: string;
  landingPage?: string;
  capturedAt?: string;
}

export interface BrowserIds {
  fbp?: string;
  fbc?: string;
  gaClientId?: string;
}

/** Payload de um evento enviado pelo tracker para POST /tracking/events. */
export interface TrackerEventPayload {
  eventId: string;
  eventName: TrackingEventName;
  ts: number;
  visitorId: string;
  sessionId: string;
  url: string;
  title?: string;
  referrer?: string;
  touch?: TouchData;
  firstTouch?: TouchData;
  lastTouch?: TouchData;
  ids?: BrowserIds;
  consent?: 'granted' | 'denied' | 'unknown';
  props?: Record<string, string | number | boolean | null>;
  /** Somente em whatsapp_click: código de jornada inserido na mensagem. */
  journeyCode?: string;
  /** Somente em whatsapp_click: telefone de destino extraído do link. */
  targetPhone?: string;
}

export interface TrackerBatch {
  siteKey: string;
  events: TrackerEventPayload[];
}
