import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { isUniqueViolation, Prisma } from '@lead/database';
import { createContactSchema, normalizePhone, paginationSchema, updateContactSchema } from '@lead/shared';
import type { z } from 'zod';
import type { TenantUser } from '../common/auth-user';
import { AuditService } from '../common/audit.service';
import { DbService } from '../common/db.service';
import { CurrentUser, RequirePermission } from '../common/decorators';
import { zod } from '../common/zod.pipe';

@Controller('contacts')
export class ContactsController {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  @Get()
  @RequirePermission('leads.read')
  list(@CurrentUser() u: TenantUser, @Query(zod(paginationSchema)) q: z.infer<typeof paginationSchema>) {
    const digits = q.search?.replace(/\D/g, '');
    const where = {
      deletedAt: null,
      ...(q.search
        ? {
            OR: [
              { name: { contains: q.search, mode: 'insensitive' as const } },
              { email: { contains: q.search, mode: 'insensitive' as const } },
              ...(digits ? [{ phone: { contains: digits } }] : []),
            ],
          }
        : {}),
    };
    return this.db.tenant(u.tenantId, async (tx) => {
      const [items, total] = await Promise.all([
        tx.contact.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
          include: { _count: { select: { leads: true } } },
        }),
        tx.contact.count({ where }),
      ]);
      return { items, total, page: q.page, pageSize: q.pageSize };
    });
  }

  @Get(':id')
  @RequirePermission('leads.read')
  async get(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    const c = await this.db.tenant(u.tenantId, async (tx) => {
      const contact = await tx.contact.findFirst({ where: { id }, include: { identities: true, leads: { orderBy: { createdAt: 'desc' } } } });
      if (!contact) return null;
      const conversations = await tx.conversation.findMany({ where: { contactId: id }, orderBy: { createdAt: 'desc' } });
      return { ...contact, conversations };
    });
    if (!c) throw new NotFoundException();
    return c;
  }

  @Post()
  @RequirePermission('leads.write')
  async create(@CurrentUser() u: TenantUser, @Body(zod(createContactSchema)) body: z.infer<typeof createContactSchema>) {
    const phone = normalizePhone(body.phone);
    if (!phone) throw new BadRequestException('Telefone inválido');
    try {
      return await this.db.tenant(u.tenantId, (tx) => tx.contact.create({ data: { tenantId: u.tenantId, ...body, phone } }));
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Já existe um contato com este telefone');
      throw err;
    }
  }

  @Patch(':id')
  @RequirePermission('leads.write')
  async update(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string, @Body(zod(updateContactSchema)) body: z.infer<typeof updateContactSchema>) {
    const data: Record<string, unknown> = { ...body };
    if (body.phone) {
      data.phone = normalizePhone(body.phone);
      if (!data.phone) throw new BadRequestException('Telefone inválido');
    }
    try {
      return await this.db.tenant(u.tenantId, async (tx) => {
        const found = await tx.contact.findFirst({ where: { id } });
        if (!found) throw new NotFoundException();
        return tx.contact.update({ where: { id }, data });
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Já existe um contato com este telefone');
      throw err;
    }
  }

  // ------------------------------------------------------------------ LGPD
  /** Exportação dos dados do titular (direito de acesso). Auditado. */
  @Get(':id/export')
  @RequirePermission('data.export')
  async export(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    const data = await this.db.tenant(u.tenantId, async (tx) => {
      const contact = await tx.contact.findFirst({ where: { id }, include: { identities: true } });
      if (!contact) throw new NotFoundException();
      const leads = await tx.lead.findMany({ where: { contactId: id }, include: { attributions: true, notes: true, quotes: true, statusHistory: true } });
      const conversations = await tx.conversation.findMany({ where: { contactId: id }, include: { messages: { orderBy: { createdAt: 'asc' } } } });
      const consents = await tx.consentRecord.findMany({ where: { contactId: id } });
      await tx.dataSubjectRequest.create({ data: { tenantId: u.tenantId, contactId: id, type: 'ACCESS', status: 'DONE', requestedBy: u.userId, resolvedAt: new Date() } });
      return { exportedAt: new Date().toISOString(), contact, leads, conversations, consents };
    });
    await this.audit.forUser(u, 'lgpd.export', 'contact', id);
    return data;
  }

  /**
   * Anonimização (LGPD art. 18). Preserva métricas agregadas e o histórico
   * financeiro, removendo identificadores pessoais e o conteúdo das mensagens.
   */
  @Post(':id/anonymize')
  @HttpCode(200)
  @RequirePermission('data.export')
  async anonymize(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.db.tenant(
      u.tenantId,
      async (tx) => {
        const contact = await tx.contact.findFirst({ where: { id } });
        if (!contact) throw new NotFoundException();
        await tx.contactIdentity.deleteMany({ where: { contactId: id } });
        await tx.contact.update({
          where: { id },
          data: { name: 'Titular anonimizado', phone: null, email: null, companyName: null, anonymizedAt: new Date() },
        });
        const leads = await tx.lead.findMany({ where: { contactId: id }, select: { id: true } });
        const leadIds = leads.map((l) => l.id);
        await tx.leadAttribution.updateMany({
          where: { leadId: { in: leadIds } },
          data: { gclid: null, gbraid: null, wbraid: null, fbclid: null, fbc: null, fbp: null, gaClientId: null, ctwaClid: null },
        });
        await tx.leadNote.updateMany({ where: { leadId: { in: leadIds } }, data: { content: '[removido por solicitação do titular]' } });
        const convs = await tx.conversation.findMany({ where: { contactId: id }, select: { id: true } });
        await tx.message.updateMany({
          where: { conversationId: { in: convs.map((c) => c.id) } },
          data: { content: null, mediaStorageKey: null, mediaFileName: null, metadataJson: Prisma.DbNull },
        });
        await tx.conversation.updateMany({ where: { contactId: id }, data: { lastMessagePreview: null } });
        await tx.dataSubjectRequest.create({
          data: { tenantId: u.tenantId, contactId: id, type: 'ANONYMIZATION', status: 'DONE', requestedBy: u.userId, resolvedAt: new Date() },
        });
      },
      { timeout: 60000 },
    );
    await this.audit.forUser(u, 'lgpd.anonymize', 'contact', id);
    return { ok: true };
  }
}
