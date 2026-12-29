import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import { brandingSchema, customDomainSchema } from '@lead/shared';
import type { z } from 'zod';
import type { TenantUser } from '../common/auth-user';
import { AuditService } from '../common/audit.service';
import { CustomDomainService, requestHost } from '../common/custom-domain.service';
import { DbService } from '../common/db.service';
import { CurrentUser, Public, RateLimit, RequirePermission, SuperAdminOnly } from '../common/decorators';
import { StorageService } from '../common/storage.service';
import { zod } from '../common/zod.pipe';

const MAX_LOGO_BYTES = 1024 * 1024;

/** Formato pelo conteúdo do arquivo (não confia no mimetype enviado). SVG não é aceito (pode conter script). */
function detectImage(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.length > 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}

/** Rotas públicas: marca do domínio acessado, verificação de roteamento e logo. */
@Public()
@Controller('branding')
export class BrandingPublicController {
  constructor(private readonly domains: CustomDomainService, private readonly db: DbService, private readonly storage: StorageService) {}

  /** Marca a exibir no login: a empresa do domínio próprio, ou a da plataforma (tenantId nulo). */
  @Get()
  @RateLimit({ limit: 120, windowSeconds: 60 })
  async current(@Req() req: Request) {
    const t = await this.domains.tenantForHost(requestHost(req));
    if (!t) return { tenantId: null, name: null, logoUrl: null, primaryColor: null };
    return { tenantId: t.id, name: t.name, logoUrl: t.logoUrl, primaryColor: t.brandPrimaryColor };
  }

  /** Usado pela própria plataforma para confirmar que o domínio já chega até aqui. */
  @Get('verify')
  @RateLimit({ limit: 30, windowSeconds: 60 })
  async verify(@Req() req: Request) {
    const token = await this.domains.verifyTokenForHost(requestHost(req));
    if (!token) throw new NotFoundException();
    return { token };
  }

  @Get('logo/:tenantId')
  async logo(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Res() res: Response) {
    const t = await this.db.system.tenant.findUnique({ where: { id: tenantId }, select: { logoKey: true } });
    if (!t?.logoKey || !this.storage.enabled) throw new NotFoundException();
    const obj = await this.storage.get(t.logoKey);
    res.setHeader('Content-Type', obj.contentType || 'application/octet-stream');
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    obj.stream.pipe(res);
  }
}

