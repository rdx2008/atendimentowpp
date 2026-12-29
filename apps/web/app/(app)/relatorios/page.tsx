'use client';

import * as React from 'react';
import useSWR from 'swr';
import { DateRangePicker, type DateRange } from '@/components/date-range';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, PageHeader, PageLoader, Table, TableMessage, TBody, TD, TH, THead, TR } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { formatDuration, formatMoney, formatNumber, formatPercent, lastNDays } from '@/lib/format';
import { DELIVERY_STATE_LABELS, INTERNAL_EVENT_LABELS, PLATFORM_LABELS } from '@/lib/labels';
import type { Member } from '@/lib/types';
import { qs } from '@/lib/utils';

interface Attendance {
  openConversations: number;
  awaitingReply: number;
  unassignedLeads: number;
  avgFirstResponseSeconds: number | null;
  avgHandlingSeconds: number | null;
  perAgent: { userId: string | null; leads: number; sales: number }[];
  perAccount: { accountId: string; name: string; conversations: number }[];
}

interface ConversionRow {
  eventName: string;
  platform: string | null;
  deliveryStatus: string | null;
  total: number;
  value: number;
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="p-4">
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</p>
      <p className="mt-1 text-2xl font-semibold">{value}</p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </Card>
  );
}

export default function RelatoriosPage() {
  const [range, setRange] = React.useState<DateRange>(() => lastNDays(30));
  const { data: att, error: attErr } = useSWR<Attendance>(`/reports/attendance${qs(range)}`, { keepPreviousData: true });
  const { data: conv, error: convErr } = useSWR<ConversionRow[]>(`/reports/conversions${qs(range)}`, { keepPreviousData: true });
  const { data: members } = useSWR<Member[]>('/members');
  const names = React.useMemo(() => new Map((members || []).map((m) => [m.userId, m.name])), [members]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Relatórios" description="Desempenho do atendimento e envio de conversões." actions={<DateRangePicker value={range} onChange={setRange} />} />

      <section className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold">Atendimento</h2>
        {attErr && <Alert tone="danger">{errorMessage(attErr)}</Alert>}
        {!att && !attErr && <PageLoader />}
        {att && (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
              <Stat label="Conversas abertas" value={formatNumber(att.openConversations)} hint="Agora" />
              <Stat label="Aguardando resposta" value={formatNumber(att.awaitingReply)} hint="Agora" />
              <Stat label="Leads sem responsável" value={formatNumber(att.unassignedLeads)} hint="Agora" />
              <Stat label="1ª resposta (média)" value={formatDuration(att.avgFirstResponseSeconds)} hint="No período" />
              <Stat label="Tempo de atendimento" value={formatDuration(att.avgHandlingSeconds)} hint="Até o encerramento" />
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle>Por atendente</CardTitle>
                </CardHeader>
                <Table>
                  <THead>
                    <tr>
                      <TH>Atendente</TH>
                      <TH className="text-right">Leads</TH>
                      <TH className="text-right">Vendas</TH>
                      <TH className="text-right">Conversão</TH>
                    </tr>
                  </THead>
                  <TBody>
                    {att.perAgent.length === 0 && <TableMessage colSpan={4}>Sem dados no período.</TableMessage>}
                    {att.perAgent.map((p) => (
                      <TR key={p.userId ?? 'none'}>
                        <TD>{p.userId ? names.get(p.userId) ?? 'Usuário removido' : <span className="text-muted-foreground">Sem responsável</span>}</TD>
                        <TD className="text-right">{formatNumber(p.leads)}</TD>
                        <TD className="text-right">{formatNumber(p.sales)}</TD>
                        <TD className="text-right">{p.leads ? formatPercent((p.sales / p.leads) * 100) : '—'}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Por número de WhatsApp</CardTitle>
                </CardHeader>
                <CardContent>
                  {att.perAccount.length === 0 && <p className="text-sm text-muted-foreground">Sem conversas no período.</p>}
                  <ul className="flex flex-col gap-3">
                    {att.perAccount.map((a) => {
                      const max = Math.max(...att.perAccount.map((x) => x.conversations), 1);
                      return (
                        <li key={a.accountId}>
                          <div className="flex justify-between text-sm">
                            <span>{a.name}</span>
                            <span className="font-medium">{formatNumber(a.conversations)}</span>
                          </div>
                          <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted">
                            <div className="h-full bg-primary" style={{ width: `${(a.conversations / max) * 100}%` }} />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </CardContent>
              </Card>
            </div>
          </>
        )}
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold">Conversões</h2>
        {convErr && <Alert tone="danger">{errorMessage(convErr)}</Alert>}
        <Card>
          <Table>
            <THead>
              <tr>
                <TH>Evento</TH>
                <TH>Destino</TH>
                <TH>Status do envio</TH>
                <TH className="text-right">Quantidade</TH>
                <TH className="text-right">Valor</TH>
              </tr>
            </THead>
            <TBody>
              {!conv && !convErr && <TableMessage colSpan={5}>Carregando...</TableMessage>}
              {conv?.length === 0 && <TableMessage colSpan={5}>Nenhuma conversão no período.</TableMessage>}
              {conv?.map((r, i) => (
                <TR key={`${r.eventName}-${r.platform}-${r.deliveryStatus}-${i}`}>
                  <TD className="font-medium">{INTERNAL_EVENT_LABELS[r.eventName] ?? r.eventName}</TD>
                  <TD>{r.platform ? PLATFORM_LABELS[r.platform] ?? r.platform : <span className="text-muted-foreground">Sem destino</span>}</TD>
                  <TD>{r.deliveryStatus ? <Badge tone={DELIVERY_STATE_LABELS[r.deliveryStatus]?.tone}>{DELIVERY_STATE_LABELS[r.deliveryStatus]?.label ?? r.deliveryStatus}</Badge> : '—'}</TD>
                  <TD className="text-right">{formatNumber(r.total)}</TD>
                  <TD className="text-right">{r.value ? formatMoney(r.value) : '—'}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
      </section>
    </div>
  );
}
