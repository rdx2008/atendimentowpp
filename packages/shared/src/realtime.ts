/**
 * Eventos Socket.IO e salas.
 *
 * Restrição de acesso às conversas: agentes só recebem eventos das conversas
 * atribuídas a eles e da fila sem atendente; gestores recebem tudo.
 */
export const REALTIME_EVENTS = {
  MESSAGE_NEW: 'message.new',
  MESSAGE_STATUS: 'message.status',
  CONVERSATION_UPDATED: 'conversation.updated',
  LEAD_UPDATED: 'lead.updated',
  WHATSAPP_QRCODE: 'whatsapp.qrcode',
  WHATSAPP_CONNECTION: 'whatsapp.connection',
  ALERT: 'alert',
} as const;

/** Gestores (permissão conversations.all). */
export const tenantAllRoom = (tenantId: string) => `tenant:${tenantId}:all`;
/** Fila de conversas sem atendente (visível a agentes). */
export const tenantQueueRoom = (tenantId: string) => `tenant:${tenantId}:queue`;
/** Administradores (conexão de WhatsApp, alertas de integração). */
export const tenantAdminRoom = (tenantId: string) => `tenant:${tenantId}:admins`;
export const userRoom = (userId: string) => `user:${userId}`;

export function conversationRooms(tenantId: string, assignedUserId?: string | null): string[] {
  return assignedUserId ? [tenantAllRoom(tenantId), userRoom(assignedUserId)] : [tenantAllRoom(tenantId), tenantQueueRoom(tenantId)];
}
