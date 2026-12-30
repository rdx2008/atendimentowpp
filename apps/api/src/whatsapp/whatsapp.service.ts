import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { WhatsAppAccount } from '@lead/database';
import { EvolutionAlreadyPairedError, pairingPhoneDigits, ProviderAccount, randomToken, WhatsAppProviderRegistry } from '@lead/integrations';
import { CreateWhatsappAccountInput, normalizePhone, REALTIME_EVENTS, tenantAdminRoom } from '@lead/shared';
import type { TenantUser } from '../common/auth-user';
import { AuditService } from '../common/audit.service';
import { DbService } from '../common/db.service';
import { LimitsService } from '../common/limits.service';
import { RealtimeService } from '../common/realtime.service';
import { SecretsService } from '../common/secrets.service';

export const WA_REGISTRY = Symbol('WA_REGISTRY');

/** Corpo validado por `pairingCodeSchema` (@lead/shared). */
export type PairingCodeInput = { phoneNumber: string };

/** Campos seguros para o frontend (sem credenciais/tokens). */
export function publicAccount(a: WhatsAppAccount) {
  const { credentialsEnc, webhookToken, ...rest } = a;
  return rest;
}

@Injectable()
export class WhatsappService {
  private readonly logger = new Logger('WhatsApp');

  constructor(
    private readonly db: DbService,
    private readonly secrets: SecretsService,
    private readonly audit: AuditService,
    private readonly limits: LimitsService,
    private readonly realtime: RealtimeService,
    @Inject(WA_REGISTRY) readonly registry: WhatsAppProviderRegistry,
  ) {}

  toProviderAccount(a: WhatsAppAccount): ProviderAccount {
    return {
      id: a.id,
      tenantId: a.tenantId,
      provider: a.provider,
      phoneNumber: a.phoneNumber,
      phoneNumberId: a.phoneNumberId,
      businessAccountId: a.businessAccountId,
      instanceName: a.instanceName,
      webhookToken: a.webhookToken,
      credentials: this.secrets.decryptJson(a.credentialsEnc),
    };
  }

  providersAvailable() {
    return { CLOUD_API: true, EVOLUTION: this.registry.has('EVOLUTION') };
  }

  async list(u: TenantUser) {
    const rows = await this.db.tenant(u.tenantId, (tx) =>
      tx.whatsAppAccount.findMany({ where: { deletedAt: null }, orderBy: { createdAt: 'asc' } }),
    );
    return { items: rows.map(publicAccount), providers: this.providersAvailable() };
  }

  private async find(u: TenantUser, id: string) {
    const a = await this.db.tenant(u.tenantId, (tx) => tx.whatsAppAccount.findFirst({ where: { id, deletedAt: null } }));
    if (!a) throw new NotFoundException('Número não encontrado');
    return a;
  }

  private async setStatus(a: WhatsAppAccount, data: Partial<Pick<WhatsAppAccount, 'connectionStatus' | 'statusReason' | 'phoneNumber' | 'credentialsEnc' | 'lastConnectedAt'>>) {
    const updated = await this.db.tenant(a.tenantId, (tx) => tx.whatsAppAccount.update({ where: { id: a.id }, data }));
    this.realtime.toRooms([tenantAdminRoom(a.tenantId)], REALTIME_EVENTS.WHATSAPP_CONNECTION, {
      accountId: a.id,
      status: updated.connectionStatus,
      phoneNumber: updated.phoneNumber,
      reason: updated.statusReason,
    });
    return updated;
  }

  async create(u: TenantUser, input: CreateWhatsappAccountInput) {
    await this.limits.assert(u.tenantId, 'whatsappAccounts');

    if (input.provider === 'EVOLUTION') {
      if (!this.registry.has('EVOLUTION')) throw new BadRequestException('Evolution API não configurada neste ambiente (EVOLUTION_API_URL/KEY)');
      const instanceName = `lp_${u.tenantId.slice(0, 8)}_${randomBytes(5).toString('hex')}`;
      const account = await this.db.tenant(u.tenantId, (tx) =>
        tx.whatsAppAccount.create({
          data: {
            tenantId: u.tenantId,
            name: input.name,
            provider: 'EVOLUTION',
            instanceName,
            webhookToken: randomToken(32),
            connectionStatus: 'PENDING',
          },
        }),
      );
      await this.audit.forUser(u, 'whatsapp.account_created', 'whatsapp_account', account.id, { provider: 'EVOLUTION', instanceName });
      return this.startQrSession(account);
    }

    const phoneNumber = normalizePhone(input.phoneNumber);
    if (!phoneNumber) throw new BadRequestException('Telefone inválido');
    const taken = await this.db.system.whatsAppAccount.findUnique({ where: { phoneNumberId: input.phoneNumberId } });
    if (taken) throw new ConflictException('Este phone_number_id já está conectado na plataforma');

    const account = await this.db.tenant(u.tenantId, (tx) =>
      tx.whatsAppAccount.create({
        data: {
          tenantId: u.tenantId,
          name: input.name,
          provider: 'CLOUD_API',
          phoneNumber,
          phoneNumberId: input.phoneNumberId,
          businessAccountId: input.businessAccountId,
          credentialsEnc: this.secrets.encryptJson({ accessToken: input.accessToken }),
        },
      }),
    );
    await this.audit.forUser(u, 'whatsapp.account_created', 'whatsapp_account', account.id, { provider: 'CLOUD_API', phoneNumberId: input.phoneNumberId });
    try {
      const r = await this.registry.get('CLOUD_API').connect(this.toProviderAccount(account));
      const updated = await this.setStatus(account, { connectionStatus: 'CONNECTED', statusReason: null, lastConnectedAt: new Date(), phoneNumber: r.phoneNumber || phoneNumber });
      return { account: publicAccount(updated) };
    } catch (err: any) {
      const updated = await this.setStatus(account, { connectionStatus: 'ERROR', statusReason: String(err?.message || err).slice(0, 300) });
      return { account: publicAccount(updated), error: updated.statusReason };
    }
  }

