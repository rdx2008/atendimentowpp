import type { Job } from 'bullmq';
import { recordConversionEvent, type TxClient, type WhatsAppAccount } from '@lead/database';
import type { NormalizedMessage, NormalizedStatus } from '@lead/integrations';
import {
  ConversionJob,
  conversationRooms,
  extractJourneyCode,
  QUEUES,
  REALTIME_EVENTS,
  tenantAdminRoom,
  WhatsAppInboundJob,
  queueJobId,
} from '@lead/shared';
import type { WorkerContext } from '../context';

const PARTIAL_MATCH_WINDOW_MIN = 15;
const STATUS_RANK = { PENDING: 0, SENT: 1, DELIVERED: 2, READ: 3, RECEIVED: 0, FAILED: 9 } as const;

export async function processWhatsappInbound(ctx: WorkerContext, job: Job<WhatsAppInboundJob>) {
  const inbox = await ctx.system.webhookInbox.findUnique({ where: { id: job.data.webhookInboxId } });
  if (!inbox || inbox.status === 'PROCESSED' || inbox.status === 'IGNORED') return { skipped: true };

  const account = inbox.accountId ? await ctx.system.whatsAppAccount.findUnique({ where: { id: inbox.accountId } }) : null;
  if (!account || account.deletedAt) {
    await ctx.system.webhookInbox.update({ where: { id: inbox.id }, data: { status: 'IGNORED', error: 'conta inexistente', processedAt: new Date() } });
    return { skipped: true };
  }

  try {
    const provider = ctx.registry.get(account.provider);
    const events = await provider.normalizeWebhook(inbox.payload, ctx.providerAccount(account));
    let handled = 0;
    for (const ev of events) {
      if (ev.kind === 'message') {
        await handleMessage(ctx, account, ev.message);
        handled++;
      } else if (ev.kind === 'status') {
        await handleStatus(ctx, account, ev.status);
        handled++;
      }
    }
    await ctx.system.webhookInbox.update({
      where: { id: inbox.id },
      data: { status: handled ? 'PROCESSED' : 'IGNORED', processedAt: new Date(), attempts: { increment: 1 }, error: null },
    });
    await ctx.system.whatsAppAccount.update({ where: { id: account.id }, data: { lastEventAt: new Date() } });
    return { handled };
  } catch (err: any) {
    await ctx.system.webhookInbox.update({
      where: { id: inbox.id },
      data: { status: 'FAILED', attempts: { increment: 1 }, error: String(err?.message || err).slice(0, 1000) },
    });
    throw err;
  }
}

/** Resolve o contato pelo telefone canônico, wa_id alternativo ou LID. */
async function resolveContact(tx: TxClient, tenantId: string, m: NormalizedMessage) {
  let contact = m.contactPhone ? await tx.contact.findFirst({ where: { phone: m.contactPhone } }) : null;
  if (!contact) {
    const identityValues = [
      m.contactWaId ? { type: 'WA_ID' as const, value: m.contactWaId } : null,
      m.contactLid ? { type: 'WA_LID' as const, value: m.contactLid } : null,
    ].filter(Boolean) as { type: 'WA_ID' | 'WA_LID'; value: string }[];
    for (const idv of identityValues) {
      const identity = await tx.contactIdentity.findUnique({ where: { tenantId_type_value: { tenantId, ...idv } } });
      if (identity) {
        contact = await tx.contact.findFirst({ where: { id: identity.contactId } });
        if (contact) break;
      }
    }
  }
  if (!contact) {
    contact = await tx.contact.create({ data: { tenantId, phone: m.contactPhone, name: m.contactName || null } });
  } else if ((!contact.name && m.contactName) || (!contact.phone && m.contactPhone)) {
    contact = await tx.contact.update({
      where: { id: contact.id },
      data: { ...(!contact.name && m.contactName ? { name: m.contactName } : {}), ...(!contact.phone && m.contactPhone ? { phone: m.contactPhone } : {}) },
    });
  }
  // Identidades alternativas (wa_id sem nono dígito, LID) — ON CONFLICT para não abortar a transação.
  for (const [type, value] of [
    ['WA_ID', m.contactWaId && m.contactWaId !== m.contactPhone ? m.contactWaId : null],
    ['WA_LID', m.contactLid],
  ] as const) {
    if (!value) continue;
    await tx.$executeRaw`
      INSERT INTO contact_identities (id, tenant_id, contact_id, type, value, created_at)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, ${contact.id}::uuid, ${type}::"IdentityType", ${value}, now())
      ON CONFLICT (tenant_id, type, value) DO NOTHING`;
  }
  return contact;
}

