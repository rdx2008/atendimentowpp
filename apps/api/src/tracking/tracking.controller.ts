import { BadRequestException, Body, Controller, Get, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { paginationSchema, trackerBatchSchema } from '@lead/shared';
import { z } from 'zod';
import type { TenantUser } from '../common/auth-user';
import { DbService } from '../common/db.service';
import { CurrentUser, Public, RateLimit } from '../common/decorators';
import { zod } from '../common/zod.pipe';
import { TrackingService } from './tracking.service';

/** Rotas públicas do tracker (seção 10.2). CORS aberto; origem validada por site. */
@Controller('tracking')
export class TrackingPublicController {
  constructor(private readonly tracking: TrackingService) {}

  @Public()
  @Get('config')
  @RateLimit({ limit: 120, windowSeconds: 60 })
  async config(@Query('siteKey') siteKey: string, @Res({ passthrough: true }) res: Response) {
    if (!siteKey || siteKey.length > 64) throw new BadRequestException('siteKey obrigatório');
    res.setHeader('Cache-Control', 'public, max-age=300');
    return this.tracking.publicConfig(await this.tracking.resolveSite(siteKey));
  }

  /** Aceita JSON ou text/plain (navigator.sendBeacon evita preflight com text/plain). */
  @Public()
  @Post('events')
  @HttpCode(202)
  @RateLimit({ limit: 300, windowSeconds: 60 })
  async events(@Body() body: unknown, @Req() req: Request) {
    let parsed: unknown = body;
    if (typeof body === 'string') {
      try {
        parsed = JSON.parse(body);
      } catch {
        throw new BadRequestException('JSON inválido');
      }
    }
    const result = trackerBatchSchema.safeParse(parsed);
    if (!result.success) throw new BadRequestException({ message: 'Payload inválido', issues: result.error.issues.slice(0, 5) });
    return this.tracking.ingest(result.data, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      origin: req.headers.origin,
      referer: req.headers.referer,
    });
  }
}

const eventsQuery = paginationSchema.extend({
  websiteId: z.string().uuid().optional(),
  eventName: z.string().max(40).optional(),
  status: z.enum(['PENDING', 'PROCESSED', 'REJECTED', 'DUPLICATE']).optional(),
});

/** Consulta de eventos (GET /events). */
@Controller('events')
export class EventsController {
  constructor(private readonly db: DbService) {}

  @Get()
  async list(@CurrentUser() u: TenantUser, @Query(zod(eventsQuery)) q: z.infer<typeof eventsQuery>) {
    const where = {
      ...(q.websiteId ? { websiteId: q.websiteId } : {}),
      ...(q.eventName ? { eventName: q.eventName } : {}),
      ...(q.status ? { processingStatus: q.status } : {}),
    };
    return this.db.tenant(u.tenantId, async (tx) => {
      const [items, total] = await Promise.all([
        tx.trackingEvent.findMany({
          where,
          orderBy: { eventTimestamp: 'desc' },
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
          select: {
            id: true,
            websiteId: true,
            eventName: true,
            eventId: true,
            eventTimestamp: true,
            url: true,
            visitorId: true,
            sessionId: true,
            leadId: true,
            processingStatus: true,
            rejectionReason: true,
          },
        }),
        tx.trackingEvent.count({ where }),
      ]);
      return { items, total, page: q.page, pageSize: q.pageSize };
    });
  }
}
