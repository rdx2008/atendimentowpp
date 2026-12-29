import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { isUniqueViolation, Prisma, type TxClient } from '@lead/database';
import { CLOSED_LEAD_STATUSES, hasPermission, normalizePhone, REALTIME_EVENTS, tenantAllRoom } from '@lead/shared';
import type { createLeadSchema, leadListQuerySchema, quoteSchema, updateLeadSchema } from '@lead/shared';

/** Etiquetas do lead, em ordem alfabética. */
const TAGS_INCLUDE = {
  tags: { include: { tag: { select: { id: true, name: true, color: true } } }, orderBy: { tag: { name: 'asc' } } },
} satisfies Prisma.LeadInclude;

type WithTagRows = { tags: { tag: { id: string; name: string; color: string } }[] };
function flattenTags<T extends WithTagRows>(lead: T): Omit<T, 'tags'> & { tags: { id: string; name: string; color: string }[] } {
  return { ...lead, tags: lead.tags.map((t) => t.tag) };
}
import type { z } from 'zod';
import type { TenantUser } from '../common/auth-user';
import { AuditService } from '../common/audit.service';
import { DbService } from '../common/db.service';
import { RealtimeService } from '../common/realtime.service';
import { ConversionsService, STATUS_EVENTS } from '../conversions/conversions.service';

/** Leads visíveis ao usuário: atendente vê os próprios e os sem responsável. */
export function leadAccessFilter(u: TenantUser): Prisma.LeadWhereInput {
  if (hasPermission(u.role, 'conversations.all') || u.role === 'VIEWER') return {};
  return { OR: [{ assignedUserId: u.userId }, { assignedUserId: null }] };
}

@Injectable()
export class LeadsService {
  constructor(
    private readonly db: DbService,
    private readonly conversions: ConversionsService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
  ) {}

  private accessFilter(u: TenantUser): Prisma.LeadWhereInput {
    return leadAccessFilter(u);
  }

  async list(u: TenantUser, q: z.infer<typeof leadListQuerySchema>) {
    const where: Prisma.LeadWhereInput = {
      AND: [
        { deletedAt: null },
        this.accessFilter(u),
        q.status ? { status: q.status } : {},
        q.assignedUserId ? { assignedUserId: q.assignedUserId } : {},
        q.websiteId ? { websiteId: q.websiteId } : {},
        q.tagId ? { tags: { some: { tagId: q.tagId } } } : {},
        q.search
          ? {
              contact: {
                OR: [
                  { name: { contains: q.search, mode: 'insensitive' } },
                  { phone: { contains: q.search.replace(/\D/g, '') || q.search } },
                  { email: { contains: q.search, mode: 'insensitive' } },
                ],
              },
            }
          : {},
      ],
    };
    return this.db.tenant(u.tenantId, async (tx) => {
      const [items, total] = await Promise.all([
        tx.lead.findMany({
          where,
          include: {
            contact: { select: { id: true, name: true, phone: true, email: true } },
            attributions: { where: { attributionType: { in: ['LAST_NON_DIRECT', 'CTWA', 'FIRST_TOUCH'] } } },
            ...TAGS_INCLUDE,
          },
          orderBy: { createdAt: 'desc' },
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
        }),
        tx.lead.count({ where }),
      ]);
      return { items: items.map(flattenTags), total, page: q.page, pageSize: q.pageSize };
    });
  }

  async funnel(u: TenantUser) {
    return this.db.tenant(u.tenantId, async (tx) => {
      const rows = await tx.lead.groupBy({
        by: ['status'],
        where: { deletedAt: null, AND: [this.accessFilter(u)] },
        _count: { _all: true },
        _sum: { estimatedValue: true, saleValue: true },
      });
      return rows.map((r) => ({ status: r.status, count: r._count._all, estimatedValue: r._sum.estimatedValue, saleValue: r._sum.saleValue }));
    });
  }

