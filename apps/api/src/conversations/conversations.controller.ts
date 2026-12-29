import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { assignConversationSchema, conversationStatusSchema, paginationSchema } from '@lead/shared';
import { z } from 'zod';
import type { TenantUser } from '../common/auth-user';
import { CurrentUser, RequirePermission } from '../common/decorators';
import { zod } from '../common/zod.pipe';
import { ConversationsService } from './conversations.service';

const listQuery = paginationSchema.extend({
  scope: z.enum(['mine', 'queue', 'all']).optional(),
  status: z.enum(['OPEN', 'PENDING', 'CLOSED']).optional(),
  accountId: z.string().uuid().optional(),
});
const messagesQuery = z.object({ before: z.string().datetime().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });

@RequirePermission('conversations.own')
@Controller('conversations')
export class ConversationsController {
  constructor(private readonly conversations: ConversationsService) {}

  @Get()
  list(@CurrentUser() u: TenantUser, @Query(zod(listQuery)) q: z.infer<typeof listQuery>) {
    return this.conversations.list(u, q);
  }

  @Get(':id')
  get(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.conversations.get(u, id);
  }

  @Get(':id/messages')
  messages(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string, @Query(zod(messagesQuery)) q: z.infer<typeof messagesQuery>) {
    return this.conversations.messages(u, id, q.before, q.limit);
  }

  /** Assumir conversa da fila (atômico). */
  @Post(':id/claim')
  @HttpCode(200)
  claim(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.conversations.assign(u, id, u.userId, { claim: true });
  }

  /** Transferir / remover atendente (gestores). */
  @Post(':id/assign')
  @HttpCode(200)
  assign(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string, @Body(zod(assignConversationSchema)) body: { userId: string | null }) {
    return this.conversations.assign(u, id, body.userId);
  }

  @Patch(':id/status')
  status(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string, @Body(zod(conversationStatusSchema)) body: { status: 'OPEN' | 'PENDING' | 'CLOSED' }) {
    return this.conversations.setStatus(u, id, body.status);
  }

  @Post(':id/read')
  @HttpCode(200)
  read(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.conversations.markRead(u, id);
  }
}
