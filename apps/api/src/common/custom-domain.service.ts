import { BadRequestException, ConflictException, Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isUniqueViolation } from '@lead/database';
import { randomToken } from '@lead/integrations';
import { ENV, Env } from '../config/env';
import { DbService } from './db.service';
import { RedisService } from './redis.service';

export interface HostTenant {
  id: string;
  name: string;
  logoUrl: string | null;
  brandPrimaryColor: string | null;
}

const CACHE_MS = 60_000;
const RECHECK_EVERY_MS = 5 * 60_000;

/** Primeiro valor de um header possivelmente repetido/lista, sem porta, em minúsculas. */
export function normalizeHost(raw: string | string[] | undefined | null): string | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (!v) return null;
  const first = v.split(',')[0].trim().toLowerCase();
  const host = first.startsWith('[') ? first.slice(0, first.indexOf(']') + 1) : first.replace(/:\d+$/, '');
  return host.replace(/\.$/, '') || null;
}

/** Host original da requisição: X-Forwarded-Host (Traefik → proxy do painel) ou Host. */
export function requestHost(req: { headers: Record<string, string | string[] | undefined> }): string | null {
  return normalizeHost(req.headers['x-forwarded-host']) ?? normalizeHost(req.headers.host);
}

function isPrivateIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const v = ip.toLowerCase();
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:127.') || v.startsWith('::ffff:10.') || v.startsWith('::ffff:192.168.');
}

/**
 * Domínio próprio (opcional) do painel por empresa.
 * - Resolve a empresa pelo host acessado (somente domínios ATIVOS).
 * - Verifica DNS e, principalmente, se https://<domínio>/api/v1/branding/verify chega a esta
 *   plataforma devolvendo o token da empresa (prova de que o Coolify já roteia o domínio).
 * - Libera o domínio como origem do Socket.IO/CORS.
 */
@Injectable()
export class CustomDomainService implements OnModuleInit, OnModuleDestroy {
  /** Acesso estático para callbacks de CORS avaliados fora da injeção de dependência. */
  static instance: CustomDomainService | null = null;

