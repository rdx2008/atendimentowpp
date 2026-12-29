import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UnprocessableEntityException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { QUEUES, quickReplySchema, REALTIME_EVENTS, sendMessageSchema, WhatsAppOutboundJob } from '@lead/shared';
import type { z } from 'zod';
import type { TenantUser } from '../common/auth-user';
import { AuditService } from '../common/audit.service';
import { DbService } from '../common/db.service';
import { CurrentUser, RateLimit, RequirePermission } from '../common/decorators';
import { QueueService } from '../common/queue.service';
import { RealtimeService } from '../common/realtime.service';
import { StorageService } from '../common/storage.service';
import { zod } from '../common/zod.pipe';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { ConversationsService } from './conversations.service';

const ALLOWED_MIME = /^(image\/(jpeg|png|webp)|video\/(mp4|3gpp)|audio\/(ogg|mpeg|mp4|aac|amr)|application\/(pdf|msword|vnd\.openxmlformats-officedocument\.[a-z.]+|vnd\.ms-excel|vnd\.ms-powerpoint)|text\/plain)$/;
const MAX_UPLOAD = 16 * 1024 * 1024;

const TYPE_MAP = { text: 'TEXT', image: 'IMAGE', document: 'DOCUMENT', audio: 'AUDIO', video: 'VIDEO', template: 'TEMPLATE' } as const;

