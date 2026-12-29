import { ForbiddenException, Injectable } from '@nestjs/common';
import { DEFAULT_PLAN_LIMITS, PlanLimits } from '@lead/database';
import { DbService } from './db.service';

/** Limites por plano (seção 15). Cobrança desativada; limites já aplicados. */
@Injectable()
export class LimitsService {
  constructor(private readonly db: DbService) {}

  async limitsFor(tenantId: string): Promise<PlanLimits> {
    const t = await this.db.system.tenant.findUnique({ where: { id: tenantId }, include: { plan: true } });
    return {
      ...DEFAULT_PLAN_LIMITS,
      ...((t?.plan?.limits as Partial<PlanLimits>) || {}),
      ...((t?.limitOverrides as Partial<PlanLimits>) || {}),
    };
  }

  async usage(tenantId: string) {
    const period = new Date().toISOString().slice(0, 7);
    const [websites, whatsappAccounts, users, events] = await Promise.all([
      this.db.system.website.count({ where: { tenantId, deletedAt: null } }),
      this.db.system.whatsAppAccount.count({ where: { tenantId, deletedAt: null } }),
      this.db.system.tenantUser.count({ where: { tenantId, status: 'ACTIVE' } }),
      this.db.system.usageRecord.findUnique({ where: { tenantId_metric_period: { tenantId, metric: 'tracking_events', period } } }),
    ]);
    return { websites, whatsappAccounts, users, eventsThisMonth: Number(events?.value ?? 0), period };
  }

  async assert(tenantId: string, resource: 'websites' | 'whatsappAccounts' | 'users') {
    const [limits, usage] = await Promise.all([this.limitsFor(tenantId), this.usage(tenantId)]);
    const map = {
      websites: [usage.websites, limits.maxWebsites],
      whatsappAccounts: [usage.whatsappAccounts, limits.maxWhatsappAccounts],
      users: [usage.users, limits.maxUsers],
    } as const;
    const [current, max] = map[resource];
    if (current >= max) {
      throw new ForbiddenException({ message: `Limite do plano atingido (${max})`, code: 'PLAN_LIMIT', resource });
    }
  }
}