/** Marca e domínio próprio da empresa ativa. */
@Controller('tenant')
export class TenantBrandingController {
  constructor(
    private readonly db: DbService,
    private readonly domains: CustomDomainService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  @Get('branding')
  async get(@CurrentUser() u: TenantUser) {
    const t = await this.db.system.tenant.findUniqueOrThrow({
      where: { id: u.tenantId },
      select: { name: true, logoUrl: true, brandPrimaryColor: true },
    });
    return { name: t.name, logoUrl: t.logoUrl, primaryColor: t.brandPrimaryColor, domain: await this.domains.state(u.tenantId) };
  }

  @Patch('branding')
  @RequirePermission('tenant.manage')
  async update(@CurrentUser() u: TenantUser, @Body(zod(brandingSchema)) body: z.infer<typeof brandingSchema>) {
    const t = await this.db.system.tenant.update({ where: { id: u.tenantId }, data: { brandPrimaryColor: body.primaryColor }, select: { customDomain: true } });
    this.domains.invalidate(t.customDomain);
    await this.audit.forUser(u, 'tenant.branding_updated', 'tenant', u.tenantId, body);
    return this.get(u);
  }

  @Post('branding/logo')
  @RequirePermission('tenant.manage')
  @RateLimit({ limit: 10, windowSeconds: 300, key: 'user' })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_LOGO_BYTES } }))
  async uploadLogo(@CurrentUser() u: TenantUser, @UploadedFile() file?: Express.Multer.File) {
    if (!this.storage.enabled) throw new BadRequestException('Armazenamento de arquivos não configurado');
    if (!file) throw new BadRequestException('Arquivo ausente');
    const img = detectImage(file.buffer);
    if (!img) throw new BadRequestException('Envie uma imagem PNG, JPG ou WEBP de até 1 MB');
    const key = `${u.tenantId}/branding/logo-${randomBytes(8).toString('hex')}.${img.ext}`;
    await this.storage.put(key, file.buffer, img.mime);
    const prev = await this.db.system.tenant.findUniqueOrThrow({ where: { id: u.tenantId }, select: { logoKey: true, customDomain: true } });
    const logoUrl = `/api/v1/branding/logo/${u.tenantId}?v=${key.slice(-16, -img.ext.length - 1)}`;
    await this.db.system.tenant.update({ where: { id: u.tenantId }, data: { logoKey: key, logoUrl } });
    if (prev.logoKey) await this.storage.delete(prev.logoKey).catch(() => undefined);
    this.domains.invalidate(prev.customDomain);
    await this.audit.forUser(u, 'tenant.logo_updated', 'tenant', u.tenantId);
    return this.get(u);
  }

  @Delete('branding/logo')
  @RequirePermission('tenant.manage')
  async removeLogo(@CurrentUser() u: TenantUser) {
    const prev = await this.db.system.tenant.findUniqueOrThrow({ where: { id: u.tenantId }, select: { logoKey: true, customDomain: true } });
    await this.db.system.tenant.update({ where: { id: u.tenantId }, data: { logoKey: null, logoUrl: null } });
    if (prev.logoKey) await this.storage.delete(prev.logoKey).catch(() => undefined);
    this.domains.invalidate(prev.customDomain);
    await this.audit.forUser(u, 'tenant.logo_removed', 'tenant', u.tenantId);
    return this.get(u);
  }

  @Put('domain')
  @RequirePermission('tenant.manage')
  @RateLimit({ limit: 10, windowSeconds: 300, key: 'user' })
  async setDomain(@CurrentUser() u: TenantUser, @Body(zod(customDomainSchema)) body: z.infer<typeof customDomainSchema>) {
    const state = await this.domains.setDomain(u.tenantId, body.domain);
    await this.audit.forUser(u, 'tenant.custom_domain_set', 'tenant', u.tenantId, { domain: body.domain });
    return state;
  }

  @Post('domain/check')
  @HttpCode(200)
  @RequirePermission('tenant.manage')
  @RateLimit({ limit: 20, windowSeconds: 300, key: 'user' })
  check(@CurrentUser() u: TenantUser) {
    return this.domains.check(u.tenantId);
  }

  @Delete('domain')
  @RequirePermission('tenant.manage')
  async removeDomain(@CurrentUser() u: TenantUser) {
    await this.domains.removeDomain(u.tenantId);
    await this.audit.forUser(u, 'tenant.custom_domain_removed', 'tenant', u.tenantId);
    return this.domains.state(u.tenantId);
  }
}

/** Visão do Super Admin: domínios de todas as empresas e a lista para colar no Coolify. */
@SuperAdminOnly()
@Controller('custom-domains')
export class CustomDomainsAdminController {
  constructor(private readonly db: DbService, private readonly domains: CustomDomainService) {}

  @Get()
  async list() {
    const rows = await this.db.system.tenant.findMany({
      where: { customDomain: { not: null } },
      select: {
        id: true,
        name: true,
        customDomain: true,
        customDomainStatus: true,
        customDomainMessage: true,
        customDomainCheckedAt: true,
        customDomainActivatedAt: true,
      },
      orderBy: { name: 'asc' },
    });
    return { items: rows, coolifyDomains: await this.domains.coolifyDomains(), dns: { cnameTarget: this.domains.panelHost, ips: await this.domains.panelIps() } };
  }

  @Post(':tenantId/check')
  @HttpCode(200)
  check(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.domains.check(tenantId);
  }
}
