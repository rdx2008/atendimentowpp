'use client';

import * as React from 'react';
import Link from 'next/link';
import useSWR, { useSWRConfig } from 'swr';
import { formatPhone, LEAD_STATUS_LABELS, LEAD_STATUSES, REALTIME_EVENTS, type LeadStatus } from '@lead/shared';
import { errorMessage } from '@/lib/api';
import { useAuth, useRealtime } from '@/lib/auth';
import { formatDate, formatMoney } from '@/lib/format';
import type { Lead, Paged } from '@/lib/types';
import { cn } from '@/lib/utils';
import { StatusChangeDialog } from '@/components/leads/status-change-dialog';
import { AttributionBadge } from '@/components/status';
import { TagList } from '@/components/tags/tag-badge';
import { Alert, PageHeader, Spinner } from '@/components/ui';
import { useToast } from '@/components/ui/toast';

interface FunnelRow {
  status: LeadStatus;
  count: number;
  estimatedValue: string | number | null;
  saleValue: string | number | null;
}

const COLUMN_COLORS: Record<LeadStatus, string> = {
  NEW: 'border-t-sky-400',
  IN_PROGRESS: 'border-t-teal-500',
  QUALIFIED: 'border-t-violet-500',
  QUOTE_SENT: 'border-t-amber-500',
  WON: 'border-t-emerald-500',
  LOST: 'border-t-red-400',
};

function Column({ status, summary, onMove, writable }: { status: LeadStatus; summary?: FunnelRow; onMove: (l: Lead, s: LeadStatus) => void; writable: boolean }) {
  const { data, isLoading } = useSWR<Paged<Lead>>(`/leads?status=${status}&pageSize=50`);
  const sum = status === 'WON' ? summary?.saleValue : summary?.estimatedValue;
  return (
    <div className={cn('flex w-[280px] shrink-0 flex-col rounded-lg border border-t-4 border-border bg-muted/40', COLUMN_COLORS[status])}>
      <div className="border-b border-border px-3 py-2.5">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold">{LEAD_STATUS_LABELS[status]}</p>
          <span className="rounded-full bg-surface px-2 text-xs font-medium text-muted-foreground ring-1 ring-border">{summary?.count ?? 0}</span>
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">{formatMoney(sum ?? 0)}</p>
      </div>
      <div className="flex max-h-[calc(100vh-15rem)] min-h-[120px] flex-col gap-2 overflow-y-auto p-2">
        {isLoading && <Spinner className="mx-auto my-4 h-4 w-4 text-muted-foreground" />}
        {data?.items.length === 0 && <p className="py-6 text-center text-xs text-muted-foreground">Nenhum lead</p>}
        {data?.items.map((l) => (
          <div key={l.id} className="rounded-md border border-border bg-surface p-3 text-sm shadow-sm">
            <Link href={`/leads/${l.id}`} className="block truncate font-medium hover:text-primary">
              {l.contact?.name || formatPhone(l.contact?.phone) || 'Sem nome'}
            </Link>
            <p className="truncate text-xs text-muted-foreground">{formatPhone(l.contact?.phone)}</p>
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-xs font-medium">{formatMoney(l.status === 'WON' ? l.saleValue : l.estimatedValue, l.currency)}</span>
              <span className="text-[11px] text-muted-foreground">{formatDate(l.createdAt)}</span>
            </div>
            <div className="mt-2">
              <AttributionBadge status={l.attributionStatus} />
            </div>
            <TagList tags={l.tags} max={4} size="xs" className="mt-2" />
            {writable && (
              <select
                aria-label="Mover lead"
                className="mt-2 h-7 w-full rounded border border-border bg-surface px-1 text-xs"
                value={l.status}
                onChange={(e) => onMove(l, e.target.value as LeadStatus)}
              >
                {LEAD_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s === l.status ? `Etapa: ${LEAD_STATUS_LABELS[s]}` : `Mover para ${LEAD_STATUS_LABELS[s]}`}
                  </option>
                ))}
              </select>
            )}
          </div>
        ))}
        {data && data.total > data.items.length && (
          <Link href={`/leads?status=${status}`} className="py-1 text-center text-xs text-primary hover:underline">
            + {data.total - data.items.length} lead(s)
          </Link>
        )}
      </div>
    </div>
  );
}

export default function FunilPage() {
  const { can } = useAuth();
  const toast = useToast();
  const { mutate } = useSWRConfig();
  const { data: funnel, error } = useSWR<FunnelRow[]>('/leads/funnel');
  const [moving, setMoving] = React.useState<{ lead: Lead; target: LeadStatus } | null>(null);

  const refreshAll = React.useCallback(() => {
    void mutate((k) => typeof k === 'string' && k.startsWith('/leads'));
  }, [mutate]);
  useRealtime<Partial<Lead> & { id?: string }>(REALTIME_EVENTS.LEAD_UPDATED, (p) => {
    // Evento parcial (só etiquetas): mescla nos cartões sem recarregar as colunas.
    const partial = !!p?.id && Object.keys(p).every((k) => k === 'id' || k === 'tags');
    if (!partial) return refreshAll();
    void mutate(
      (k) => typeof k === 'string' && k.startsWith('/leads?status='),
      (prev?: Paged<Lead>) => (prev ? { ...prev, items: prev.items.map((l) => (l.id === p.id ? { ...l, ...p } : l)) } : prev),
      { revalidate: false },
    );
  });

  const byStatus = new Map((funnel || []).map((r) => [r.status, r]));
  const total = (funnel || []).reduce((a, b) => a + b.count, 0);

  return (
    <div>
      <PageHeader title="Funil de vendas" description={`${total.toLocaleString('pt-BR')} lead(s) no funil. Use o seletor do cartão para mover entre etapas.`} />
      {error && <Alert tone="danger" className="mb-4">{errorMessage(error)}</Alert>}
      <div className="flex gap-3 overflow-x-auto pb-4">
        {LEAD_STATUSES.map((s) => (
          <Column key={s} status={s} summary={byStatus.get(s)} writable={can('leads.write')} onMove={(lead, target) => target !== lead.status && setMoving({ lead, target })} />
        ))}
      </div>
      <StatusChangeDialog
        lead={moving?.lead ?? null}
        target={moving?.target ?? null}
        onClose={() => setMoving(null)}
        onDone={() => {
          toast.success('Lead movido');
          refreshAll();
        }}
      />
    </div>
  );
}
