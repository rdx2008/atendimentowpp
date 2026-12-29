'use client';

import * as React from 'react';
import useSWR from 'swr';
import {
  BadgeDollarSign,
  CircleDollarSign,
  FileText,
  MessageSquare,
  Percent,
  Target,
  TrendingUp,
  UserCheck,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { DateRangePicker, type DateRange } from '@/components/date-range';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, EmptyState, PageHeader, PageLoader, Segmented, Table, TBody, TD, TH, THead, TR } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { formatMoney, formatNumber, formatPercent, formatRatio, lastNDays } from '@/lib/format';
import { ATTRIBUTION_LABELS, PLATFORM_LABELS } from '@/lib/labels';
import { qs } from '@/lib/utils';

interface Dashboard {
  period: { from: string; to: string; timezone: string; currency: string; leadDefinition: string };
  totals: {
    leads: number;
    messagesReceived: number;
    qualified: number;
    quotes: number;
    sales: number;
    conversionRate: number | null;
    spend: number;
    cpl: number | null;
    costPerSale: number | null;
    revenue: number;
    roas: number | null;
  };
  campaigns: {
    campaign: string;
    source: string;
    platform: string | null;
    leads: number;
    sales: number;
    revenue: number;
    spend: number | null;
    cpl: number | null;
    costPerSale: number | null;
    roas: number | null;
  }[];
  unmatchedSpend: { campaign: string; platform: string; spend: number }[];
  attributionQuality: { status: string; total: number }[];
}

function Kpi({ label, value, icon: Icon, hint }: { label: string; value: string; icon: LucideIcon; hint?: string }) {
  return (
    <Card className="p-4">
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</p>
        <Icon className="h-4 w-4 text-primary" />
      </div>
      <p className="mt-2 text-2xl font-semibold tracking-tight">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
    </Card>
  );
}

