import {
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Logger,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { isUniqueViolation } from '@lead/database';
import { CloudApiProvider, safeEqual, sha256Hex } from '@lead/integrations';
import { QUEUES, REALTIME_EVENTS, tenantAdminRoom, WhatsAppInboundJob } from '@lead/shared';
import { ENV, Env } from '../config/env';
import { DbService } from '../common/db.service';
import { Public, RateLimit } from '../common/decorators';
import { QueueService } from '../common/queue.service';
import { RealtimeService } from '../common/realtime.service';
import { WhatsappService } from './whatsapp.service';

type RawRequest = Request & { rawBody?: Buffer };

/**
 * Webhooks: respondem rápido, gravam o payload bruto em webhook_inbox (idempotência e
 * reprocessamento) e delegam o processamento ao worker.
 */
@Public()
@Controller('webhooks')
export class WebhooksController {
  private readonly logger = new Logger('Webhooks');

  constructor(
    private readonly db: DbService,
    private readonly queues: QueueService,
    private readonly wa: WhatsappService,
    private readonly realtime: RealtimeService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private async enqueue(row: { provider: string; tenantId: string; accountId: string; eventType?: string; dedupKey: string; payload: any }) {
    try {
      const inbox = await this.db.system.webhookInbox.create({ data: row });
      await this.queues.add<WhatsAppInboundJob>(QUEUES.WHATSAPP_INBOUND, row.eventType || 'event', { webhookInboxId: inbox.id }, { jobId: inbox.id });
    } catch (err) {
      if (isUniqueViolation(err)) return; // reenvio do provedor: já recebido
      throw err;
    }
  }

  // ------------------------------------------------------- Cloud API (Meta)
  private verifyChallenge(q: Record<string, string>, res: Response) {
    const token = this.env.META_WEBHOOK_VERIFY_TOKEN;
    if (q['hub.mode'] === 'subscribe' && token && q['hub.verify_token'] && safeEqual(q['hub.verify_token'], token)) {
      res.type('text/plain').send(q['hub.challenge']);
      return;
    }
    throw new ForbiddenException('Verificação inválida');
  }

  @Get('whatsapp')
  verifyWhatsapp(@Query() q: Record<string, string>, @Res() res: Response) {
    return this.verifyChallenge(q, res);
  }

  @Post('whatsapp')
  @HttpCode(200)
  @RateLimit({ limit: 3000, windowSeconds: 60 })
  async cloudApi(@Req() req: RawRequest) {
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
    const provider = this.wa.registry.get('CLOUD_API');
    if (!(await provider.validateWebhook({ headers: req.headers, rawBody }))) throw new UnauthorizedException('Assinatura inválida');

    const payload = req.body;
    const bodyHash = sha256Hex(rawBody.toString('utf8'));
    for (const phoneNumberId of CloudApiProvider.extractPhoneNumberIds(payload)) {
      const account = await this.db.system.whatsAppAccount.findUnique({ where: { phoneNumberId } });
      if (!account || account.deletedAt) {
        this.logger.warn(`Webhook Cloud API para phone_number_id desconhecido: ${phoneNumberId}`);
        continue;
      }
      await this.enqueue({
        provider: 'CLOUD_API',
        tenantId: account.tenantId,
        accountId: account.id,
        eventType: 'messages',
        dedupKey: `cloud:${phoneNumberId}:${bodyHash}`,
        payload,
      });
    }
    return { ok: true };
  }

  /** POST /webhooks/meta — app webhooks da Meta (ex.: Lead Ads). Gravado para processamento futuro. */
  @Get('meta')
  verifyMeta(@Query() q: Record<string, string>, @Res() res: Response) {
    return this.verifyChallenge(q, res);
  }

  @Post('meta')
  @HttpCode(200)
  async meta(@Req() req: RawRequest) {
    const rawBody = req.rawBody ?? Buffer.from('');
    const provider = this.wa.registry.get('CLOUD_API');
    if (!(await provider.validateWebhook({ headers: req.headers, rawBody }))) throw new UnauthorizedException('Assinatura inválida');
    await this.db.system.webhookInbox
      .create({ data: { provider: 'META', eventType: String(req.body?.object || 'unknown'), payload: req.body, status: 'IGNORED', dedupKey: `meta:${sha256Hex(rawBody.toString('utf8'))}` } })
      .catch((err) => {
        if (!isUniqueViolation(err)) throw err;
      });
    return { ok: true };
  }

  // ------------------------------------------------------------- Evolution
  /**
   * A Evolution não assina webhooks. A URL contém um token aleatório de 256 bits por
   * número (secreto); por isso pode ser exposta no domínio público da API, via HTTPS.
   */
  @Post('evolution/:token')
  @HttpCode(200)
  async evolution(@Param('token') token: string, @Req() req: Request) {
    if (!token || token.length < 32 || token.length > 64) throw new NotFoundException();
    const account = await this.db.system.whatsAppAccount.findUnique({ where: { webhookToken: token } });
    if (!account || account.deletedAt) throw new NotFoundException();

    const provider = this.wa.registry.get('EVOLUTION');
    const pa = this.wa.toProviderAccount(account);
    if (!(await provider.validateWebhook({ headers: req.headers, rawBody: Buffer.alloc(0), pathToken: token }, pa))) {
      throw new NotFoundException();
    }

    const payload = req.body;
    const event = String(payload?.event || '').toLowerCase().replace(/_/g, '.');

    // QR Code e status de conexão: tratados na hora (efêmeros, tempo real para o admin).
    if (event === 'qrcode.updated' || event === 'connection.update') {
      const events = await provider.normalizeWebhook(payload, pa);
      for (const ev of events) {
        if (ev.kind === 'qrcode') {
          this.realtime.toRooms([tenantAdminRoom(account.tenantId)], REALTIME_EVENTS.WHATSAPP_QRCODE, {
            accountId: account.id,
            qrCode: ev.base64,
            pairingCode: ev.pairingCode,
          });
          if (account.connectionStatus !== 'QR_REQUIRED') {
            await this.db.system.whatsAppAccount.update({ where: { id: account.id }, data: { connectionStatus: 'QR_REQUIRED' } });
          }
        } else if (ev.kind === 'connection' && ev.status !== 'PENDING') {
          const updated = await this.db.system.whatsAppAccount.update({
            where: { id: account.id },
            data: {
              connectionStatus: ev.status,
              statusReason: ev.status === 'CONNECTED' ? null : ev.reason ?? null,
              lastEventAt: new Date(),
              ...(ev.phoneNumber ? { phoneNumber: ev.phoneNumber } : {}),
              ...(ev.status === 'CONNECTED' ? { lastConnectedAt: new Date() } : {}),
            },
          });
          this.realtime.toRooms([tenantAdminRoom(account.tenantId)], REALTIME_EVENTS.WHATSAPP_CONNECTION, {
            accountId: account.id,
            status: updated.connectionStatus,
            phoneNumber: updated.phoneNumber,
            reason: updated.statusReason,
          });
        }
      }
      return { ok: true };
    }

    if (!['messages.upsert', 'messages.update', 'send.message'].includes(event)) return { ok: true, ignored: event };

    const data = Array.isArray(payload?.data) ? payload.data[0] : payload?.data;
    const msgId = data?.key?.id || data?.keyId || data?.messageId || data?.id || sha256Hex(JSON.stringify(payload));
    const status = data?.status || data?.update?.status || '';
    await this.enqueue({
      provider: 'EVOLUTION',
      tenantId: account.tenantId,
      accountId: account.id,
      eventType: event,
      dedupKey: `evo:${account.id}:${event}:${msgId}:${status}`,
      payload,
    });
    return { ok: true };
  }
}
