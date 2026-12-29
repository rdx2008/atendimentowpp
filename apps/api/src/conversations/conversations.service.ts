import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Conversation, Prisma } from '@lead/database';
import { hasPermission, REALTIME_EVENTS } from '@lead/shared';
import type { TenantUser } from '../common/auth-user';
import { AuditService } from '../common/audit.service';
import { DbService } from '../common/db.service';
import { RealtimeService } from '../common/realtime.service';

export const CONVERSATION_INCLUDE = {
  whatsappAccount: { select: { id: true, name: true, phoneNumber: true, provider: true, connectionStatus: true } },
} satisfies Prisma.ConversationInclude;

@Injectable()
export class ConversationsService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly realtime: RealtimeService) {}

  /** Agentes veem apenas conversas atribuídas a eles e a fila sem atendente. */
  accessFilter(u: TenantUser): Prisma.ConversationWhereInput {
    if (hasPermission(u.role, 'conversations.all')) return {};
    return { OR: [{ assignedUserId: u.userId }, { assignedUserId: null }] };
  }

  assertAccess(u: TenantUser, c: Pick<Conversation, 'assignedUserId'>) {
    if (hasPermission(u.role, 'conversations.all')) return;
    if (c.assignedUserId && c.assignedUserId !== u.userId) throw new ForbiddenException('Conversa atribuída a outro atendente');
  }

  async list(
    u: TenantUser,
    q: { scope?: 'mine' | 'queue' | 'all'; status?: 'OPEN' | 'PENDING' | 'CLOSED'; accountId?: string; search?: string; page: number; pageSize: number },
  ) {
    const where: Prisma.ConversationWhereInput = {
      AND: [
        this.accessFilter(u),
        q.scope === 'mine' ? { assignedUserId: u.userId } : q.scope === 'queue' ? { assignedUserId: null } : {},
        q.status ? { status: q.status } : { status: { not: 'CLOSED' } },
        q.accountId ? { whatsappAccountId: q.accountId } : {},
      ],
    };
    return this.db.tenant(u.tenantId, async (tx) => {
      if (q.search) {
        const contacts = await tx.contact.findMany({
          where: { OR: [{ name: { contains: q.search, mode: 'insensitive' } }, { phone: { contains: q.search.replace(/\D/g, '') || q.search } }] },
          select: { id: true },
          take: 200,
        });
        (where.AND as Prisma.ConversationWhereInput[]).push({ contactId: { in: contacts.map((c) => c.id) } });
      }
      const [items, total] = await Promise.all([
        tx.conversation.findMany({
          where,
          include: CONVERSATION_INCLUDE,
          orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }],
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
        }),
        tx.conversation.count({ where }),
      ]);
      const contactIds = [...new Set(items.map((i) => i.contactId))];
      const leadIds = items.map((i) => i.leadId).filter(Boolean) as string[];
      const [contacts, leads] = await Promise.all([
        tx.contact.findMany({ where: { id: { in: contactIds } }, select: { id: true, name: true, phone: true } }),
        tx.lead.findMany({ where: { id: { in: leadIds } }, select: { id: true, status: true, attributionStatus: true } }),
      ]);
      const cMap = new Map(contacts.map((c) => [c.id, c]));
      const lMap = new Map(leads.map((l) => [l.id, l]));
      return {
        items: items.map((i) => ({ ...i, contact: cMap.get(i.contactId) ?? null, lead: i.leadId ? lMap.get(i.leadId) ?? null : null })),
        total,
        page: q.page,
        pageSize: q.pageSize,
      };
    });
  }

  async get(u: TenantUser, id: string) {
    return this.db.tenant(u.tenantId, async (tx) => {
      const c = await tx.conversation.findFirst({ where: { id }, include: CONVERSATION_INCLUDE });
      if (!c) throw new NotFoundException('Conversa não encontrada');
      this.assertAccess(u, c);
      const [contact, lead] = await Promise.all([
        tx.contact.findFirst({ where: { id: c.contactId } }),
        c.leadId ? tx.lead.findFirst({ where: { id: c.leadId }, include: { attributions: true } }) : null,
      ]);
      return { ...c, contact, lead };
    });
  }

  async messages(u: TenantUser, id: string, before?: string, limit = 50) {
    await this.get(u, id);
    return this.db.tenant(u.tenantId, (tx) =>
      tx.message
        .findMany({
          where: { conversationId: id, ...(before ? { createdAt: { lt: new Date(before) } } : {}) },
          orderBy: { createdAt: 'desc' },
          take: Math.min(limit, 100),
        })
        .then((rows) => rows.reverse()),
    );
  }

  /**
   * Atribuição com controle de concorrência: `claim` só funciona se a conversa
   * ainda estiver sem atendente (updateMany condicional = operação atômica).
   */
  async assign(u: TenantUser, id: string, userId: string | null, opts: { claim?: boolean } = {}) {
    if (!opts.claim && !hasPermission(u.role, 'conversations.assign')) throw new ForbiddenException('Sem permissão para transferir');
    if (userId) {
      const member = await this.db.system.tenantUser.findUnique({ where: { tenantId_userId: { tenantId: u.tenantId, userId } } });
      if (!member || member.status !== 'ACTIVE') throw new BadRequestException('Atendente inválido');
    }
    const result = await this.db.tenant(u.tenantId, async (tx) => {
      const current = await tx.conversation.findFirst({ where: { id } });
      if (!current) throw new NotFoundException();
      const { count } = await tx.conversation.updateMany({
        where: { id, ...(opts.claim ? { assignedUserId: null } : {}) },
        data: { assignedUserId: userId },
      });
      if (count === 0) throw new ConflictException('Conversa já foi assumida por outro atendente');
      await tx.conversationAssignment.updateMany({ where: { conversationId: id, endedAt: null }, data: { endedAt: new Date() } });
      if (userId) await tx.conversationAssignment.create({ data: { tenantId: u.tenantId, conversationId: id, userId, assignedBy: u.userId } });
      await tx.conversationEvent.create({
        data: {
          tenantId: u.tenantId,
          conversationId: id,
          eventType: opts.claim ? 'claimed' : userId ? 'transferred' : 'unassigned',
          metadataJson: { from: current.assignedUserId, to: userId, by: u.userId },
        },
      });
      if (current.leadId) await tx.lead.updateMany({ where: { id: current.leadId }, data: { assignedUserId: userId } });
      return { before: current.assignedUserId, conversation: await tx.conversation.findFirstOrThrow({ where: { id }, include: CONVERSATION_INCLUDE }) };
    });
    // Notifica antigo e novo responsável (e gestores).
    this.realtime.toConversation(u.tenantId, result.before, REALTIME_EVENTS.CONVERSATION_UPDATED, result.conversation);
    this.realtime.toConversation(u.tenantId, userId, REALTIME_EVENTS.CONVERSATION_UPDATED, result.conversation);
    await this.audit.forUser(u, opts.claim ? 'conversation.claimed' : 'conversation.assigned', 'conversation', id, { to: userId });
    return result.conversation;
  }

  async setStatus(u: TenantUser, id: string, status: 'OPEN' | 'PENDING' | 'CLOSED') {
    const conv = await this.db.tenant(u.tenantId, async (tx) => {
      const c = await tx.conversation.findFirst({ where: { id } });
      if (!c) throw new NotFoundException();
      this.assertAccess(u, c);
      if (status !== 'CLOSED' && c.status === 'CLOSED') {
        const active = await tx.conversation.findFirst({
          where: { whatsappAccountId: c.whatsappAccountId, contactId: c.contactId, status: { not: 'CLOSED' }, id: { not: id } },
        });
        if (active) throw new ConflictException('Já existe uma conversa ativa com este contato neste número');
      }
      const updated = await tx.conversation.update({
        where: { id },
        data: { status, closedAt: status === 'CLOSED' ? new Date() : null },
        include: CONVERSATION_INCLUDE,
      });
      await tx.conversationEvent.create({ data: { tenantId: u.tenantId, conversationId: id, eventType: `status_${status.toLowerCase()}`, metadataJson: { by: u.userId } } });
      return updated;
    });
    this.realtime.toConversation(u.tenantId, conv.assignedUserId, REALTIME_EVENTS.CONVERSATION_UPDATED, conv);
    return conv;
  }

  async markRead(u: TenantUser, id: string) {
    await this.get(u, id);
    await this.db.tenant(u.tenantId, (tx) => tx.conversation.update({ where: { id }, data: { unreadCount: 0 } }));
    return { ok: true };
  }
}