  private readonly logger = new Logger('CustomDomain');
  private readonly cache = new Map<string, { tenant: HostTenant | null; exp: number }>();
  private readonly staticOrigins: Set<string>;
  private readonly platformHosts: Set<string>;
  private panelIpsCache: { ips: string[]; exp: number } | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: DbService,
    private readonly redis: RedisService,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.staticOrigins = new Set([env.APP_URL, ...(env.CORS_EXTRA_ORIGINS?.split(',').map((s) => s.trim()).filter(Boolean) || [])]);
    this.platformHosts = new Set([new URL(env.APP_URL).hostname, new URL(env.API_PUBLIC_URL).hostname]);
  }

  onModuleInit() {
    CustomDomainService.instance = this;
    if (this.env.NODE_ENV !== 'test') {
      this.timer = setInterval(() => void this.recheckPending().catch((e) => this.logger.warn(e?.message)), RECHECK_EVERY_MS);
      this.timer.unref();
    }
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  get panelHost() {
    return new URL(this.env.APP_URL).hostname;
  }

  isPlatformHost(host: string) {
    return this.platformHosts.has(host);
  }

  /** Empresa dona do host, se for um domínio próprio ATIVO. */
  async tenantForHost(host: string | null | undefined): Promise<HostTenant | null> {
    if (!host || this.platformHosts.has(host)) return null;
    const hit = this.cache.get(host);
    if (hit && hit.exp > Date.now()) return hit.tenant;
    const tenant = await this.db.system.tenant.findFirst({
      where: { customDomain: host, customDomainStatus: 'ACTIVE', status: 'ACTIVE' },
      select: { id: true, name: true, logoUrl: true, brandPrimaryColor: true },
    });
    this.cache.set(host, { tenant, exp: Date.now() + CACHE_MS });
    return tenant;
  }

  invalidate(host?: string | null) {
    if (host) this.cache.delete(host);
    else this.cache.clear();
  }

  /** Origens aceitas pelo CORS/Socket.IO: painel principal + domínios próprios ativos. */
  async isAllowedOrigin(origin: string | undefined): Promise<boolean> {
    if (!origin || this.staticOrigins.has(origin)) return true;
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      return false;
    }
    const httpAllowed = this.env.APP_URL.startsWith('http://');
    if (url.protocol !== 'https:' && !(httpAllowed && url.protocol === 'http:')) return false;
    if (url.port && url.port !== '443' && url.port !== '80') return false;
    return !!(await this.tenantForHost(url.hostname));
  }

  /** Token de verificação do domínio (qualquer status), para /branding/verify. */
  async verifyTokenForHost(host: string | null): Promise<string | null> {
    if (!host || this.platformHosts.has(host)) return null;
    const t = await this.db.system.tenant.findUnique({ where: { customDomain: host }, select: { customDomainToken: true } });
    return t?.customDomainToken ?? null;
  }

  async panelIps(): Promise<string[]> {
    if (this.panelIpsCache && this.panelIpsCache.exp > Date.now()) return this.panelIpsCache.ips;
    let ips: string[] = [];
    try {
      ips = (await lookup(this.panelHost, { all: true })).map((a) => a.address);
    } catch {
      /* painel sem DNS público (ex.: localhost) */
    }
    this.panelIpsCache = { ips, exp: Date.now() + 5 * 60_000 };
    return ips;
  }

  // ------------------------------------------------------------- cadastro
  async setDomain(tenantId: string, domain: string) {
    if (this.platformHosts.has(domain)) throw new BadRequestException('Este é o endereço da própria plataforma');
    const current = await this.db.system.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { customDomain: true } });
    if (current.customDomain === domain) return this.check(tenantId);
    try {
      await this.db.system.tenant.update({
        where: { id: tenantId },
        data: {
          customDomain: domain,
          customDomainStatus: 'PENDING_DNS',
          customDomainToken: randomToken(24),
          customDomainMessage: null,
          customDomainCheckedAt: null,
          customDomainActivatedAt: null,
        },
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Este domínio já está em uso por outra empresa');
      throw err;
    }
    this.invalidate(current.customDomain);
    this.invalidate(domain);
    return this.check(tenantId);
  }

  async removeDomain(tenantId: string) {
    const t = await this.db.system.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { customDomain: true } });
    await this.db.system.tenant.update({
      where: { id: tenantId },
      data: {
        customDomain: null,
        customDomainStatus: null,
        customDomainToken: null,
        customDomainMessage: null,
        customDomainCheckedAt: null,
        customDomainActivatedAt: null,
      },
    });
    this.invalidate(t.customDomain);
  }

  /** Verifica DNS e roteamento HTTPS e atualiza o status do domínio. */
  async check(tenantId: string) {
    const t = await this.db.system.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { customDomain: true, customDomainToken: true, customDomainStatus: true, customDomainActivatedAt: true },
    });
    if (!t.customDomain || !t.customDomainToken) return this.state(tenantId);
    const domain = t.customDomain;

    const panelIps = await this.panelIps();
    let ips: string[] = [];
    let dnsError: string | null = null;
    try {
      ips = (await lookup(domain, { all: true })).map((a) => a.address);
    } catch (err: any) {
      dnsError = err?.code === 'ENOTFOUND' || err?.code === 'ENODATA' ? 'registro não encontrado' : String(err?.code || err?.message || err);
    }

    // Só acessa o domínio informado se ele não apontar para a rede interna (evita SSRF).
    const sameAsPanel = ips.length > 0 && ips.every((ip) => panelIps.includes(ip));
    const reachable = ips.length > 0 && (sameAsPanel || !ips.some(isPrivateIp));
    const routed = reachable ? await this.verifyHttps(domain, t.customDomainToken) : false;

    let status: 'PENDING_DNS' | 'PENDING_ACTIVATION' | 'ACTIVE' = 'PENDING_DNS';
    let message: string | null;
    if (routed) {
      status = 'ACTIVE';
      message = null;
    } else if (dnsError) {
      message = `O domínio ainda não aponta para o servidor (${dnsError}). Crie um registro CNAME para ${this.panelHost}${panelIps.length ? ` ou A para ${panelIps.join(', ')}` : ''}.`;
    } else if (panelIps.length && !ips.some((ip) => panelIps.includes(ip))) {
      message = `O domínio aponta para ${ips.join(', ')}, mas o servidor está em ${panelIps.join(', ')}. Ajuste o DNS (CNAME para ${this.panelHost}).`;
      // Com proxy (ex.: Cloudflare) o IP difere, mas o roteamento pode estar correto: mantém pendente.
    } else {
      status = 'PENDING_ACTIVATION';
      message = 'DNS correto. Falta o administrador da plataforma ativar o domínio no servidor (Coolify). A verificação é refeita automaticamente.';
    }

    // Domínio já ativo não é desativado por uma falha pontual: só registra o aviso.
    if (t.customDomainStatus === 'ACTIVE' && status !== 'ACTIVE') {
      await this.db.system.tenant.update({
        where: { id: tenantId },
        data: { customDomainCheckedAt: new Date(), customDomainMessage: `Última verificação falhou: ${message}` },
      });
      return this.state(tenantId);
    }

    await this.db.system.tenant.update({
      where: { id: tenantId },
      data: {
        customDomainStatus: status,
        customDomainMessage: message,
        customDomainCheckedAt: new Date(),
        ...(status === 'ACTIVE' && !t.customDomainActivatedAt ? { customDomainActivatedAt: new Date() } : {}),
      },
    });
    if (status === 'ACTIVE') this.invalidate(domain);
    return this.state(tenantId);
  }

  private async verifyHttps(domain: string, token: string): Promise<boolean> {
    try {
      const res = await fetch(`https://${domain}/api/v1/branding/verify`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
        headers: { accept: 'application/json' },
      });
      if (!res.ok) return false;
      const body = (await res.json().catch(() => null)) as { token?: string } | null;
      return body?.token === token;
    } catch {
      return false;
    }
  }

  async state(tenantId: string) {
    const t = await this.db.system.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: {
        customDomain: true,
        customDomainStatus: true,
        customDomainMessage: true,
        customDomainCheckedAt: true,
        customDomainActivatedAt: true,
      },
    });
    return {
      domain: t.customDomain,
      status: t.customDomainStatus,
      message: t.customDomainMessage,
      checkedAt: t.customDomainCheckedAt,
      activatedAt: t.customDomainActivatedAt,
      dns: { cnameTarget: this.panelHost, ips: await this.panelIps() },
    };
  }

  /** Lista para o campo Domains do serviço `web` no Coolify. */
  async coolifyDomains(): Promise<string> {
    const rows = await this.db.system.tenant.findMany({
      where: { customDomain: { not: null }, customDomainStatus: { in: ['PENDING_ACTIVATION', 'ACTIVE', 'PENDING_DNS'] } },
      select: { customDomain: true },
      orderBy: { createdAt: 'asc' },
    });
    return [this.env.APP_URL, ...rows.map((r) => `https://${r.customDomain}`)].join(',');
  }

  /** Revisão periódica dos domínios pendentes (uma réplica por vez, via trava no Redis). */
  async recheckPending() {
    const lock = await this.redis.client.set('lock:custom-domain-recheck', '1', 'EX', 240, 'NX');
    if (!lock) return;
    const cutoff = new Date(Date.now() - RECHECK_EVERY_MS + 10_000);
    const dayAgo = new Date(Date.now() - 24 * 3600_000);
    const rows = await this.db.system.tenant.findMany({
      where: {
        customDomain: { not: null },
        OR: [
          { customDomainStatus: { in: ['PENDING_DNS', 'PENDING_ACTIVATION', 'ERROR'] }, OR: [{ customDomainCheckedAt: null }, { customDomainCheckedAt: { lt: cutoff } }] },
          { customDomainStatus: 'ACTIVE', OR: [{ customDomainCheckedAt: null }, { customDomainCheckedAt: { lt: dayAgo } }] },
        ],
      },
      select: { id: true },
      take: 25,
    });
    for (const r of rows) await this.check(r.id).catch((e) => this.logger.warn(`Falha ao verificar domínio ${r.id}: ${e?.message}`));
  }
}
