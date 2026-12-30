import { normalizePhone } from '@lead/shared';
import { hmacSha256Hex, safeEqual } from '../crypto';
import { fetchJson, IntegrationError } from '../http';
import type {
  ConnectResult,
  DownloadedMedia,
  MediaInput,
  NormalizedEvent,
  NormalizedMessageType,
  ProviderAccount,
  SendResult,
  TemplateInput,
  WebhookRequest,
  WhatsAppProvider,
} from './types';

export interface CloudApiOptions {
  appSecret: string;
  graphVersion?: string;
  graphBaseUrl?: string;
}

const TYPE_MAP: Record<string, NormalizedMessageType> = {
  text: 'TEXT',
  image: 'IMAGE',
  audio: 'AUDIO',
  voice: 'AUDIO',
  video: 'VIDEO',
  document: 'DOCUMENT',
  sticker: 'STICKER',
  location: 'LOCATION',
  contacts: 'CONTACT',
  reaction: 'REACTION',
  button: 'TEXT',
  interactive: 'TEXT',
};

/** WhatsApp Business Cloud API (provedor oficial — seção 6.2). */
export class CloudApiProvider implements WhatsAppProvider {
  readonly type = 'CLOUD_API' as const;
  readonly enforcesServiceWindow = true;
  private readonly base: string;

  constructor(private readonly opts: CloudApiOptions) {
    this.base = `${opts.graphBaseUrl || 'https://graph.facebook.com'}/${opts.graphVersion || 'v27.0'}`;
  }

  private auth(account: ProviderAccount) {
    const token = account.credentials.accessToken;
    if (!token) throw new IntegrationError('Access token da Cloud API ausente', null, null, false);
    return { Authorization: `Bearer ${token}` };
  }

  async connect(account: ProviderAccount): Promise<ConnectResult> {
    const { data } = await fetchJson(`${this.base}/${account.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`, {
      headers: this.auth(account),
    });
    // Inscreve o app nos webhooks da WABA (idempotente).
    if (account.businessAccountId) {
      await fetchJson(`${this.base}/${account.businessAccountId}/subscribed_apps`, { method: 'POST', headers: this.auth(account) });
    }
    return { status: 'CONNECTED', phoneNumber: normalizePhone(data?.display_phone_number || '') };
  }

  async getConnectionState(account: ProviderAccount) {
    try {
      const r = await this.connect(account);
      return { status: r.status, phoneNumber: r.phoneNumber };
    } catch (err: any) {
      return { status: (err?.status === 401 ? 'DISCONNECTED' : 'ERROR') as 'DISCONNECTED' | 'ERROR' };
    }
  }

  async disconnect(): Promise<void> {
    /* Cloud API não possui sessão a encerrar; o token é revogado no Business Manager. */
  }

  async remove(): Promise<void> {
    /* nada a remover no provedor */
  }

  private async send(account: ProviderAccount, body: Record<string, unknown>): Promise<SendResult> {
    const { data } = await fetchJson(`${this.base}/${account.phoneNumberId}/messages`, {
      method: 'POST',
      headers: this.auth(account),
      body: { messaging_product: 'whatsapp', recipient_type: 'individual', ...body },
    });
    const id = data?.messages?.[0]?.id;
    if (!id) throw new IntegrationError('Resposta da Cloud API sem ID de mensagem', 200, data, false);
    return { providerMessageId: id, raw: data };
  }

  sendText(account: ProviderAccount, phone: string, message: string) {
    return this.send(account, { to: phone, type: 'text', text: { body: message, preview_url: false } });
  }

  async sendMedia(account: ProviderAccount, phone: string, media: MediaInput) {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', media.mimeType);
    form.append('file', new Blob([new Uint8Array(media.buffer)], { type: media.mimeType }), media.fileName || 'arquivo');
    const res = await fetch(`${this.base}/${account.phoneNumberId}/media`, { method: 'POST', headers: this.auth(account), body: form });
    const up: any = await res.json().catch(() => null);
    if (!res.ok || !up?.id) throw new IntegrationError(up?.error?.message || 'Falha no upload de mídia', res.status, up, res.status >= 500);

    const payload: Record<string, unknown> = { id: up.id };
    if (media.caption && media.type !== 'audio') payload.caption = media.caption;
    if (media.type === 'document') payload.filename = media.fileName || 'documento';
    return this.send(account, { to: phone, type: media.type, [media.type]: payload });
  }

