import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { createLeadSchema, leadListQuerySchema, leadNoteSchema, quoteSchema, setLeadTagsSchema, updateLeadSchema } from '@lead/shared';
import type { z } from 'zod';
import type { TenantUser } from '../common/auth-user';
import { CurrentUser, RequirePermission } from '../common/decorators';
import { zod } from '../common/zod.pipe';
import { LeadsService } from './leads.service';

@Controller('leads')
export class LeadsController {
  constructor(private readonly leads: LeadsService) {}

  @Get()
  @RequirePermission('leads.read')
  list(@CurrentUser() u: TenantUser, @Query(zod(leadListQuerySchema)) q: z.infer<typeof leadListQuerySchema>) {
    return this.leads.list(u, q);
  }

  @Get('funnel')
  @RequirePermission('leads.read')
  funnel(@CurrentUser() u: TenantUser) {
    return this.leads.funnel(u);
  }

  @Get(':id')
  @RequirePermission('leads.read')
  get(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.leads.get(u, id);
  }

  @Post()
  @RequirePermission('leads.write')
  create(@CurrentUser() u: TenantUser, @Body(zod(createLeadSchema)) body: z.infer<typeof createLeadSchema>) {
    return this.leads.create(u, body);
  }

  @Patch(':id')
  @RequirePermission('leads.write')
  update(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string, @Body(zod(updateLeadSchema)) body: z.infer<typeof updateLeadSchema>) {
    return this.leads.update(u, id, body);
  }

  @Put(':id/tags')
  @RequirePermission('leads.write')
  setTags(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string, @Body(zod(setLeadTagsSchema)) body: { tagIds: string[] }) {
    return this.leads.setTags(u, id, body.tagIds);
  }

  @Post(':id/notes')
  @RequirePermission('leads.write')
  note(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string, @Body(zod(leadNoteSchema)) body: { content: string }) {
    return this.leads.addNote(u, id, body.content);
  }

  @Post(':id/quotes')
  @RequirePermission('leads.write')
  quote(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string, @Body(zod(quoteSchema)) body: z.infer<typeof quoteSchema>) {
    return this.leads.addQuote(u, id, body);
  }
}
