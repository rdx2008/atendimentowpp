import { Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { isUniqueViolation } from '@lead/database';
import { leadTagSchema, updateLeadTagSchema } from '@lead/shared';
import type { z } from 'zod';
import type { TenantUser } from '../common/auth-user';
import { AuditService } from '../common/audit.service';
import { DbService } from '../common/db.service';
import { CurrentUser, RequirePermission } from '../common/decorators';
import { zod } from '../common/zod.pipe';
import { leadAccessFilter } from './leads.service';

const MAX_TAGS_PER_TENANT = 200;

/** Etiquetas de lead da empresa (ex.: "VIP", "Retornar amanhã"). */
@Controller('lead-tags')
export class LeadTagsController {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  @Get()
  @RequirePermission('leads.read')
  async list(@CurrentUser() u: TenantUser) {
    const rows = await this.db.tenant(u.tenantId, (tx) =>
      tx.leadTag.findMany({
        orderBy: { name: 'asc' },
        // A contagem respeita o mesmo filtro de acesso da lista de leads.
        include: { _count: { select: { assignments: { where: { lead: { deletedAt: null, AND: [leadAccessFilter(u)] } } } } } },
      }),
    );
    return rows.map(({ _count, ...t }) => ({ ...t, leadCount: _count.assignments }));
  }

  @Post()
  @RequirePermission('tags.manage')
  async create(@CurrentUser() u: TenantUser, @Body(zod(leadTagSchema)) body: z.infer<typeof leadTagSchema>) {
    try {
      const tag = await this.db.tenant(u.tenantId, async (tx) => {
        if ((await tx.leadTag.count()) >= MAX_TAGS_PER_TENANT) throw new ConflictException(`Limite de ${MAX_TAGS_PER_TENANT} etiquetas atingido`);
        return tx.leadTag.create({ data: { tenantId: u.tenantId, name: body.name, color: body.color, description: body.description ?? null } });
      });
      await this.audit.forUser(u, 'lead_tag.created', 'lead_tag', tag.id, { name: tag.name });
      return { ...tag, leadCount: 0 };
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Já existe uma etiqueta com esse nome');
      throw err;
    }
  }

  @Patch(':id')
  @RequirePermission('tags.manage')
  async update(
    @CurrentUser() u: TenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(updateLeadTagSchema)) body: z.infer<typeof updateLeadTagSchema>,
  ) {
    try {
      const tag = await this.db.tenant(u.tenantId, async (tx) => {
        if (!(await tx.leadTag.findFirst({ where: { id } }))) throw new NotFoundException('Etiqueta não encontrada');
        return tx.leadTag.update({ where: { id }, data: body });
      });
      await this.audit.forUser(u, 'lead_tag.updated', 'lead_tag', id, body as Record<string, unknown>);
      return tag;
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Já existe uma etiqueta com esse nome');
      throw err;
    }
  }

  /** Exclui a etiqueta e a remove de todos os leads. */
  @Delete(':id')
  @RequirePermission('tags.manage')
  async remove(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    const { count } = await this.db.tenant(u.tenantId, (tx) => tx.leadTag.deleteMany({ where: { id } }));
    if (!count) throw new NotFoundException('Etiqueta não encontrada');
    await this.audit.forUser(u, 'lead_tag.deleted', 'lead_tag', id);
    return { ok: true };
  }
}
