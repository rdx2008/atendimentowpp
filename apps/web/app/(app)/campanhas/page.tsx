'use client';

import * as React from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { Megaphone } from 'lucide-react';
import { DateRangePicker, type DateRange } from '@/components/date-range';
import { Alert, Badge, Card, EmptyState, PageHeader, Table, TableMessage, TBody, TD, TH, THead, TR } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney, formatNumber, formatPercent, lastNDays } from '@/lib/format';
import { PLATFORM_LABELS } from '@/lib/labels';
import { qs } from '@/lib/utils';

interface CampaignRow {
  id: string;
  name: string;
  status: string | null;
  objective: string | null;
  external_campaign_id: string;
  platform: 'GOOGLE_ADS' | 'META_ADS';
  account_name: string | null;
  spend: number;
  impressions: number;
  clicks: number;
  synced_at: string | null;
}

export default function CampanhasPage() {
  const { can } = useAuth();
  const [range, setRange] = React.useState<DateRange>(() => lastNDays(30));
  const { data, error, isLoading } = useSWR<CampaignRow[]>(`/campaigns${qs(range)}`, { keepPreviousData: true });
  const totals = (data || []).reduce((a, r) => ({ spend: a.spend + r.spend, clicks: a.clicks + r.clicks, impressions: a.impressions + r.impressions }), { spend: 0, clicks: 0, impressions: 0 });

  return (
    <div>
      <PageHeader title="Campanhas" description="Investimento e desempenho sincronizados das contas de anúncio." actions={<DateRangePicker value={range} onChange={setRange} />} />
      {error && <Alert tone="danger" className="mb-4">{errorMessage(error)}</Alert>}
      <Card>
        <Table>
          <THead>
            <tr>
              <TH>Campanha</TH>
              <TH>Plataforma</TH>
              <TH>Status</TH>
              <TH className="text-right">Investimento</TH>
              <TH className="text-right">Impressões</TH>
              <TH className="text-right">Cliques</TH>
              <TH className="text-right">CTR</TH>
              <TH className="text-right">CPC</TH>
              <TH>Sincronizado</TH>
            </tr>
          </THead>
          <TBody>
            {isLoading && !data && <TableMessage colSpan={9}>Carregando...</TableMessage>}
            {data?.length === 0 && (
              <tr>
                <td colSpan={9}>
                  <EmptyState
                    icon={Megaphone}
                    title="Nenhuma campanha sincronizada"
                    description="Conecte uma conta do Google Ads ou Meta Ads para importar o investimento."
                    action={
                      can('integrations.manage') && (
                        <Link href="/integracoes?tab=ads" className="text-sm font-medium text-primary hover:underline">
                          Conectar conta de anúncios
                        </Link>
                      )
                    }
                  />
                </td>
              </tr>
            )}
            {data?.map((c) => (
              <TR key={c.id}>
                <TD className="max-w-[280px]">
                  <p className="truncate font-medium" title={c.name}>
                    {c.name}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {c.account_name ? `${c.account_name} · ` : ''}ID {c.external_campaign_id}
                  </p>
                </TD>
                <TD>
                  <Badge tone={c.platform === 'GOOGLE_ADS' ? 'info' : 'purple'}>{PLATFORM_LABELS[c.platform] ?? c.platform}</Badge>
                </TD>
                <TD className="text-muted-foreground">{c.status || '—'}</TD>
                <TD className="text-right whitespace-nowrap">{formatMoney(c.spend)}</TD>
                <TD className="text-right">{formatNumber(c.impressions)}</TD>
                <TD className="text-right">{formatNumber(c.clicks)}</TD>
                <TD className="text-right">{c.impressions ? formatPercent((c.clicks / c.impressions) * 100) : '—'}</TD>
                <TD className="text-right whitespace-nowrap">{c.clicks ? formatMoney(c.spend / c.clicks) : '—'}</TD>
                <TD className="whitespace-nowrap text-muted-foreground">{formatDateTime(c.synced_at)}</TD>
              </TR>
            ))}
            {data && data.length > 0 && (
              <tr className="bg-muted/50 font-semibold">
                <TD>Total</TD>
                <TD />
                <TD />
                <TD className="text-right whitespace-nowrap">{formatMoney(totals.spend)}</TD>
                <TD className="text-right">{formatNumber(totals.impressions)}</TD>
                <TD className="text-right">{formatNumber(totals.clicks)}</TD>
                <TD className="text-right">{totals.impressions ? formatPercent((totals.clicks / totals.impressions) * 100) : '—'}</TD>
                <TD className="text-right whitespace-nowrap">{totals.clicks ? formatMoney(totals.spend / totals.clicks) : '—'}</TD>
                <TD />
              </tr>
            )}
          </TBody>
        </Table>
      </Card>
    </div>
  );
}
