import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { createWhatsappAccountSchema, CreateWhatsappAccountInput, pairingCodeSchema } from '@lead/shared';
import type { TenantUser } from '../common/auth-user';
import { CurrentUser, RateLimit, RequirePermission } from '../common/decorators';
import { zod } from '../common/zod.pipe';
import { PairingCodeInput, WhatsappService } from './whatsapp.service';

@Controller('whatsapp/accounts')
export class WhatsappController {
  constructor(private readonly wa: WhatsappService) {}

  @Get()
  list(@CurrentUser() u: TenantUser) {
    return this.wa.list(u);
  }

  /** Cria conexão: EVOLUTION retorna QR Code; CLOUD_API valida o token. */
  @Post()
  @RequirePermission('whatsapp.manage')
  create(@CurrentUser() u: TenantUser, @Body(zod(createWhatsappAccountSchema)) body: CreateWhatsappAccountInput) {
    return this.wa.create(u, body);
  }

  /** Gera novo QR Code (expira em ~40s; também chega em tempo real via socket). */
  @Post(':id/qrcode')
  @HttpCode(200)
  @RequirePermission('whatsapp.manage')
  @RateLimit({ limit: 20, windowSeconds: 60, key: 'user' })
  qrcode(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.wa.qrcode(u, id);
  }

  /**
   * Gera o código de pareamento (Evolution) para o número informado: no celular,
   * Aparelhos conectados → Conectar com número de telefone. Expira em ~60s.
   */
  @Post(':id/pairing-code')
  @HttpCode(200)
  @RequirePermission('whatsapp.manage')
  @RateLimit({ limit: 10, windowSeconds: 300, key: 'user' })
  pairingCode(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string, @Body(zod(pairingCodeSchema)) body: PairingCodeInput) {
    return this.wa.pairingCode(u, id, body);
  }

  @Post(':id/refresh-status')
  @HttpCode(200)
  @RequirePermission('whatsapp.manage')
  refresh(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.wa.refreshStatus(u, id);
  }

  @Post(':id/disconnect')
  @HttpCode(200)
  @RequirePermission('whatsapp.manage')
  disconnect(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.wa.disconnect(u, id);
  }

  @Delete(':id')
  @RequirePermission('whatsapp.manage')
  remove(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.wa.remove(u, id);
  }
}
