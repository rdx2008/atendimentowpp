import type { ConnectionStatus } from '@lead/shared';
import { normalizePhone, parseJid } from '@lead/shared';
import { safeEqual } from '../crypto';
import { fetchJson, IntegrationError } from '../http';
import type {
  AdReferral,
  ConnectOptions,
  ConnectResult,
  DownloadedMedia,
  MediaInput,
  NormalizedEvent,
  NormalizedMessage,
  NormalizedMessageType,
  ProviderAccount,
  SendResult,
  TemplateInput,
  WebhookRequest,
  WhatsAppProvider,
} from './types';

export interface EvolutionOptions {
  /** URL interna da Evolution API (ex.: http://evolution:8080). */
  baseUrl: string;
  /** AUTHENTICATION_API_KEY global da Evolution. */
  globalApiKey: string;
  /** Base pública/interna onde a Evolution entrega webhooks para a API (ex.: http://api:3001). */
  webhookBaseUrl: string;
  /** Intervalo entre consultas enquanto o código de pareamento não chega (ms; padrão 1500). */
  pairingPollMs?: number;
}

export const EVOLUTION_WEBHOOK_EVENTS = [
  'QRCODE_UPDATED',
  'CONNECTION_UPDATE',
  'MESSAGES_UPSERT',
  'MESSAGES_UPDATE',
  'SEND_MESSAGE',
] as const;

/** Consultas ao /instance/connect enquanto o código de pareamento da nova sessão não chega. */
const PAIRING_POLLS = 6;

/**
 * A instância já tem uma sessão pareada que só está reconectando (estado "connecting" sem QR).
 * Pedir um código exigiria o logout, que desvincula o aparelho do celular e apaga a sessão.
 */
export class EvolutionAlreadyPairedError extends IntegrationError {
  constructor() {
    super(
      'Este WhatsApp já está vinculado e está apenas reconectando. Aguarde a reconexão ou desconecte o número antes de gerar um código de pareamento.',
      null,
      null,
      false,
    );
    this.name = 'EvolutionAlreadyPairedError';
  }
}

/**
 * Número para o código de pareamento: só dígitos com DDI, mantidos como digitados.
 * Ao contrário de `normalizePhone`, não insere o nono dígito: o Baileys registra o aparelho
 * exatamente nesse número, e contas brasileiras antigas ainda têm ID sem o 9 (55 DD 8XXX-XXXX).
 * Sem DDI (10/11 dígitos, sem "+" ou "00"), assume Brasil (55). Inválido => null.
 */
export function pairingPhoneDigits(raw: string): string | null {
  const international = /^\s*(\+|00)/.test(raw || '');
  let digits = (raw || '').replace(/\D/g, '');
  if (international) {
    digits = digits.replace(/^00/, '');
  } else {
    if (digits.startsWith('0') && (digits.length === 11 || digits.length === 12)) digits = digits.slice(1);
    if (digits.length === 10 || digits.length === 11) digits = '55' + digits;
  }
  const valid = digits.startsWith('55') ? digits.length === 12 || digits.length === 13 : digits.length >= 10 && digits.length <= 15;
  return valid ? digits : null;
}

/**
 * Sessão com credenciais (já pareada)? `ownerJid` é gravado ao abrir a conexão e não é
 * limpo no logout; mas um QR só é emitido para sessão sem credenciais, e a Evolution grava
 * `connectionStatus: 'connecting'` justamente ao emitir o QR. Logo: dono salvo e nenhum QR
 * depois da última conexão => sessão pareada (reconectando).
 */
function hasPairedSession(inst: any): boolean {
  const owner = inst?.ownerJid || inst?.instance?.owner;
  const status = String(inst?.connectionStatus ?? inst?.instance?.status ?? '').toLowerCase();
  return !!owner && status !== 'connecting';
}

function mapState(state?: string): ConnectionStatus {
  switch ((state || '').toLowerCase()) {
    case 'open':
      return 'CONNECTED';
    case 'connecting':
      return 'CONNECTING';
    case 'close':
    case 'closed':
      return 'DISCONNECTED';
    default:
      return 'PENDING';
  }
}