  /** Evolution: cria/reabre a instância e devolve QR Code + código de pareamento. */
  private async startQrSession(account: WhatsAppAccount, pairingPhone?: string) {
    const provider = this.registry.get('EVOLUTION');
    try {
      const r = await provider.connect(this.toProviderAccount(account), pairingPhone ? { pairingPhone } : undefined);
      const credentialsEnc = r.credentials
        ? this.secrets.encryptJson({ ...this.secrets.decryptJson<Record<string, string>>(account.credentialsEnc), ...r.credentials })
        : undefined;
      const updated = await this.setStatus(account, {
        connectionStatus: r.status,
        statusReason: null,
        ...(credentialsEnc ? { credentialsEnc } : {}),
        ...(r.phoneNumber ? { phoneNumber: r.phoneNumber } : {}),
        ...(r.status === 'CONNECTED' ? { lastConnectedAt: new Date() } : {}),
      });
      return {
        account: publicAccount(updated),
        qrCode: r.qrCodeBase64 ?? null,
        pairingCode: r.pairingCode ?? null,
        ...(r.pairingCodeError ? { pairingCodeError: r.pairingCodeError } : {}),
      };
    } catch (err: any) {
      // Sessão já pareada reconectando: nada foi alterado; o status da conta continua o mesmo.
      if (err instanceof EvolutionAlreadyPairedError) throw new ConflictException(err.message);
      this.logger.warn(`Falha ao iniciar sessão Evolution ${account.instanceName}: ${err?.message}`);
      const updated = await this.setStatus(account, { connectionStatus: 'ERROR', statusReason: String(err?.message || err).slice(0, 300) });
      return { account: publicAccount(updated), qrCode: null, pairingCode: null, error: updated.statusReason };
    }
  }

  async qrcode(u: TenantUser, id: string) {
    const a = await this.find(u, id);
    if (a.provider !== 'EVOLUTION') throw new BadRequestException('QR Code disponível apenas para conexões via Evolution API');
    await this.audit.forUser(u, 'whatsapp.qrcode_requested', 'whatsapp_account', id);
    return this.startQrSession(a);
  }

  /**
   * Evolution: conecta pelo código de pareamento ("Conectar com número de telefone").
   * O código só funciona no número informado e expira em ~60 s; novos códigos chegam
   * também em tempo real (WHATSAPP_QRCODE.pairingCode).
   */
  async pairingCode(u: TenantUser, id: string, input: PairingCodeInput) {
    const a = await this.find(u, id);
    if (a.provider !== 'EVOLUTION') throw new BadRequestException('Código de pareamento disponível apenas para conexões via Evolution API');
    if (!this.registry.has('EVOLUTION')) throw new BadRequestException('Evolution API não configurada neste ambiente (EVOLUTION_API_URL/KEY)');
    // Só dígitos com DDI (ex.: 5511987654321); números sem DDI são tratados como do Brasil.
    // Sem inserir o nono dígito: o código vale para o número exato da conta no WhatsApp.
    const phone = pairingPhoneDigits(input.phoneNumber);
    if (!phone) throw new BadRequestException('Telefone inválido. Informe o número com DDD (ex.: 11 98765-4321)');
    // O código nunca é registrado em log/auditoria; o telefone só parcialmente.
    await this.audit.forUser(u, 'whatsapp.pairing_code_requested', 'whatsapp_account', id, { phone: `${phone.slice(0, 4)}****${phone.slice(-2)}` });
    const r = await this.startQrSession(a, phone);
    return { ...r, expiresInSeconds: 60 };
  }

  async refreshStatus(u: TenantUser, id: string) {
    const a = await this.find(u, id);
    try {
      const s = await this.registry.get(a.provider).getConnectionState(this.toProviderAccount(a));
      const updated = await this.setStatus(a, {
        connectionStatus: s.status,
        ...(s.phoneNumber ? { phoneNumber: s.phoneNumber } : {}),
        ...(s.status === 'CONNECTED' ? { lastConnectedAt: new Date(), statusReason: null } : {}),
      });
      return publicAccount(updated);
    } catch (err: any) {
      return publicAccount(await this.setStatus(a, { connectionStatus: 'ERROR', statusReason: String(err?.message || err).slice(0, 300) }));
    }
  }

  async disconnect(u: TenantUser, id: string) {
    const a = await this.find(u, id);
    await this.registry.get(a.provider).disconnect(this.toProviderAccount(a));
    await this.audit.forUser(u, 'whatsapp.disconnected', 'whatsapp_account', id);
    return publicAccount(await this.setStatus(a, { connectionStatus: 'DISCONNECTED', statusReason: 'Desconectado pelo usuário' }));
  }

  async remove(u: TenantUser, id: string) {
    const a = await this.find(u, id);
    try {
      await this.registry.get(a.provider).remove(this.toProviderAccount(a));
    } catch (err: any) {
      this.logger.warn(`Falha ao remover no provedor (${a.id}): ${err?.message}`);
    }
    // Histórico de conversas é preservado; webhooks deixam de ser aceitos.
    await this.db.tenant(u.tenantId, (tx) =>
      tx.whatsAppAccount.update({
        where: { id },
        data: { deletedAt: new Date(), connectionStatus: 'DISCONNECTED', webhookToken: null, phoneNumberId: null, credentialsEnc: null },
      }),
    );
    await this.audit.forUser(u, 'whatsapp.account_removed', 'whatsapp_account', id);
    return { ok: true };
  }
}
