import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { OnGatewayConnection, OnGatewayInit, WebSocketGateway } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { hasPermission, tenantAdminRoom, tenantAllRoom, tenantQueueRoom, userRoom, type MemberRole } from '@lead/shared';
import { loadEnv } from '../config/env';
import type { AccessTokenPayload } from '../common/auth-user';
import { CustomDomainService } from '../common/custom-domain.service';
import { DbService } from '../common/db.service';
import { RealtimeService } from '../common/realtime.service';

/**
 * Tempo real (Socket.IO + adapter Redis). Autentica pelo access token no handshake
 * e coloca o socket apenas nas salas que o papel permite.
 */
@WebSocketGateway({
  path: '/socket.io',
  cors: {
    credentials: true,
    origin: (origin: string | undefined, cb: (err: Error | null, ok?: boolean) => void) => {
      const domains = CustomDomainService.instance;
      if (domains) {
        domains.isAllowedOrigin(origin).then((ok) => cb(null, ok), () => cb(null, false));
        return;
      }
      const env = loadEnv();
      const allowed = [env.APP_URL, ...(env.CORS_EXTRA_ORIGINS?.split(',').map((s) => s.trim()) || [])];
      cb(null, !origin || allowed.includes(origin));
    },
  },
})
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection {
  private readonly logger = new Logger('Realtime');

  constructor(private readonly jwt: JwtService, private readonly db: DbService, private readonly realtime: RealtimeService) {}

  afterInit(server: Server) {
    this.realtime.attach(server);
  }

  async handleConnection(socket: Socket) {
    try {
      const token = socket.handshake.auth?.token as string | undefined;
      if (!token) throw new Error('sem token');
      const p = await this.jwt.verifyAsync<AccessTokenPayload>(token, { secret: loadEnv().JWT_SECRET, algorithms: ['HS256'] });
      if (!p.tid) throw new Error('sem empresa');

      const [member, tenant] = await Promise.all([
        this.db.system.tenantUser.findUnique({ where: { tenantId_userId: { tenantId: p.tid, userId: p.sub } } }),
        this.db.system.tenant.findUnique({ where: { id: p.tid }, select: { status: true } }),
      ]);
      if (tenant?.status !== 'ACTIVE') throw new Error('empresa inativa');
      const role: MemberRole | null = member?.status === 'ACTIVE' ? member.role : p.sa ? 'ADMIN' : null;
      if (!role) throw new Error('sem vínculo');

      const rooms = [userRoom(p.sub)];
      if (hasPermission(role, 'conversations.all')) rooms.push(tenantAllRoom(p.tid));
      if (hasPermission(role, 'conversations.own')) rooms.push(tenantQueueRoom(p.tid));
      if (hasPermission(role, 'whatsapp.manage')) rooms.push(tenantAdminRoom(p.tid));
      await socket.join(rooms);
      socket.data = { userId: p.sub, tenantId: p.tid, role };
      // O token expira; o cliente reconecta com um novo após o refresh.
      const exp = (p as any).exp ? (p as any).exp * 1000 - Date.now() : 0;
      if (exp > 0) setTimeout(() => socket.disconnect(true), Math.min(exp, 2 ** 31 - 1));
    } catch (err) {
      this.logger.debug(`Conexão recusada: ${(err as Error).message}`);
      socket.emit('auth_error', { message: 'Não autorizado' });
      socket.disconnect(true);
    }
  }
}