@RequirePermission('conversations.own')
@Controller()
export class MessagesController {
  constructor(
    private readonly db: DbService,
    private readonly conversations: ConversationsService,
    private readonly wa: WhatsappService,
    private readonly queues: QueueService,
    private readonly realtime: RealtimeService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  /** Envio de mensagem: registra como PENDING e o worker entrega com retentativas. */
  @Post('messages')
  @RateLimit({ limit: 60, windowSeconds: 60, key: 'user' })
  async send(@CurrentUser() u: TenantUser, @Body(zod(sendMessageSchema)) body: z.infer<typeof sendMessageSchema>) {
    const conv = await this.conversations.get(u, body.conversationId);
    if (conv.status === 'CLOSED') throw new BadRequestException('Reabra a conversa para enviar mensagens');
    const account = await this.db.tenant(u.tenantId, (tx) => tx.whatsAppAccount.findFirst({ where: { id: conv.whatsappAccountId, deletedAt: null } }));
    if (!account) throw new BadRequestException('Número WhatsApp removido');
    if (account.connectionStatus !== 'CONNECTED') throw new BadRequestException('Número WhatsApp desconectado');

    const provider = this.wa.registry.get(account.provider);
    if (provider.enforcesServiceWindow && body.type !== 'template' && (!conv.windowExpiresAt || conv.windowExpiresAt < new Date())) {
      throw new UnprocessableEntityException({ message: 'Janela de 24h encerrada: envie um template aprovado', code: 'WINDOW_CLOSED' });
    }
    if (body.mediaId && !body.mediaId.startsWith(`${u.tenantId}/`)) throw new BadRequestException('Mídia inválida');

    const message = await this.db.tenant(u.tenantId, async (tx) => {
      const m = await tx.message.create({
        data: {
          tenantId: u.tenantId,
          conversationId: conv.id,
          whatsappAccountId: account.id,
          direction: 'OUTBOUND',
          messageType: TYPE_MAP[body.type],
          content: body.type === 'template' ? `[template] ${body.templateName}` : body.text ?? null,
          mediaStorageKey: body.mediaId,
          mediaFileName: body.fileName,
          sentByUserId: u.userId,
          deliveryStatus: 'PENDING',
          metadataJson: body.type === 'template' ? { templateName: body.templateName, templateLanguage: body.templateLanguage || 'pt_BR', templateParams: body.templateParams || [] } : undefined,
        },
      });
      await tx.conversation.update({
        where: { id: conv.id },
        data: {
          lastMessageAt: m.createdAt,
          lastMessagePreview: (m.content || `[${body.type}]`).slice(0, 120),
          ...(conv.firstResponseAt ? {} : { firstResponseAt: m.createdAt }),
          ...(conv.assignedUserId ? {} : { assignedUserId: u.userId }),
        },
      });
      if (!conv.assignedUserId) {
        await tx.conversationAssignment.create({ data: { tenantId: u.tenantId, conversationId: conv.id, userId: u.userId, assignedBy: u.userId } });
      }
      if (conv.leadId) {
        await tx.lead.updateMany({ where: { id: conv.leadId, status: 'NEW' }, data: { status: 'IN_PROGRESS' } });
        await tx.lead.updateMany({ where: { id: conv.leadId, assignedUserId: null }, data: { assignedUserId: u.userId } });
      }
      return m;
    });

    await this.queues.add<WhatsAppOutboundJob>(QUEUES.WHATSAPP_OUTBOUND, 'send', { tenantId: u.tenantId, messageId: message.id }, { jobId: message.id });
    this.realtime.toConversation(u.tenantId, conv.assignedUserId ?? u.userId, REALTIME_EVENTS.MESSAGE_NEW, { conversationId: conv.id, message });
    return message;
  }

  @Post('messages/media')
  @RateLimit({ limit: 30, windowSeconds: 60, key: 'user' })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD } }))
  async upload(@CurrentUser() u: TenantUser, @UploadedFile() file?: Express.Multer.File) {
    if (!this.storage.enabled) throw new BadRequestException('Armazenamento de mídia não configurado');
    if (!file) throw new BadRequestException('Arquivo ausente');
    if (!ALLOWED_MIME.test(file.mimetype)) throw new BadRequestException(`Tipo de arquivo não permitido: ${file.mimetype}`);
    const key = this.storage.buildKey(u.tenantId, 'uploads', file.originalname);
    await this.storage.put(key, file.buffer, file.mimetype);
    return { mediaId: key, mimeType: file.mimetype, fileName: file.originalname, size: file.size };
  }

  /** Stream autenticado da mídia (bucket é privado). */
  @Get('messages/:id/media')
  async media(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const msg = await this.db.tenant(u.tenantId, (tx) => tx.message.findFirst({ where: { id } }));
    if (!msg?.mediaStorageKey) throw new NotFoundException('Mídia indisponível');
    await this.conversations.get(u, msg.conversationId);
    const obj = await this.storage.get(msg.mediaStorageKey);
    res.setHeader('Content-Type', msg.mediaMimeType || obj.contentType || 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (msg.mediaFileName) res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(msg.mediaFileName)}"`);
    obj.stream.pipe(res);
  }

  // ---------------------------------------------------------- respostas rápidas
  @Get('quick-replies')
  quickReplies(@CurrentUser() u: TenantUser) {
    return this.db.tenant(u.tenantId, (tx) => tx.quickReply.findMany({ orderBy: { shortcut: 'asc' } }));
  }

  @Post('quick-replies')
  @RequirePermission('teams.manage')
  async createQuickReply(@CurrentUser() u: TenantUser, @Body(zod(quickReplySchema)) body: z.infer<typeof quickReplySchema>) {
    const r = await this.db.tenant(u.tenantId, (tx) =>
      tx.quickReply.upsert({
        where: { tenantId_shortcut: { tenantId: u.tenantId, shortcut: body.shortcut } },
        update: { content: body.content },
        create: { tenantId: u.tenantId, ...body },
      }),
    );
    await this.audit.forUser(u, 'quick_reply.saved', 'quick_reply', r.id);
    return r;
  }

  @Delete('quick-replies/:id')
  @RequirePermission('teams.manage')
  async deleteQuickReply(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.db.tenant(u.tenantId, (tx) => tx.quickReply.deleteMany({ where: { id } }));
    return { ok: true };
  }

  @Get('whatsapp/templates')
  templates(@CurrentUser() u: TenantUser, @Query('accountId') accountId?: string) {
    return this.db.tenant(u.tenantId, (tx) =>
      tx.messageTemplate.findMany({ where: { status: 'APPROVED', ...(accountId ? { whatsappAccountId: accountId } : {}) }, orderBy: { name: 'asc' } }),
    );
  }
}