  sendTemplate(account: ProviderAccount, phone: string, tpl: TemplateInput) {
    return this.send(account, {
      to: phone,
      type: 'template',
      template: {
        name: tpl.name,
        language: { code: tpl.language },
        components: tpl.params.length ? [{ type: 'body', parameters: tpl.params.map((text) => ({ type: 'text', text })) }] : [],
      },
    });
  }

  /** Valida X-Hub-Signature-256 sobre o corpo bruto. */
  async validateWebhook(request: WebhookRequest): Promise<boolean> {
    const header = request.headers['x-hub-signature-256'];
    const signature = Array.isArray(header) ? header[0] : header;
    if (!signature || !this.opts.appSecret) return false;
    const expected = `sha256=${hmacSha256Hex(this.opts.appSecret, request.rawBody)}`;
    return safeEqual(signature, expected);
  }

  /** Lista os phone_number_id presentes no payload (para rotear ao tenant). */
  static extractPhoneNumberIds(payload: any): string[] {
    const ids = new Set<string>();
    for (const entry of payload?.entry || []) {
      for (const change of entry?.changes || []) {
        const id = change?.value?.metadata?.phone_number_id;
        if (id) ids.add(String(id));
      }
    }
    return [...ids];
  }

  async normalizeWebhook(payload: any, account: ProviderAccount): Promise<NormalizedEvent[]> {
    const out: NormalizedEvent[] = [];
    for (const entry of payload?.entry || []) {
      for (const change of entry?.changes || []) {
        const value = change?.value;
        if (!value || String(value?.metadata?.phone_number_id) !== String(account.phoneNumberId)) continue;
        const names = new Map<string, string>();
        for (const c of value.contacts || []) if (c?.wa_id) names.set(c.wa_id, c?.profile?.name);

        for (const m of value.messages || []) {
          const type = TYPE_MAP[m.type] || 'UNKNOWN';
          const mediaObj = m[m.type];
          const text =
            m.text?.body ??
            mediaObj?.caption ??
            m.button?.text ??
            m.interactive?.button_reply?.title ??
            m.interactive?.list_reply?.title ??
            (m.type === 'location' ? `📍 ${m.location?.latitude},${m.location?.longitude}` : null) ??
            (m.type === 'reaction' ? m.reaction?.emoji : null);
          out.push({
            kind: 'message',
            message: {
              providerMessageId: m.id,
              direction: 'INBOUND',
              fromMe: false,
              contactWaId: m.from,
              contactPhone: normalizePhone(m.from),
              contactName: names.get(m.from) || null,
              type,
              text: text ?? null,
              media: mediaObj?.id ? { providerRef: mediaObj.id, mimeType: mediaObj.mime_type, fileName: mediaObj.filename } : undefined,
              timestamp: new Date(Number(m.timestamp) * 1000),
              referral: m.referral
                ? {
                    ctwaClid: m.referral.ctwa_clid,
                    sourceId: m.referral.source_id,
                    sourceUrl: m.referral.source_url,
                    sourceType: m.referral.source_type,
                    headline: m.referral.headline,
                  }
                : undefined,
            },
          });
        }

        for (const s of value.statuses || []) {
          const map: Record<string, 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'> = {
            sent: 'SENT',
            delivered: 'DELIVERED',
            read: 'READ',
            failed: 'FAILED',
          };
          if (!map[s.status]) continue;
          out.push({
            kind: 'status',
            status: {
              providerMessageId: s.id,
              status: map[s.status],
              timestamp: new Date(Number(s.timestamp) * 1000),
              error: s.errors?.[0] ? `${s.errors[0].code}: ${s.errors[0].title || s.errors[0].message}` : undefined,
            },
          });
        }
      }
    }
    return out;
  }

  async downloadMedia(account: ProviderAccount, mediaId: string): Promise<DownloadedMedia> {
    const { data } = await fetchJson(`${this.base}/${mediaId}`, { headers: this.auth(account) });
    const res = await fetch(data.url, { headers: this.auth(account) });
    if (!res.ok) throw new IntegrationError('Falha ao baixar mídia da Cloud API', res.status, null, res.status >= 500);
    return { buffer: Buffer.from(await res.arrayBuffer()), mimeType: data.mime_type || res.headers.get('content-type') || 'application/octet-stream' };
  }
}