  async get(u: TenantUser, id: string) {
    return this.db.tenant(u.tenantId, async (tx) => {
      const lead = await tx.lead.findFirst({
        where: { id, deletedAt: null, AND: [this.accessFilter(u)] },
        include: {
          contact: true,
          attributions: { orderBy: { capturedAt: 'asc' } },
          statusHistory: { orderBy: { changedAt: 'desc' } },
          notes: { orderBy: { createdAt: 'desc' } },
          quotes: { orderBy: { createdAt: 'desc' } },
          conversions: { include: { deliveries: true }, orderBy: { occurredAt: 'desc' } },
          ...TAGS_INCLUDE,
        },
      });
      if (!lead) throw new NotFoundException('Lead não encontrado');
      const conversations = await tx.conversation.findMany({
        where: { contactId: lead.contactId },
        select: { id: true, status: true, whatsappAccountId: true, lastMessageAt: true, leadId: true },
        orderBy: { createdAt: 'desc' },
      });
      return { ...flattenTags(lead), conversations };
    });
  }

  /** Substitui as etiquetas do lead pelo conjunto informado. */
  async setTags(u: TenantUser, id: string, tagIds: string[]) {
    const result = await this.db.tenant(u.tenantId, async (tx) => {
      const lead = await tx.lead.findFirst({ where: { id, deletedAt: null, AND: [this.accessFilter(u)] } });
      if (!lead) throw new NotFoundException('Lead não encontrado');
      if (tagIds.length) {
        const found = await tx.leadTag.count({ where: { id: { in: tagIds } } });
        if (found !== tagIds.length) throw new BadRequestException('Etiqueta inválida');
      }
      const before = await tx.leadTagAssignment.findMany({ where: { leadId: id }, select: { tagId: true } });
      await tx.leadTagAssignment.deleteMany({ where: { leadId: id, tagId: { notIn: tagIds } } });
      await tx.leadTagAssignment.createMany({
        data: tagIds.map((tagId) => ({ tenantId: u.tenantId, leadId: id, tagId, createdBy: u.userId })),
        skipDuplicates: true,
      });
      const updated = await tx.lead.findUniqueOrThrow({ where: { id }, include: TAGS_INCLUDE });
      return { tags: flattenTags(updated).tags, before: before.map((b) => b.tagId) };
    });
    const added = tagIds.filter((t) => !result.before.includes(t));
    const removed = result.before.filter((t) => !tagIds.includes(t));
    if (added.length || removed.length) {
      await this.audit.forUser(u, 'lead.tags_changed', 'lead', id, { added, removed });
      this.realtime.toRooms([tenantAllRoom(u.tenantId)], REALTIME_EVENTS.LEAD_UPDATED, { id, tags: result.tags });
    }
    return result.tags;
  }

  private async upsertContact(tx: TxClient, tenantId: string, c: { name?: string; phone: string; email?: string; companyName?: string }) {
    const phone = normalizePhone(c.phone);
    if (!phone) throw new BadRequestException('Telefone inválido');
    return tx.contact.upsert({
      where: { tenantId_phone: { tenantId, phone } },
      update: { ...(c.name ? { name: c.name } : {}), ...(c.email ? { email: c.email } : {}), ...(c.companyName ? { companyName: c.companyName } : {}) },
      create: { tenantId, phone, name: c.name, email: c.email, companyName: c.companyName },
    });
  }

  async create(u: TenantUser, input: z.infer<typeof createLeadSchema>) {
    try {
      const lead = await this.db.tenant(u.tenantId, async (tx) => {
        const contact = input.contactId
          ? await tx.contact.findFirst({ where: { id: input.contactId } })
          : await this.upsertContact(tx, u.tenantId, input.contact!);
        if (!contact) throw new BadRequestException('Contato não encontrado');
        if (input.websiteId && !(await tx.website.findFirst({ where: { id: input.websiteId } }))) throw new BadRequestException('Site inválido');

        const lead = await tx.lead.create({
          data: {
            tenantId: u.tenantId,
            contactId: contact.id,
            websiteId: input.websiteId,
            assignedUserId: input.assignedUserId ?? u.userId,
            estimatedValue: input.estimatedValue,
            declaredSource: input.declaredSource,
          },
        });
        await tx.leadStatusHistory.create({ data: { tenantId: u.tenantId, leadId: lead.id, newStatus: 'NEW', changedBy: u.userId } });
        if (input.declaredSource) {
          await tx.leadAttribution.create({
            data: { tenantId: u.tenantId, leadId: lead.id, attributionType: 'DECLARED', confidence: 'PARTIAL', source: input.declaredSource, capturedAt: new Date() },
          });
        }
        const conv = await this.conversions.record(tx, { tenantId: u.tenantId, leadId: lead.id, eventName: 'lead_created', userId: u.userId });
        return { lead, conversionId: conv.created ? conv.event.id : null };
      });
      if (lead.conversionId) await this.conversions.dispatch(u.tenantId, lead.conversionId);
      await this.audit.forUser(u, 'lead.created', 'lead', lead.lead.id);
      return lead.lead;
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Este contato já possui um lead em aberto');
      throw err;
    }
  }

