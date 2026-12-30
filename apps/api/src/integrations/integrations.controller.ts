import { BadGatewayException, BadRequestException, Body, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { isUniqueViolation } from '@lead/database';
import { googlePlatformAppFromEnv, listGoogleConversionActions, resolveGoogleAdsCredentials, type StoredGoogleCredentials } from '@lead/integrations';
import { ENV, Env } from '../config/env';
import { AdSyncJob, conversionMappingSchema, createAdAccountSchema, createIntegrationSchema, QUEUES } from '@lead/shared';
import { z } from 'zod';
import type { TenantUser } from '../common/auth-user';
import { AuditService } from '../common/audit.service';
import { DbService } from '../common/db.service';
import { CurrentUser, RequirePermission } from '../common/decorators';
import { QueueService } from '../common/queue.service';
import { SecretsService } from '../common/secrets.service';
import { zod } from '../common/zod.pipe';

const REQUIRED_CONFIG: Record<string, string[]> = {
  GA4: ['measurementId'],
  META_CAPI: ['pixelId'],
  GOOGLE_ADS_CONVERSIONS: ['adAccountId'],
};
const REQUIRED_CREDENTIALS: Record<string, string[]> = {
  GA4: ['apiSecret'],
  META_CAPI: ['accessToken'],
  GOOGLE_ADS_CONVERSIONS: [],
  GOOGLE_ADS: ['developerToken', 'clientId', 'clientSecret', 'refreshToken'],
  META_ADS: ['accessToken'],
};

function assertKeys(obj: Record<string, string>, keys: string[], label: string) {
  const missing = keys.filter((k) => !obj[k]);
  if (missing.length) throw new BadRequestException(`${label} ausente(s): ${missing.join(', ')}`);
}

const statusSchema = z.object({ status: z.enum(['ACTIVE', 'INACTIVE']) });

@RequirePermission('integrations.manage')
@Controller()
export class IntegrationsController {
  constructor(
    private readonly db: DbService,
    private readonly secrets: SecretsService,
    private readonly audit: AuditService,
    private readonly queues: QueueService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get('integrations')
  async overview(@CurrentUser() u: TenantUser) {
    return this.db.tenant(u.tenantId, async (tx) => {
      const [integrations, adAccounts, mappings] = await Promise.all([
        tx.integrationConfig.findMany({ orderBy: { createdAt: 'asc' }, omit: { credentialsEnc: true } }),
        tx.adAccount.findMany({ orderBy: { createdAt: 'asc' }, omit: { credentialsEnc: true } }),
        tx.conversionMapping.findMany({ orderBy: { createdAt: 'asc' } }),
      ]);
      return { integrations, adAccounts, mappings };
    });
  }

  @Post('integrations')
  async create(@CurrentUser() u: TenantUser, @Body(zod(createIntegrationSchema)) body: z.infer<typeof createIntegrationSchema>) {
    assertKeys(body.config, REQUIRED_CONFIG[body.provider], 'Configuração');
    assertKeys(body.credentials, REQUIRED_CREDENTIALS[body.provider], 'Credencial');
    const row = await this.db.tenant(u.tenantId, async (tx) => {
      if (body.provider === 'GOOGLE_ADS_CONVERSIONS') {
        const acc = await tx.adAccount.findFirst({ where: { id: body.config.adAccountId, platform: 'GOOGLE_ADS' } });
        if (!acc) throw new BadRequestException('Conta Google Ads inválida');
      }
      return tx.integrationConfig.create({
        data: {
          tenantId: u.tenantId,
          provider: body.provider,
          name: body.name,
          configJson: body.config,
          credentialsEnc: Object.keys(body.credentials).length ? this.secrets.encryptJson(body.credentials) : null,
        },
        omit: { credentialsEnc: true },
      });
    });
    await this.audit.forUser(u, 'integration.created', 'integration_config', row.id, { provider: body.provider });
    return row;
  }

  @Patch('integrations/:id')
  async setStatus(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string, @Body(zod(statusSchema)) body: z.infer<typeof statusSchema>) {
    const row = await this.db.tenant(u.tenantId, async (tx) => {
      const found = await tx.integrationConfig.findFirst({ where: { id } });
      if (!found) throw new NotFoundException();
      return tx.integrationConfig.update({ where: { id }, data: { status: body.status }, omit: { credentialsEnc: true } });
    });
    await this.audit.forUser(u, 'integration.status', 'integration_config', id, body);
    return row;
  }

  @Delete('integrations/:id')
  async remove(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.db.tenant(u.tenantId, (tx) => tx.integrationConfig.deleteMany({ where: { id } }));
    await this.audit.forUser(u, 'integration.deleted', 'integration_config', id);
    return { ok: true };
  }

  @Post('integrations/mappings')
  async createMapping(@CurrentUser() u: TenantUser, @Body(zod(conversionMappingSchema)) body: z.infer<typeof conversionMappingSchema>) {
    try {
      const m = await this.db.tenant(u.tenantId, async (tx) => {
        const integration = await tx.integrationConfig.findFirst({ where: { id: body.integrationId } });
        if (!integration) throw new BadRequestException('Integração inválida');
        if (integration.provider === 'GOOGLE_ADS_CONVERSIONS' && !/^customers\/\d+\/conversionActions\/\d+$/.test(body.externalName)) {
          throw new BadRequestException('Use o resource name: customers/{id}/conversionActions/{id}');
        }
        return tx.conversionMapping.create({ data: { tenantId: u.tenantId, ...body } });
      });
      await this.audit.forUser(u, 'conversion_mapping.created', 'conversion_mapping', m.id, body);
      return m;
    } catch (err) {
      if (isUniqueViolation(err)) throw new BadRequestException('Este evento já está mapeado para esta integração');
      throw err;
    }
  }

  @Delete('integrations/mappings/:id')
  async deleteMapping(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.db.tenant(u.tenantId, (tx) => tx.conversionMapping.deleteMany({ where: { id } }));
    await this.audit.forUser(u, 'conversion_mapping.deleted', 'conversion_mapping', id);
    return { ok: true };
  }

  // ------------------------------------------------------- contas de anúncio
  @Post('ad-accounts')
  async createAdAccount(@CurrentUser() u: TenantUser, @Body(zod(createAdAccountSchema)) body: z.infer<typeof createAdAccountSchema>) {
    assertKeys(body.credentials, REQUIRED_CREDENTIALS[body.platform], 'Credencial');
    const externalAccountId = body.externalAccountId.replace(/^act_/, '').replace(/-/g, '');
    try {
      const acc = await this.db.tenant(u.tenantId, (tx) =>
        tx.adAccount.create({
          data: {
            tenantId: u.tenantId,
            platform: body.platform,
            externalAccountId,
            accountName: body.accountName,
            currency: body.currency,
            credentialsEnc: this.secrets.encryptJson(body.credentials),
          },
          omit: { credentialsEnc: true },
        }),
      );
      await this.audit.forUser(u, 'ad_account.created', 'ad_account', acc.id, { platform: body.platform, externalAccountId });
      await this.queues.add<AdSyncJob>(QUEUES.AD_SYNC, 'sync', { tenantId: u.tenantId, adAccountId: acc.id, days: 30 });
      return acc;
    } catch (err) {
      if (isUniqueViolation(err)) throw new BadRequestException('Conta de anúncios já cadastrada');
      throw err;
    }
  }

  /** Ações de conversão da conta Google Ads (para escolher no mapeamento, sem colar resource name). */
  @Get('ad-accounts/:id/conversion-actions')
  async conversionActions(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    const acc = await this.db.tenant(u.tenantId, (tx) => tx.adAccount.findFirst({ where: { id } }));
    if (!acc) throw new NotFoundException();
    if (acc.platform !== 'GOOGLE_ADS') throw new BadRequestException('Disponível apenas para contas Google Ads');
    try {
      const stored = this.secrets.decryptJson<StoredGoogleCredentials>(acc.credentialsEnc);
      const creds = resolveGoogleAdsCredentials(stored, googlePlatformAppFromEnv(this.env as unknown as Record<string, string | undefined>));
      return await listGoogleConversionActions(creds, acc.externalAccountId, this.env.GOOGLE_ADS_API_VERSION);
    } catch (err: any) {
      throw new BadGatewayException(`Google Ads: ${String(err?.message || err).slice(0, 300)}`);
    }
  }

  @Post('ad-accounts/:id/sync')
  @HttpCode(202)
  async sync(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    const acc = await this.db.tenant(u.tenantId, (tx) => tx.adAccount.findFirst({ where: { id } }));
    if (!acc) throw new NotFoundException();
    await this.queues.add<AdSyncJob>(QUEUES.AD_SYNC, 'sync', { tenantId: u.tenantId, adAccountId: id, days: 30 });
    return { queued: true };
  }

  @Delete('ad-accounts/:id')
  async removeAdAccount(@CurrentUser() u: TenantUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.db.tenant(u.tenantId, (tx) => tx.adAccount.deleteMany({ where: { id } }));
    await this.audit.forUser(u, 'ad_account.deleted', 'ad_account', id);
    return { ok: true };
  }
}
