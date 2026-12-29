import { Injectable } from '@nestjs/common';
import type { Server } from 'socket.io';
import { conversationRooms } from '@lead/shared';

/** Ponte para emitir eventos a partir dos serviços HTTP. Definida pelo gateway. */
@Injectable()
export class RealtimeService {
  private server: Server | null = null;

  attach(server: Server) {
    this.server = server;
  }

  toRooms(rooms: string[], event: string, payload: unknown) {
    if (!this.server || !rooms.length) return;
    this.server.to(rooms).emit(event, payload);
  }

  toConversation(tenantId: string, assignedUserId: string | null | undefined, event: string, payload: unknown) {
    this.toRooms(conversationRooms(tenantId, assignedUserId), event, payload);
  }
}