export default function DashboardPage() {
  const [range, setRange] = React.useState<DateRange>(() => lastNDays(30));
  const [leadDefinition, setLeadDefinition] = React.useState<'created' | 'conversation_started'>('created');
  const { data, error, isLoading } = useSWR<Dashboard>(`/reports/dashboard${qs({ ...range, leadDefinition })}`, { keepPreviousData: true });
  const cur = data?.period.currency || 'BRL';
  const t = data?.totals;
  const qualityTotal = (data?.attributionQuality || []).reduce((a, b) => a + b.total, 0);

  return (
    <div>
      <PageHeader
        title="Dashboard"
        description="Visão geral de leads, vendas e retorno sobre investimento."
        actions={
          <>
            <Segmented
              value={leadDefinition}
              onChange={setLeadDefinition}
              options={[
                { value: 'created', label: 'Lead criado' },
                { value: 'conversation_started', label: 'Conversa iniciada' },
              ]}
            />
            <DateRangePicker value={range} onChange={setRange} />
          </>
        }
      />

      {error && <Alert tone="danger" className="mb-4">{errorMessage(error)}</Alert>}
      {isLoading && !data && <PageLoader />}

      {t && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-6">
            <Kpi label="Leads" value={formatNumber(t.leads)} icon={Users} />
            <Kpi label="Mensagens recebidas" value={formatNumber(t.messagesReceived)} icon={MessageSquare} />
            <Kpi label="Qualificados" value={formatNumber(t.qualified)} icon={UserCheck} />
            <Kpi label="Orçamentos" value={formatNumber(t.quotes)} icon={FileText} />
            <Kpi label="Vendas" value={formatNumber(t.sales)} icon={Target} />
            <Kpi label="Taxa de conversão" value={formatPercent(t.conversionRate)} icon={Percent} hint="Vendas ÷ leads" />
            <Kpi label="Investimento" value={formatMoney(t.spend, cur)} icon={Wallet} />
            <Kpi label="CPL" value={formatMoney(t.cpl, cur)} icon={CircleDollarSign} hint="Custo por lead" />
            <Kpi label="Custo por venda" value={formatMoney(t.costPerSale, cur)} icon={BadgeDollarSign} />
            <Kpi label="Receita" value={formatMoney(t.revenue, cur)} icon={TrendingUp} />
            <Kpi label="ROAS" value={formatRatio(t.roas)} icon={TrendingUp} hint="Receita ÷ investimento" />
          </div>

          <div className="mt-6 grid gap-6 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHeader>
                <CardTitle>Desempenho por campanha</CardTitle>
              </CardHeader>
              {data.campaigns.length === 0 ? (
                <EmptyState title="Sem leads no período" description="Os leads atribuídos a campanhas aparecerão aqui." />
              ) : (
                <Table>
                  <THead>
                    <tr>
                      <TH>Campanha</TH>
                      <TH>Origem</TH>
                      <TH className="text-right">Leads</TH>
                      <TH className="text-right">Vendas</TH>
                      <TH className="text-right">Receita</TH>
                      <TH className="text-right">Investimento</TH>
                      <TH className="text-right">CPL</TH>
                      <TH className="text-right">Custo/venda</TH>
                      <TH className="text-right">ROAS</TH>
                    </tr>
                  </THead>
                  <TBody>
                    {data.campaigns.map((c, i) => (
                      <TR key={`${c.campaign}-${c.source}-${i}`}>
                        <TD className="max-w-[240px] truncate font-medium" title={c.campaign}>
                          {c.campaign}
                        </TD>
                        <TD className="text-muted-foreground">
                          {c.source}
                          {c.platform && <Badge className="ml-2">{PLATFORM_LABELS[c.platform] ?? c.platform}</Badge>}
                        </TD>
                        <TD className="text-right">{formatNumber(c.leads)}</TD>
                        <TD className="text-right">{formatNumber(c.sales)}</TD>
                        <TD className="text-right">{formatMoney(c.revenue, cur)}</TD>
                        <TD className="text-right">{formatMoney(c.spend, cur)}</TD>
                        <TD className="text-right">{formatMoney(c.cpl, cur)}</TD>
                        <TD className="text-right">{formatMoney(c.costPerSale, cur)}</TD>
                        <TD className="text-right">{formatRatio(c.roas)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              )}
            </Card>

            <div className="flex flex-col gap-6">
              <Card>
                <CardHeader>
                  <CardTitle>Qualidade da atribuição</CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                  {qualityTotal === 0 && <p className="text-sm text-muted-foreground">Sem leads no período.</p>}
                  {(['CONFIRMED', 'PARTIAL', 'UNKNOWN'] as const).map((s) => {
                    const total = data.attributionQuality.find((a) => a.status === s)?.total ?? 0;
                    const pct = qualityTotal ? (total / qualityTotal) * 100 : 0;
                    const color = s === 'CONFIRMED' ? 'bg-emerald-500' : s === 'PARTIAL' ? 'bg-amber-500' : 'bg-slate-400';
                    return (
                      <div key={s}>
                        <div className="flex justify-between text-sm">
                          <span>{ATTRIBUTION_LABELS[s].label}</span>
                          <span className="text-muted-foreground">
                            {formatNumber(total)} · {pct.toFixed(0)}%
                          </span>
                        </div>
                        <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted">
                          <div className={`h-full ${color}`} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <div>
                    <CardTitle>Investimento sem correspondência</CardTitle>
                    <p className="mt-1 text-xs text-muted-foreground">Campanhas com gasto sem leads atribuídos (verifique as UTMs).</p>
                  </div>
                </CardHeader>
                <CardContent>
                  {data.unmatchedSpend.length === 0 ? (
                    <p className="text-sm text-muted-foreground">Todo o investimento foi associado a leads.</p>
                  ) : (
                    <ul className="divide-y divide-border">
                      {data.unmatchedSpend.map((u, i) => (
                        <li key={`${u.campaign}-${i}`} className="flex items-center justify-between gap-2 py-2 text-sm">
                          <div className="min-w-0">
                            <p className="truncate font-medium" title={u.campaign}>
                              {u.campaign}
                            </p>
                            <p className="text-xs text-muted-foreground">{PLATFORM_LABELS[u.platform] ?? u.platform}</p>
                          </div>
                          <span className="font-medium whitespace-nowrap">{formatMoney(u.spend, cur)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
          <p className="mt-4 text-xs text-muted-foreground">Período interpretado no fuso {data.period.timezone}.</p>
        </>
      )}
    </div>
  );
}