function touchFields(t: any) {
  if (!t) return {};
  return {
    source: t.source ?? null,
    medium: t.medium ?? null,
    campaign: t.campaign ?? null,
    content: t.content ?? null,
    keyword: t.term ?? null,
    gclid: t.gclid ?? null,
    gbraid: t.gbraid ?? null,
    wbraid: t.wbraid ?? null,
    fbclid: t.fbclid ?? null,
    landingPage: t.landingPage ?? null,
  };
}

async function handleMessage(ctx: WorkerContext, account: WhatsAppAccount, m: NormalizedMessage) {
  const tenantId = account.tenantId;
  const conversionIds: string[] = [];
  const lockKey = `${tenantId}:${m.contactPhone || m.contactWaId || m.contactLid}`;

  const out = await ctx.tenant(tenantId, async (tx) => {
    // Serializa o processamento por contato: evita contatos/conversas/leads duplicados em webhooks concorrentes.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;

    const dup = await tx.message.findFirst({ where: { whatsappAccountId: account.id, providerMessageId: m.providerMessageId }, select: { id: true } });
    if (dup) return null;

    const contact = await resolveContact(tx, tenantId, m);
    const inbound = m.direction === 'INBOUND';

    let conv = await tx.conversation.findFirst({ where: { whatsappAccountId: account.id, contactId: contact.id, status: { not: 'CLOSED' } } });
    if (!conv) {
      // Também cobre mensagens enviadas pelo celular: abre a conversa (sem lead até o contato responder).
      conv = await tx.conversation.create({ data: { tenantId, whatsappAccountId: account.id, contactId: contact.id, status: 'OPEN' } });
    }

    // Lead: um lead aberto por contato. Criado na primeira mensagem recebida.
    let lead = conv.leadId ? await tx.lead.findFirst({ where: { id: conv.leadId } }) : null;
    if (lead && ['WON', 'LOST'].includes(lead.status) && inbound) lead = null; // lead encerrado: nova oportunidade
    let leadCreated = false;
    if (!lead && inbound) {
      lead = await tx.lead.findFirst({ where: { contactId: contact.id, status: { notIn: ['WON', 'LOST'] }, deletedAt: null } });
      if (!lead) {
        const tenant = await tx.$queryRaw<{ currency: string }[]>`SELECT currency FROM tenants WHERE id = ${tenantId}::uuid`;
        lead = await tx.lead.create({
          data: { tenantId, contactId: contact.id, whatsappAccountId: account.id, currency: tenant[0]?.currency || 'BRL' },
        });
        await tx.leadStatusHistory.create({ data: { tenantId, leadId: lead.id, newStatus: 'NEW' } });
        leadCreated = true;
      }
      conv = await tx.conversation.update({ where: { id: conv.id }, data: { leadId: lead.id, assignedUserId: conv.assignedUserId ?? lead.assignedUserId } });
    }

    const message = await tx.message.create({
      data: {
        tenantId,
        conversationId: conv.id,
        whatsappAccountId: account.id,
        providerMessageId: m.providerMessageId,
        direction: m.direction,
        messageType: m.type,
        content: m.text ?? null,
        mediaProviderRef: m.media?.providerRef ?? null,
        mediaMimeType: m.media?.mimeType ?? null,
        mediaFileName: m.media?.fileName ?? null,
        deliveryStatus: inbound ? 'RECEIVED' : 'SENT',
        sentFromDevice: !inbound,
        receivedAt: inbound ? m.timestamp : null,
        sentAt: inbound ? null : m.timestamp,
        metadataJson: m.referral ? { referral: { ...m.referral } } : undefined,
      },
    });

    const preview = (m.text || `[${m.type.toLowerCase()}]`).slice(0, 120);
    conv = await tx.conversation.update({
      where: { id: conv.id },
      data: inbound
        ? {
            lastMessageAt: m.timestamp,
            lastInboundAt: m.timestamp,
            lastMessagePreview: preview,
            unreadCount: { increment: 1 },
            windowExpiresAt: new Date(m.timestamp.getTime() + 24 * 3600000),
            ...(conv.status === 'PENDING' ? { status: 'OPEN' } : {}),
          }
        : { lastMessageAt: m.timestamp, lastMessagePreview: preview, ...(conv.firstResponseAt ? {} : { firstResponseAt: m.timestamp }) },
    });

    // ------------------------------------------------------------ atribuição
    if (lead && inbound) {
      const attributions: any[] = [];
      let status: 'CONFIRMED' | 'PARTIAL' | null = null;
      const code = extractJourneyCode(m.text);
      let token = code
        ? await tx.journeyToken.findFirst({ where: { code, matchedAt: null, expiresAt: { gt: new Date() } } })
        : null;
      let confidence: 'CONFIRMED' | 'PARTIAL' = 'CONFIRMED';

      if (!token && leadCreated && !m.referral) {
        // Heurística: um único clique recente, sem código, para este número → atribuição parcial.
        const since = new Date(Date.now() - PARTIAL_MATCH_WINDOW_MIN * 60000);
        const candidates = await tx.journeyToken.findMany({
          where: {
            matchedAt: null,
            createdAt: { gte: since },
            ...(account.phoneNumber ? { OR: [{ targetPhone: account.phoneNumber }, { targetPhone: null }] } : {}),
          },
          take: 2,
        });
        if (candidates.length === 1) {
          token = candidates[0];
          confidence = 'PARTIAL';
        }
      }

      if (token) {
        const base = { tenantId, leadId: lead.id, sessionId: token.sessionId, journeyTokenId: token.id, confidence, capturedAt: token.createdAt };
        const ids = (token.browserIds as any) || {};
        const extra = { fbc: ids.fbc ?? null, fbp: ids.fbp ?? null, gaClientId: ids.gaClientId ?? null };
        if (token.firstTouch) attributions.push({ ...base, attributionType: 'FIRST_TOUCH', ...touchFields(token.firstTouch), ...extra });
        if (token.lastTouch) attributions.push({ ...base, attributionType: 'LAST_NON_DIRECT', ...touchFields(token.lastTouch), ...extra });
        if (token.sessionTouch) attributions.push({ ...base, attributionType: 'CONVERSION_SESSION', ...touchFields(token.sessionTouch), ...extra });
        await tx.journeyToken.update({ where: { id: token.id }, data: { matchedAt: new Date(), matchedLeadId: lead.id, matchedMessageId: message.id } });
        if (token.trackingEventId) {
          await tx.trackingEvent.updateMany({ where: { eventId: token.trackingEventId }, data: { leadId: lead.id } });
        }
        if (!lead.websiteId) await tx.lead.update({ where: { id: lead.id }, data: { websiteId: token.websiteId } });
        status = confidence;
      }

      if (m.referral && (m.referral.ctwaClid || m.referral.sourceId)) {
        const src = /instagram/i.test(m.referral.sourceUrl || '') ? 'instagram' : 'facebook';
        attributions.push({
          tenantId,
          leadId: lead.id,
          attributionType: 'CTWA',
          confidence: 'CONFIRMED',
          source: src,
          medium: 'click_to_whatsapp',
          campaign: m.referral.headline ?? null,
          ctwaClid: m.referral.ctwaClid ?? null,
          adSourceId: m.referral.sourceId ?? null,
          adSourceUrl: m.referral.sourceUrl ?? null,
          capturedAt: m.timestamp,
        });
        status = 'CONFIRMED';
      }

      if (attributions.length) {
        // Um registro por tipo; o original nunca é sobrescrito (skipDuplicates).
        await tx.leadAttribution.createMany({ data: attributions, skipDuplicates: true });
      }
      const rank = { UNKNOWN: 0, PARTIAL: 1, CONFIRMED: 2 } as const;
      if (status && rank[status] > rank[lead.attributionStatus]) {
        lead = await tx.lead.update({ where: { id: lead.id }, data: { attributionStatus: status } });
      }

      // ------------------------------------------------------- conversões internas
      if (leadCreated) {
        const r = await recordConversionEvent(tx, { tenantId, leadId: lead.id, eventName: 'lead_created', currency: lead.currency, occurredAt: m.timestamp });
        if (r.created) conversionIds.push(r.event.id);
      }
      if (!lead.firstMessageAt) {
        lead = await tx.lead.update({ where: { id: lead.id }, data: { firstMessageAt: m.timestamp } });
        const r = await recordConversionEvent(tx, {
          tenantId,
          leadId: lead.id,
          eventName: 'whatsapp_message_received',
          currency: lead.currency,
          occurredAt: m.timestamp,
        });
        if (r.created) conversionIds.push(r.event.id);
      }
    }

    return { message, conversation: conv, contact, lead, leadCreated };
  });

  if (!out) return; // duplicada

  for (const id of conversionIds) {
    await ctx.queue(QUEUES.CONVERSIONS).add('dispatch', { tenantId, conversionEventId: id } satisfies ConversionJob, { jobId: queueJobId('conv', id) });
  }

  // Mídia: baixa do provedor e guarda no storage próprio (URLs da Meta expiram).
  let message = out.message;
  if (out.message.mediaProviderRef && ctx.storageEnabled) {
    try {
      const provider = ctx.registry.get(account.provider);
      const media = await provider.downloadMedia(ctx.providerAccount(account), out.message.mediaProviderRef);
      const key = await ctx.putObject(tenantId, 'media', media.fileName || out.message.mediaFileName || 'midia', media.buffer, media.mimeType);
      message = await ctx.tenant(tenantId, (tx) =>
        tx.message.update({ where: { id: out.message.id }, data: { mediaStorageKey: key, mediaMimeType: media.mimeType } }),
      );
    } catch (err: any) {
      ctx.log.warn({ err: err?.message, messageId: out.message.id }, 'falha ao baixar mídia');
    }
  }

  const rooms = conversationRooms(tenantId, out.conversation.assignedUserId);
  ctx.emit(rooms, REALTIME_EVENTS.MESSAGE_NEW, { conversationId: out.conversation.id, message });
  ctx.emit(rooms, REALTIME_EVENTS.CONVERSATION_UPDATED, { ...out.conversation, contact: { id: out.contact.id, name: out.contact.name, phone: out.contact.phone } });
  if (out.leadCreated) ctx.emit([tenantAdminRoom(tenantId), ...rooms], REALTIME_EVENTS.LEAD_UPDATED, out.lead);
}

async function handleStatus(ctx: WorkerContext, account: WhatsAppAccount, s: NormalizedStatus) {
  const updated = await ctx.tenant(account.tenantId, async (tx) => {
    const msg = await tx.message.findFirst({ where: { whatsappAccountId: account.id, providerMessageId: s.providerMessageId } });
    if (!msg) return null; // status pode chegar antes do registro (o envio grava o ID logo após a resposta)
    if (s.status !== 'FAILED' && STATUS_RANK[s.status] <= STATUS_RANK[msg.deliveryStatus]) return null;
    const m = await tx.message.update({
      where: { id: msg.id },
      data: { deliveryStatus: s.status, ...(s.error ? { errorMessage: s.error.slice(0, 500) } : {}) },
    });
    const conv = await tx.conversation.findFirst({ where: { id: msg.conversationId }, select: { assignedUserId: true } });
    return { m, assignedUserId: conv?.assignedUserId };
  });
  if (updated) {
    ctx.emit(conversationRooms(account.tenantId, updated.assignedUserId), REALTIME_EVENTS.MESSAGE_STATUS, {
      conversationId: updated.m.conversationId,
      messageId: updated.m.id,
      status: updated.m.deliveryStatus,
      error: updated.m.errorMessage,
    });
  }
}
