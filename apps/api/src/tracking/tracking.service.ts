import { ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { QUEUES, queueJobId, TrackerBatch, TrackingEventJob } from '@lead/shared';
import { DbService } from '../common/db.service';
import { LimitsService } from '../common/limits.service';
import { QueueService } from '../common/queue.service';
import { RedisService } from '../common/redis.service';

export const siteCacheKey = (siteKey: string) => `site:${siteKey}`;

export interface CachedSite {
  tenantId: string;
  websiteId: string;
  domain: string;
  allowedDomains: string[];
  active: boolean;
  trackingEnabled: boolean;
  consentMode: 'DISABLED' | 'OPTIONAL' | 'REQUIRED';
  waRefEnabled: boolean;
  waRefTemplate: string;
  maxEventsPerMonth: number;
}

function hostMatches(host: string, domain: string) {
  const h = host.toLowerCase().replace(/^www\./, '');
  const d = domain.toLowerCase().replace(/^www\./, '');
  return h === d || h.endsWith(`.${d}`);
}

@Injectable()
export class TrackingService {
  constructor(
    private readonly db: DbService,
    private readonly redis: RedisService,
    private readonly queues: QueueService,
    private readonly limits: LimitsService,
  ) {}

  async resolveSite(siteKey: string): Promise<CachedSite> {
    const cached = await this.redis.getJson<CachedSite>(siteCacheKey(siteKey));
    if (cached) return cached;
    const site = await this.db.system.website.findUnique({ where: { siteKey }, include: { config: true } });
    if (!site || site.deletedAt) throw new NotFoundException('Site não encontrado');
    const tenant = await this.db.system.tenant.findUnique({ where: { id: site.tenantId }, select: { status: true } });
    const limits = await this.limits.limitsFor(site.tenantId);
    const value: CachedSite = {
      tenantId: site.tenantId,
      websiteId: site.id,
      domain: site.domain,
      allowedDomains: site.allowedDomains,
      active: site.status === 'ACTIVE' && tenant?.status === 'ACTIVE',
      trackingEnabled: site.config?.trackingEnabled ?? true,
      consentMode: site.config?.consentMode ?? 'OPTIONAL',
      waRefEnabled: site.config?.waRefEnabled ?? true,
      waRefTemplate: site.config?.waRefTemplate ?? '(ref: {code})',
      maxEventsPerMonth: limits.maxEventsPerMonth,
    };
    await this.redis.setJson(siteCacheKey(siteKey), value, 300);
    return value;
  }

  publicConfig(site: CachedSite) {
    return {
      enabled: site.active && site.trackingEnabled,
      consentMode: site.consentMode,
      waRef: { enabled: site.waRefEnabled, template: site.waRefTemplate },
    };
  }

  /** O header Origin precisa pertencer ao domínio do site (ou à lista permitida). */
  assertOrigin(site: CachedSite, origin?: string, referer?: string) {
    const raw = origin && origin !== 'null' ? origin : referer;
    if (!raw) throw new ForbiddenException('Origem ausente');
    let host: string;
    try {
      host = new URL(raw).hostname;
    } catch {
      throw new ForbiddenException('Origem inválida');
    }
    const ok = [site.domain, ...site.allowedDomains].some((d) => hostMatches(host, d));
    if (!ok) throw new ForbiddenException('Origem não autorizada para este site');
  }

  async ingest(batch: TrackerBatch, meta: { ip?: string; userAgent?: string; origin?: string; referer?: string }) {
    const site = await this.resolveSite(batch.siteKey);
    if (!site.active || !site.trackingEnabled) return { accepted: 0, reason: 'disabled' };
    this.assertOrigin(site, meta.origin, meta.referer);

    let events = batch.events;
    if (site.consentMode === 'REQUIRED') events = events.filter((e) => e.consent === 'granted');
    if (!events.length) return { accepted: 0, reason: 'consent' };

    // Limite mensal de eventos do plano (contador em Redis; consolidado pelo worker em usage_records).
    const period = new Date().toISOString().slice(0, 7);
    const usageKey = `usage:events:${site.tenantId}:${period}`;
    const total = await this.redis.client.incrby(usageKey, events.length);
    if (total === events.length) await this.redis.client.expire(usageKey, 40 * 86400);
    if (total > site.maxEventsPerMonth) {
      throw new HttpException({ message: 'Limite mensal de eventos atingido' }, HttpStatus.TOO_MANY_REQUESTS);
    }

    const receivedAt = new Date().toISOString();
    await this.queues.addBulk<TrackingEventJob>(
      QUEUES.TRACKING_EVENTS,
      events.map((event) => ({
        name: event.eventName,
        data: { tenantId: site.tenantId, websiteId: site.websiteId, ip: meta.ip, userAgent: meta.userAgent?.slice(0, 300), receivedAt, event },
        // jobId determinístico: deduplicação já na fila.
        opts: { jobId: queueJobId('ev', site.tenantId, event.eventId), attempts: 3 },
      })),
    );
    return { accepted: events.length };
  }
}