  async update(u: TenantUser, id: string, input: z.infer<typeof updateLeadSchema>) {
    const dispatch: string[] = [];
    try {
      const result = await this.db.tenant(u.tenantId, async (tx) => {
        const lead = await tx.lead.findFirst({ where: { id, deletedAt: null, AND: [this.accessFilter(u)] } });
        if (!lead) throw new NotFoundException('Lead não encontrado');

        if (input.assignedUserId) {
          const m = await this.db.system.tenantUser.findUnique({ where: { tenantId_userId: { tenantId: u.tenantId, userId: input.assignedUserId } } });
          if (!m) throw new BadRequestException('Responsável inválido');
        }
        if (input.assignedTeamId && !(await tx.team.findFirst({ where: { id: input.assignedTeamId } }))) throw new BadRequestException('Equipe inválida');

        const statusChanged = input.status && input.status !== lead.status;
        const closing = statusChanged && CLOSED_LEAD_STATUSES.includes(input.status!);
        const reopening = statusChanged && CLOSED_LEAD_STATUSES.includes(lead.status) && !closing;

        const updated = await tx.lead.update({
          where: { id },
          data: {
            ...input,
            ...(input.qualificationStatus === 'QUALIFIED' && !input.status && ['NEW', 'IN_PROGRESS'].includes(lead.status) ? { status: 'QUALIFIED' } : {}),
            ...(closing ? { closedAt: new Date() } : {}),
            ...(reopening ? { closedAt: null } : {}),
          },
        });

        if (updated.status !== lead.status) {
          await tx.leadStatusHistory.create({
            data: { tenantId: u.tenantId, leadId: id, previousStatus: lead.status, newStatus: updated.status, changedBy: u.userId },
          });
          const eventName = STATUS_EVENTS[updated.status];
          if (eventName) {
            const r = await this.conversions.record(tx, {
              tenantId: u.tenantId,
              leadId: id,
              eventName,
              value: updated.status === 'WON' ? updated.saleValue?.toString() : updated.estimatedValue?.toString(),
              currency: updated.currency,
              userId: u.userId,
            });
            if (r.created) dispatch.push(r.event.id);
          }
        }
        return updated;
      });
      for (const cid of dispatch) await this.conversions.dispatch(u.tenantId, cid);
      await this.audit.forUser(u, 'lead.updated', 'lead', id, input as Record<string, unknown>);
      this.realtime.toRooms([tenantAllRoom(u.tenantId)], REALTIME_EVENTS.LEAD_UPDATED, result);
      return result;
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('O contato já possui outro lead em aberto');
      throw err;
    }
  }

  async addNote(u: TenantUser, id: string, content: string) {
    return this.db.tenant(u.tenantId, async (tx) => {
      const lead = await tx.lead.findFirst({ where: { id, AND: [this.accessFilter(u)] } });
      if (!lead) throw new NotFoundException();
      return tx.leadNote.create({ data: { tenantId: u.tenantId, leadId: id, userId: u.userId, content } });
    });
  }

  async addQuote(u: TenantUser, id: string, input: z.infer<typeof quoteSchema>) {
    const quote = await this.db.tenant(u.tenantId, async (tx) => {
      const lead = await tx.lead.findFirst({ where: { id, deletedAt: null, AND: [this.accessFilter(u)] } });
      if (!lead) throw new NotFoundException();
      if (CLOSED_LEAD_STATUSES.includes(lead.status)) throw new BadRequestException('Lead encerrado');
      return tx.quote.create({
        data: {
          tenantId: u.tenantId,
          leadId: id,
          amount: input.amount,
          currency: lead.currency,
          description: input.description,
          status: input.markSent ? 'SENT' : 'DRAFT',
          sentAt: input.markSent ? new Date() : null,
          createdBy: u.userId,
        },
      });
    });
    if (input.markSent) await this.update(u, id, { status: 'QUOTE_SENT', estimatedValue: input.amount });
    return quote;
  }
}
