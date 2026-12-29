import type { Job } from 'bullmq';
import { classifyTouch, isDirectTouch, isValidJourneyCode, JOURNEY_TTL_DAYS, normalizePhone, TrackingEventJob } from '@lead/shared';
import type { WorkerContext } from '../context';

const MAX_PAST_MS = 7 * 86400000;
const MAX_FUTURE_MS = 10 * 60000;

function hostOf(url?: string) {
  try {
    return url ? new URL(url).hostname : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Processa eventos do tracker: deduplica, registra visitante/sessão (sem sobrescrever
 * o primeiro toque) e cria o código de jornada em cliques no WhatsApp.
 * Usa INSERT ... ON CONFLICT para ser seguro com processamento concorrente.
 */
export async function processTrackingEvent(ctx: WorkerContext, job: Job<TrackingEventJob>) {
  const { tenantId, websiteId, event: e, userAgent } = job.data;
  const now = Date.now();
  const ts = new Date(Math.min(e.ts, now));
  const ownHost = hostOf(e.url);
  const touch = classifyTouch({ ...(e.touch || {}), referrer: e.referrer || e.touch?.referrer, landingPage: e.touch?.landingPage || e.url }, ownHost);

  let rejection: string | null = null;
  if (e.ts > now + MAX_FUTURE_MS) rejection = 'timestamp no futuro';
  else if (e.ts < now - MAX_PAST_MS) rejection = 'evento antigo demais';

  const result = await ctx.tenant(tenantId, async (tx) => {
    const inserted = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO tracking_events (id, tenant_id, website_id, visitor_id, session_id, event_name, event_id, event_timestamp, received_at, url, payload_json, processing_status, rejection_reason)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, ${websiteId}::uuid, ${e.visitorId}, ${e.sessionId}, ${e.eventName}, ${e.eventId}, ${ts},
              ${new Date(job.data.receivedAt)}, ${e.url?.slice(0, 2000) ?? null}, ${JSON.stringify(e)}::jsonb,
              ${rejection ? 'REJECTED' : 'PROCESSED'}::"EventProcessingStatus", ${rejection})
      ON CONFLICT (tenant_id, event_id) DO NOTHING
      RETURNING id`;

    if (!inserted.length) {
      // Duplicado: guarda evidência para o painel de qualidade (seção 8.3).
      await tx.$executeRaw`
        INSERT INTO tracking_events (id, tenant_id, website_id, visitor_id, session_id, event_name, event_id, event_timestamp, url, payload_json, processing_status, rejection_reason)
        VALUES (gen_random_uuid(), ${tenantId}::uuid, ${websiteId}::uuid, ${e.visitorId}, ${e.sessionId}, ${e.eventName},
                ${`${e.eventId}#dup:${job.id}`}, ${ts}, ${e.url?.slice(0, 2000) ?? null}, '{}'::jsonb, 'DUPLICATE'::"EventProcessingStatus", 'event_id repetido')
        ON CONFLICT (tenant_id, event_id) DO NOTHING`;
      return 'duplicate';
    }
    if (rejection) return 'rejected';

    const consent = e.consent === 'granted' ? 'GRANTED' : e.consent === 'denied' ? 'DENIED' : 'UNKNOWN';
    const firstTouch = e.firstTouch ? classifyTouch(e.firstTouch, ownHost) : touch;

    // Visitante: first_touch gravado apenas na criação (nunca sobrescrito).
    await tx.$executeRaw`
      INSERT INTO tracking_visitors (id, tenant_id, website_id, visitor_id, first_seen_at, last_seen_at, consent_status, first_touch)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, ${websiteId}::uuid, ${e.visitorId}, ${ts}, ${ts}, ${consent}::"ConsentStatus", ${JSON.stringify(firstTouch)}::jsonb)
      ON CONFLICT (tenant_id, website_id, visitor_id) DO UPDATE
        SET last_seen_at = GREATEST(tracking_visitors.last_seen_at, EXCLUDED.last_seen_at),
            consent_status = CASE WHEN EXCLUDED.consent_status = 'UNKNOWN' THEN tracking_visitors.consent_status ELSE EXCLUDED.consent_status END`;

    // Sessão: dados de origem gravados na criação; depois só estende o fim.
    await tx.$executeRaw`
      INSERT INTO tracking_sessions (id, tenant_id, website_id, visitor_id, session_id, landing_page, referrer, source, medium, campaign, content, term,
                                     gclid, gbraid, wbraid, fbclid, fbp, fbc, ga_client_id, user_agent, started_at, ended_at)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, ${websiteId}::uuid, ${e.visitorId}, ${e.sessionId}, ${touch.landingPage ?? null}, ${touch.referrer ?? null},
              ${touch.source ?? null}, ${touch.medium ?? null}, ${touch.campaign ?? null}, ${touch.content ?? null}, ${touch.term ?? null},
              ${touch.gclid ?? null}, ${touch.gbraid ?? null}, ${touch.wbraid ?? null}, ${touch.fbclid ?? null},
              ${e.ids?.fbp ?? null}, ${e.ids?.fbc ?? null}, ${e.ids?.gaClientId ?? null}, ${userAgent ?? null}, ${ts}, ${ts})
      ON CONFLICT (tenant_id, session_id) DO UPDATE
        SET ended_at = GREATEST(tracking_sessions.ended_at, EXCLUDED.ended_at),
            fbp = COALESCE(tracking_sessions.fbp, EXCLUDED.fbp),
            fbc = COALESCE(tracking_sessions.fbc, EXCLUDED.fbc),
            ga_client_id = COALESCE(tracking_sessions.ga_client_id, EXCLUDED.ga_client_id)`;

    if (e.eventName === 'whatsapp_click' && isValidJourneyCode(e.journeyCode)) {
      const session = await tx.trackingSession.findUnique({ where: { tenantId_sessionId: { tenantId, sessionId: e.sessionId } } });
      const visitor = await tx.trackingVisitor.findUnique({ where: { tenantId_websiteId_visitorId: { tenantId, websiteId, visitorId: e.visitorId } } });
      const sessionTouch = session
        ? {
            source: session.source,
            medium: session.medium,
            campaign: session.campaign,
            content: session.content,
            term: session.term,
            gclid: session.gclid,
            gbraid: session.gbraid,
            wbraid: session.wbraid,
            fbclid: session.fbclid,
            landingPage: session.landingPage,
            referrer: session.referrer,
            capturedAt: session.startedAt.toISOString(),
          }
        : touch;
      const lastTouch = e.lastTouch && !isDirectTouch(classifyTouch(e.lastTouch, ownHost)) ? classifyTouch(e.lastTouch, ownHost) : !isDirectTouch(sessionTouch as any) ? sessionTouch : null;
      await tx.$executeRaw`
        INSERT INTO journey_tokens (id, tenant_id, website_id, code, visitor_id, session_id, tracking_event_id, target_phone, landing_page,
                                    first_touch, last_touch, session_touch, browser_ids, created_at, expires_at)
        VALUES (gen_random_uuid(), ${tenantId}::uuid, ${websiteId}::uuid, ${e.journeyCode!.toUpperCase()}, ${e.visitorId}, ${e.sessionId}, ${e.eventId},
                ${e.targetPhone ? normalizePhone(e.targetPhone) : null}, ${session?.landingPage ?? touch.landingPage ?? null},
                ${JSON.stringify(visitor?.firstTouch ?? firstTouch)}::jsonb, ${lastTouch ? JSON.stringify(lastTouch) : null}::jsonb,
                ${JSON.stringify(sessionTouch)}::jsonb, ${JSON.stringify(e.ids || {})}::jsonb, now(), ${new Date(now + JOURNEY_TTL_DAYS * 86400000)})
        ON CONFLICT (tenant_id, code) DO NOTHING`;
    }

    await tx.website.updateMany({
      where: { id: websiteId, OR: [{ lastEventAt: null }, { lastEventAt: { lt: new Date(now - 60000) } }] },
      data: { lastEventAt: new Date() },
    });
    return 'processed';
  });

  return { result };
}
