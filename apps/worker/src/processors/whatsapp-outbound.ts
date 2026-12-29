import type { Job } from 'bullmq';
import { isUniqueViolation } from '@lead/database';
import { IntegrationError, type SendResult } from '@lead/integrations';
import { conversationRooms, REALTIME_EVENTS, WhatsAppOutboundJob } from '@lead/shared';
import type { WorkerContext } from '../context';

const MEDIA_TYPES = { IMAGE: 'image', DOCUMENT: 'document', AUDIO: 'audio', VIDEO: 'video' } as const;

/** Entrega mensagens enfileiradas pela API, com retentativa para erros transitórios. */
export async function processWhatsappOutbound(ctx: WorkerContext, job: Job<WhatsAppOutboundJob>) {
  const { tenantId, messageId } = job.data;
  const data = await ctx.tenant(tenantId, async (tx) => {
    const msg = await tx.message.findFirst({ where: { id: messageId } });
    if (!msg || msg.deliveryStatus !== 'PENDING') return null;
    const conv = await tx.conversation.findFirstOrThrow({ where: { id: msg.conversationId } });
    const contact = await tx.contact.findFirstOrThrow({ where: { id: conv.contactId }, include: { identities: true } });
    const account = await tx.whatsAppAccount.findFirstOrThrow({ where: { id: msg.whatsappAccountId } });
    return { msg, conv, contact, account };
  });
  if (!data) return { skipped: true };
  const { msg, conv, contact, account } = data;

  const lid = contact.identities.find((i) => i.type === 'WA_LID')?.value;
  const to = contact.phone || (lid && account.provider === 'EVOLUTION' ? `${lid}@lid` : null);

  const fail = async (reason: string) => {
    const m = await ctx.tenant(tenantId, (tx) => tx.message.update({ where: { id: msg.id }, data: { deliveryStatus: 'FAILED', errorMessage: reason.slice(0, 500) } }));
    ctx.emit(conversationRooms(tenantId, conv.assignedUserId), REALTIME_EVENTS.MESSAGE_STATUS, {
      conversationId: conv.id,
      messageId: m.id,
      status: 'FAILED',
      error: m.errorMessage,
    });
    return { failed: reason };
  };

  if (!to) return fail('Contato sem telefone');
  if (account.deletedAt || account.connectionStatus !== 'CONNECTED') return fail('Número WhatsApp desconectado');

  const provider = ctx.registry.get(account.provider);
  const pa = ctx.providerAccount(account);
  let result: SendResult;
  try {
    if (msg.messageType === 'TEXT') {
      result = await provider.sendText(pa, to, msg.content || '');
    } else if (msg.messageType === 'TEMPLATE') {
      const meta = (msg.metadataJson as any) || {};
      result = await provider.sendTemplate(pa, to, { name: meta.templateName, language: meta.templateLanguage || 'pt_BR', params: meta.templateParams || [] });
    } else if (msg.messageType in MEDIA_TYPES && msg.mediaStorageKey) {
      const buffer = await ctx.getObject(msg.mediaStorageKey);
      result = await provider.sendMedia(pa, to, {
        type: MEDIA_TYPES[msg.messageType as keyof typeof MEDIA_TYPES],
        buffer,
        mimeType: msg.mediaMimeType || 'application/octet-stream',
        fileName: msg.mediaFileName || undefined,
        caption: msg.content || undefined,
      });
    } else {
      return fail(`Tipo de mensagem não suportado para envio: ${msg.messageType}`);
    }
  } catch (err: any) {
    const retryable = err instanceof IntegrationError ? err.retryable : true;
    const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    if (!retryable || lastAttempt) return fail(String(err?.message || err));
    throw err;
  }

  const persist = () =>
    ctx.tenant(tenantId, (tx) =>
      tx.message.update({ where: { id: msg.id }, data: { providerMessageId: result.providerMessageId, deliveryStatus: 'SENT', sentAt: new Date() } }),
    );
  let updated;
  try {
    updated = await persist();
  } catch (err) {
    // O webhook "send.message" pode ter chegado antes e criado um registro com o mesmo ID.
    if (!isUniqueViolation(err)) throw err;
    await ctx.tenant(tenantId, (tx) =>
      tx.message.deleteMany({ where: { whatsappAccountId: account.id, providerMessageId: result.providerMessageId, id: { not: msg.id } } }),
    );
    updated = await persist();
  }
  ctx.emit(conversationRooms(tenantId, conv.assignedUserId), REALTIME_EVENTS.MESSAGE_STATUS, {
    conversationId: conv.id,
    messageId: updated.id,
    status: 'SENT',
    providerMessageId: result.providerMessageId,
  });
  return { sent: result.providerMessageId };
}
