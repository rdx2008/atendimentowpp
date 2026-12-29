import { LEAD_STATUS_LABELS, type LeadStatus } from '@lead/shared';
import { Badge } from '@/components/ui/badge';
import { ATTRIBUTION_LABELS, CONNECTION_LABELS, LEAD_STATUS_TONES } from '@/lib/labels';

export function LeadStatusBadge({ status }: { status: LeadStatus | string }) {
  return <Badge tone={LEAD_STATUS_TONES[status] ?? 'neutral'}>{LEAD_STATUS_LABELS[status as LeadStatus] ?? status}</Badge>;
}

export function AttributionBadge({ status }: { status: string | null | undefined }) {
  const s = ATTRIBUTION_LABELS[status || 'UNKNOWN'] ?? ATTRIBUTION_LABELS.UNKNOWN;
  return <Badge tone={s.tone}>Atribuição {s.label.toLowerCase()}</Badge>;
}

export function ConnectionBadge({ status }: { status: string }) {
  const s = CONNECTION_LABELS[status] ?? { label: status, tone: 'neutral' as const };
  return <Badge tone={s.tone}>{s.label}</Badge>;
}