/** Desembrulha mensagens efêmeras / visualização única / documento com legenda. */
function unwrap(message: any): any {
  let m = message || {};
  for (let i = 0; i < 4; i++) {
    const inner =
      m.ephemeralMessage?.message ||
      m.viewOnceMessage?.message ||
      m.viewOnceMessageV2?.message ||
      m.viewOnceMessageV2Extension?.message ||
      m.documentWithCaptionMessage?.message ||
      m.editedMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return m;
}

function detectType(m: any): NormalizedMessageType {
  if (m.conversation || m.extendedTextMessage) return 'TEXT';
  if (m.imageMessage) return 'IMAGE';
  if (m.audioMessage) return 'AUDIO';
  if (m.videoMessage) return 'VIDEO';
  if (m.documentMessage) return 'DOCUMENT';
  if (m.stickerMessage) return 'STICKER';
  if (m.locationMessage || m.liveLocationMessage) return 'LOCATION';
  if (m.contactMessage || m.contactsArrayMessage) return 'CONTACT';
  if (m.reactionMessage) return 'REACTION';
  if (m.buttonsResponseMessage || m.listResponseMessage || m.templateButtonReplyMessage) return 'TEXT';
  return 'UNKNOWN';
}

function extractText(m: any): string | null {
  return (
    m.conversation ??
    m.extendedTextMessage?.text ??
    m.imageMessage?.caption ??
    m.videoMessage?.caption ??
    m.documentMessage?.caption ??
    m.buttonsResponseMessage?.selectedDisplayText ??
    m.listResponseMessage?.title ??
    m.templateButtonReplyMessage?.selectedDisplayText ??
    m.reactionMessage?.text ??
    (m.locationMessage ? `📍 ${m.locationMessage.degreesLatitude},${m.locationMessage.degreesLongitude}` : null) ??
    (m.contactMessage ? `👤 ${m.contactMessage.displayName || 'Contato'}` : null)
  );
}

/** Dados de anúncio Click-to-WhatsApp expostos pelo WhatsApp Web (melhor esforço). */
function extractReferral(data: any, m: any): AdReferral | undefined {
  const ctx = data?.contextInfo || m.extendedTextMessage?.contextInfo || m.imageMessage?.contextInfo || m.videoMessage?.contextInfo;
  const ad = ctx?.externalAdReply;
  if (!ad && !ctx?.ctwaClid) return undefined;
  return {
    ctwaClid: ad?.ctwaClid || ctx?.ctwaClid,
    sourceId: ad?.sourceId,
    sourceUrl: ad?.sourceUrl,
    sourceType: ad?.sourceType || ad?.mediaType,
    headline: ad?.title,
  };
}

function mimeFor(m: any): { mimeType?: string; fileName?: string } {
  const media = m.imageMessage || m.audioMessage || m.videoMessage || m.documentMessage || m.stickerMessage;
  return { mimeType: media?.mimetype, fileName: m.documentMessage?.fileName };
}

/**
 * Evolution API v2 (conexão por QR Code / WhatsApp Web via Baileys).
 *
 * ATENÇÃO: conexão não oficial. Sujeita a bloqueio de número pela Meta e
 * a mudanças sem aviso no protocolo. Ver docs/ANALISE-DE-ESCOPO.md (riscos).
 */
export class EvolutionProvider implements WhatsAppProvider {
  readonly type = 'EVOLUTION' as const;
  readonly enforcesServiceWindow = false;

  constructor(private readonly opts: EvolutionOptions) {}

  private headers(account?: ProviderAccount) {
    return { apikey: account?.credentials?.instanceApiKey || this.opts.globalApiKey };
  }

  private url(path: string) {
    return `${this.opts.baseUrl.replace(/\/$/, '')}${path}`;
  }

  webhookUrlFor(account: ProviderAccount): string {
    if (!account.webhookToken) throw new Error('Conta Evolution sem webhookToken');
    return `${this.opts.webhookBaseUrl.replace(/\/$/, '')}/api/v1/webhooks/evolution/${account.webhookToken}`;
  }

  private sleep(ms: number) {
    return ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
  }

  private async createInstance(account: ProviderAccount, pairingNumber?: string) {
    const { data } = await fetchJson(this.url('/instance/create'), {
      method: 'POST',
      headers: { apikey: this.opts.globalApiKey },
      body: {
        instanceName: account.instanceName!,
        integration: 'WHATSAPP-BAILEYS',
        qrcode: true,
        // Com `number`, a Evolution pede ao WhatsApp o código de pareamento desse número.
        ...(pairingNumber ? { number: pairingNumber } : {}),
        groupsIgnore: true,
        rejectCall: false,
        alwaysOnline: false,
        readMessages: false,
        readStatus: false,
        syncFullHistory: false,
        webhook: {
          enabled: true,
          url: this.webhookUrlFor(account),
          byEvents: false,
          base64: false,
          events: EVOLUTION_WEBHOOK_EVENTS,
        },
      },
    });
    const hash = typeof data?.hash === 'string' ? data.hash : data?.hash?.apikey;
    return { credentials: hash ? { instanceApiKey: hash } : undefined, qrcode: data?.qrcode };
  }

  /**
   * Cria a instância (se necessário) e devolve o QR Code para leitura no celular.
   *
   * Com `opts.pairingPhone`, pede também o código de pareamento ("Conectar com número
   * de telefone"): `GET /instance/connect/{instance}?number=<DDI+DDD+número>`. A Evolution
   * só usa o número quando a instância está fechada (no estado "connecting" ela devolve a
   * sessão de QR já aberta), por isso uma sessão de QR pendente é encerrada antes; uma
   * sessão já pareada que só está reconectando não é tocada (EvolutionAlreadyPairedError).
   * O código é pedido ~1 s após o primeiro QR do novo socket e a Evolution não limpa o
   * código anterior ao reiniciar: guardamos o código da sessão antiga e consultamos de novo
   * até chegar um diferente; se não chegar a tempo, não devolvemos o antigo
   * (`pairingCodeError`). O QR Code continua válido como alternativa.
   */
  async connect(account: ProviderAccount, opts: ConnectOptions = {}): Promise<ConnectResult> {
    const name = account.instanceName!;
    const pairingNumber = opts.pairingPhone !== undefined ? opts.pairingPhone.replace(/\D/g, '') : undefined;
    if (pairingNumber !== undefined && (pairingNumber.length < 10 || pairingNumber.length > 15)) {
      throw new IntegrationError('Número inválido para o código de pareamento', null, null, false);
    }
    const pollMs = this.opts.pairingPollMs ?? 1500;
    let credentials: Record<string, string> | undefined;
    const withCreds = () => (credentials ? { ...account, credentials: { ...account.credentials, ...credentials } } : account);
    // Código/QR da sessão encerrada: a Evolution continua devolvendo-os até o novo socket gerar outros.
    let staleCode: string | null = null;
    let staleQr: string | null = null;

    const info = await this.fetchInstance(name);
    if (!info) {
      const created = await this.createInstance(account, pairingNumber);
      credentials = created.credentials;
      const qr = created.qrcode;
      if (qr?.pairingCode || (qr?.base64 && !pairingNumber)) {
        return { status: 'QR_REQUIRED', qrCodeBase64: qr.base64 ?? null, pairingCode: qr.pairingCode ?? null, credentials };
      }
    } else {
      await this.setWebhook(account);
      if (pairingNumber) {
        const state = await this.rawState(account);
        if (state === 'open') return { ...(await this.getConnectionState(account)), credentials };
        if (state !== 'close') {
          // "connecting" também é uma sessão pareada reconectando: o logout a desvincularia.
          if (hasPairedSession(info)) throw new EvolutionAlreadyPairedError();
          // Sessão de QR pendente (sem número ou com outro número): guarda o código atual
          // (no estado "connecting" esta consulta só lê o QR) e reinicia para parear.
          const current = await fetchJson(this.url(`/instance/connect/${encodeURIComponent(name)}`), { headers: this.headers(account) })
            .then((r) => r.data)
            .catch(() => null);
          staleCode = current?.pairingCode || null;
          staleQr = current?.base64 || null;
          await this.disconnect(account).catch(() => undefined);
          await this.sleep(pollMs);
        }
        // Com DEL_INSTANCE ativo a Evolution pode apagar a instância após o logout.
        if (!(await this.instanceExists(name))) {
          const created = await this.createInstance(account, pairingNumber);
          credentials = created.credentials;
          if (created.qrcode?.pairingCode) {
            return { status: 'QR_REQUIRED', qrCodeBase64: created.qrcode.base64 ?? null, pairingCode: created.qrcode.pairingCode, credentials };
          }
        }
      }
    }

    const acc = withCreds();
    const connectUrl = this.url(`/instance/connect/${encodeURIComponent(name)}${pairingNumber ? `?number=${pairingNumber}` : ''}`);
    let { data } = await fetchJson(connectUrl, { headers: this.headers(acc) });
    // Aguarda o código de pareamento da nova sessão (o número segue em toda consulta: se a
    // sessão anterior ainda estava fechando, a próxima chamada já abre a nova com o número).
    const freshCode = (d: any): string | null => (d?.pairingCode && d.pairingCode !== staleCode ? String(d.pairingCode) : null);
    for (let i = 0; pairingNumber && i < PAIRING_POLLS && data?.instance?.state !== 'open' && !freshCode(data) && !data?.pairingCodeError; i++) {
      await this.sleep(pollMs);
      ({ data } = await fetchJson(connectUrl, { headers: this.headers(acc) }));
    }
    if (data?.instance?.state === 'open') {
      const state = await this.getConnectionState(acc);
      return { ...state, credentials };
    }
    const pairingCode = pairingNumber ? freshCode(data) : (data?.pairingCode ?? null);
    const qrCodeBase64 = data?.base64 && data.base64 !== staleQr ? data.base64 : null;
    let pairingCodeError = data?.pairingCodeError ? String(data.pairingCodeError) : null;
    if (pairingNumber && !pairingCode && !pairingCodeError) {
      pairingCodeError = 'O WhatsApp ainda não gerou um novo código para este número. Aguarde alguns segundos e toque em "Gerar novo código".';
    }
    return {
      status: qrCodeBase64 || pairingCode ? 'QR_REQUIRED' : 'CONNECTING',
      qrCodeBase64,
      pairingCode,
      ...(pairingCodeError ? { pairingCodeError } : {}),
      credentials,
    };
  }

  /** Estado bruto da instância na Evolution ('open' | 'connecting' | 'close' | ...). */
  private async rawState(account: ProviderAccount): Promise<string> {
    const { data } = await fetchJson(this.url(`/instance/connectionState/${encodeURIComponent(account.instanceName!)}`), {
      headers: this.headers(account),
    });
    return String(data?.instance?.state ?? data?.state ?? '').toLowerCase();
  }

  async setWebhook(account: ProviderAccount): Promise<void> {
    await fetchJson(this.url(`/webhook/set/${encodeURIComponent(account.instanceName!)}`), {
      method: 'POST',
      headers: this.headers(account),
      body: {
        webhook: {
          enabled: true,
          url: this.webhookUrlFor(account),
          byEvents: false,
          base64: false,
          events: EVOLUTION_WEBHOOK_EVENTS,
        },
      },
    });
  }

  /** Registro da instância em /instance/fetchInstances (null se não existe). */
  private async fetchInstance(name: string): Promise<any | null> {
    try {
      const { data } = await fetchJson(this.url(`/instance/fetchInstances?instanceName=${encodeURIComponent(name)}`), {
        headers: { apikey: this.opts.globalApiKey },
      });
      return (Array.isArray(data) ? data[0] : data) || null;
    } catch (err: any) {
      if (err instanceof IntegrationError && (err.status === 404 || err.status === 400)) return null;
      throw err;
    }
  }

  private async instanceExists(name: string): Promise<boolean> {
    return !!(await this.fetchInstance(name));
  }

  async getConnectionState(account: ProviderAccount) {
    const name = account.instanceName!;
    const { data } = await fetchJson(this.url(`/instance/connectionState/${encodeURIComponent(name)}`), { headers: this.headers(account) });
    const status = mapState(data?.instance?.state ?? data?.state);
    let phoneNumber: string | null = null;
    if (status === 'CONNECTED') {
      try {
        const { data: list } = await fetchJson(this.url(`/instance/fetchInstances?instanceName=${encodeURIComponent(name)}`), {
          headers: { apikey: this.opts.globalApiKey },
        });
        const inst = Array.isArray(list) ? list[0] : list;
        const jid = inst?.ownerJid || inst?.instance?.owner || inst?.number;
        phoneNumber = jid ? parseJid(jid.includes('@') ? jid : `${jid}@s.whatsapp.net`).phone : null;
      } catch {
        /* número é opcional */
      }
    }
    return { status, phoneNumber };
  }

  async disconnect(account: ProviderAccount): Promise<void> {
    await fetchJson(this.url(`/instance/logout/${encodeURIComponent(account.instanceName!)}`), {
      method: 'DELETE',
      headers: this.headers(account),
    }).catch((err) => {
      if (!(err instanceof IntegrationError) || (err.status !== 404 && err.status !== 400)) throw err;
    });
  }

  async remove(account: ProviderAccount): Promise<void> {
    await this.disconnect(account).catch(() => undefined);
    await fetchJson(this.url(`/instance/delete/${encodeURIComponent(account.instanceName!)}`), {
      method: 'DELETE',
      headers: { apikey: this.opts.globalApiKey },
    }).catch((err) => {
      if (!(err instanceof IntegrationError) || err.status !== 404) throw err;
    });
  }

  private sendResult(data: any): SendResult {
    const id = data?.key?.id;
    if (!id) throw new IntegrationError('Resposta da Evolution sem ID de mensagem', 200, data, false);
    return { providerMessageId: id, raw: { key: data.key, status: data.status } };
  }

  async sendText(account: ProviderAccount, phone: string, message: string): Promise<SendResult> {
    const { data } = await fetchJson(this.url(`/message/sendText/${encodeURIComponent(account.instanceName!)}`), {
      method: 'POST',
      headers: this.headers(account),
      body: { number: phone, text: message },
    });
    return this.sendResult(data);
  }

  async sendMedia(account: ProviderAccount, phone: string, media: MediaInput): Promise<SendResult> {
    const name = encodeURIComponent(account.instanceName!);
    const base64 = media.buffer.toString('base64');
    if (media.type === 'audio') {
      const { data } = await fetchJson(this.url(`/message/sendWhatsAppAudio/${name}`), {
        method: 'POST',
        headers: this.headers(account),
        body: { number: phone, audio: base64 },
        timeoutMs: 60000,
      });
      return this.sendResult(data);
    }
    const { data } = await fetchJson(this.url(`/message/sendMedia/${name}`), {
      method: 'POST',
      headers: this.headers(account),
      body: {
        number: phone,
        mediatype: media.type,
        mimetype: media.mimeType,
        caption: media.caption || '',
        media: base64,
        fileName: media.fileName || 'arquivo',
      },
      timeoutMs: 60000,
    });
    return this.sendResult(data);
  }

  async sendTemplate(): Promise<SendResult> {
    throw new IntegrationError('Templates aprovados existem apenas na Cloud API oficial', null, null, false);
  }

  /** Evolution não assina webhooks: autenticamos por token secreto no caminho da URL. */
  async validateWebhook(request: WebhookRequest, account?: ProviderAccount): Promise<boolean> {
    if (!account?.webhookToken || !request.pathToken) return false;
    return safeEqual(request.pathToken, account.webhookToken);
  }

  async normalizeWebhook(payload: any, account: ProviderAccount): Promise<NormalizedEvent[]> {
    const event = String(payload?.event || '').toLowerCase().replace(/_/g, '.');
    if (payload?.instance && account.instanceName && payload.instance !== account.instanceName) {
      return [{ kind: 'ignored', reason: 'instância divergente' }];
    }
    const data = payload?.data;

    switch (event) {
      case 'qrcode.updated': {
        const base64 = data?.qrcode?.base64 || data?.base64;
        return base64 ? [{ kind: 'qrcode', base64, pairingCode: data?.qrcode?.pairingCode ?? null }] : [];
      }
      case 'connection.update': {
        const status = mapState(data?.state);
        const phone = data?.wuid ? parseJid(data.wuid).phone : null;
        return [{ kind: 'connection', status, reason: data?.statusReason ? String(data.statusReason) : undefined, phoneNumber: phone }];
      }
      case 'messages.upsert':
      case 'send.message': {
        const items = Array.isArray(data) ? data : data?.messages || [data];
        return items.map((d: any) => this.normalizeMessage(d)).filter(Boolean) as NormalizedEvent[];
      }
      case 'messages.update': {
        const items = Array.isArray(data) ? data : [data];
        const map: Record<string, 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'> = {
          SERVER_ACK: 'SENT',
          DELIVERY_ACK: 'DELIVERED',
          READ: 'READ',
          PLAYED: 'READ',
          ERROR: 'FAILED',
        };
        return items
          .map((d: any): NormalizedEvent | null => {
            const status = map[String(d?.status || d?.update?.status || '').toUpperCase()];
            const id = d?.keyId || d?.key?.id || d?.id;
            if (!status || !id) return null;
            return { kind: 'status', status: { providerMessageId: id, status, timestamp: new Date() } };
          })
          .filter(Boolean) as NormalizedEvent[];
      }
      default:
        return [{ kind: 'ignored', reason: `evento ${event || 'desconhecido'}` }];
    }
  }

  private normalizeMessage(d: any): NormalizedEvent | null {
    const key = d?.key;
    if (!key?.id || !key?.remoteJid) return null;
    let jid = parseJid(key.remoteJid);
    // Endereçamento por LID: tenta o JID alternativo com telefone.
    if (jid.kind === 'lid') {
      const alt = key.remoteJidAlt || key.senderPn || d?.senderPn;
      const parsedAlt = alt ? parseJid(alt) : null;
      if (parsedAlt?.kind === 'user') jid = { ...parsedAlt };
      else return this.buildMessage(d, null, null, jid.id);
    }
    if (jid.kind !== 'user') return { kind: 'ignored', reason: `chat ${jid.kind}` };
    return this.buildMessage(d, jid.phone, jid.id, key.remoteJid.endsWith('@lid') ? parseJid(key.remoteJid).id : null);
  }

  private buildMessage(d: any, phone: string | null, waId: string | null, lid: string | null): NormalizedEvent {
    const m = unwrap(d.message);
    if (m.protocolMessage || m.senderKeyDistributionMessage && Object.keys(m).length === 1) {
      return { kind: 'ignored', reason: 'mensagem de protocolo' };
    }
    const type = detectType(m);
    const fromMe = !!d.key.fromMe;
    const ts = Number(d.messageTimestamp);
    const message: NormalizedMessage = {
      providerMessageId: d.key.id,
      direction: fromMe ? 'OUTBOUND' : 'INBOUND',
      fromMe,
      contactPhone: phone ? normalizePhone(phone) : null,
      contactWaId: waId,
      contactLid: lid,
      contactName: fromMe ? null : d.pushName || null,
      type,
      text: extractText(m),
      media: ['IMAGE', 'AUDIO', 'VIDEO', 'DOCUMENT', 'STICKER'].includes(type) ? { providerRef: d.key.id, ...mimeFor(m) } : undefined,
      timestamp: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : new Date(),
      referral: extractReferral(d, m),
    };
    return { kind: 'message', message };
  }

  async downloadMedia(account: ProviderAccount, messageKeyId: string): Promise<DownloadedMedia> {
    const { data } = await fetchJson(this.url(`/chat/getBase64FromMediaMessage/${encodeURIComponent(account.instanceName!)}`), {
      method: 'POST',
      headers: this.headers(account),
      body: { message: { key: { id: messageKeyId } }, convertToMp4: false },
      timeoutMs: 60000,
    });
    if (!data?.base64) throw new IntegrationError('Evolution não retornou a mídia', 200, null, true);
    return {
      buffer: Buffer.from(String(data.base64).replace(/^data:[^;]+;base64,/, ''), 'base64'),
      mimeType: data.mimetype || 'application/octet-stream',
      fileName: data.fileName,
    };
  }
}
