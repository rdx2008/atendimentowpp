'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import useSWR from 'swr';
import { ArrowLeft, MessageSquare } from 'lucide-react';
import { formatPhone, LEAD_STATUS_LABELS, LEAD_STATUSES, quoteSchema, REALTIME_EVENTS, type LeadStatus } from '@lead/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth, useRealtime } from '@/lib/auth';
import { formatDateTime, formatMoney } from '@/lib/format';
import { ATTRIBUTION_TYPE_LABELS, ATTRIBUTION_LABELS, CONVERSATION_STATUS_LABELS, DELIVERY_STATE_LABELS, INTERNAL_EVENT_LABELS, PLATFORM_LABELS } from '@/lib/labels';
import type { Attribution, LeadDetail, Member } from '@/lib/types';
import { AttributionBadge, LeadStatusBadge } from '@/components/status';
import { StatusChangeDialog } from '@/components/leads/status-change-dialog';
import { TagList } from '@/components/tags/tag-badge';
import { TagPicker } from '@/components/tags/tag-picker';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Field,
  Input,
  PageLoader,
  Select,
  Table,
  TableMessage,
  TBody,
  TD,
  TH,
  THead,
  TR,
  Textarea,
} from '@/components/ui';
import { useToast } from '@/components/ui/toast';

function Info({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm break-words">{children || '—'}</dd>
    </div>
  );
}

function clickIds(a: Attribution) {
  const ids: [string, string | null | undefined][] = [
    ['gclid', a.gclid],
    ['gbraid', a.gbraid],
    ['wbraid', a.wbraid],
    ['fbclid', a.fbclid],
    ['fbc', a.fbc],
    ['fbp', a.fbp],
    ['ga', a.gaClientId],
    ['ctwa', a.ctwaClid],
  ];
  return ids.filter(([, v]) => !!v);
}

export default function LeadDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params.id;
  const { can } = useAuth();
  const toast = useToast();
  const { data: lead, error, mutate } = useSWR<LeadDetail>(`/leads/${id}`);
  const { data: members } = useSWR<Member[]>('/members');
  const names = React.useMemo(() => new Map((members || []).map((m) => [m.userId, m.name])), [members]);
  const [target, setTarget] = React.useState<LeadStatus | null>(null);
  const [estimated, setEstimated] = React.useState('');
  const [note, setNote] = React.useState('');
  const [quote, setQuote] = React.useState({ amount: '', description: '', markSent: true });
  const [quoteErr, setQuoteErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const writable = can('leads.write');

  useRealtime<Partial<LeadDetail> & { id?: string }>(REALTIME_EVENTS.LEAD_UPDATED, (l) => {
    if (l?.id !== id) return;
    // Evento parcial (ex.: só etiquetas): mescla os campos sem perder o restante do lead.
    const partial = Object.keys(l).every((k) => k === 'id' || k === 'tags');
    if (partial) void mutate((prev) => (prev ? { ...prev, ...l } : prev), { revalidate: false });
    else void mutate();
  });

  React.useEffect(() => {
    if (lead) setEstimated(lead.estimatedValue != null ? String(lead.estimatedValue) : '');
  }, [lead?.estimatedValue]); // eslint-disable-line react-hooks/exhaustive-deps

  async function patch(name: string, body: Record<string, unknown>, ok = 'Lead atualizado') {
    setBusy(name);
    try {
      await api.patch(`/leads/${id}`, body);
      await mutate();
      toast.success(ok);
    } catch (err) {
      toast.error('Não foi possível salvar', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function addNote() {
    if (!note.trim()) return;
    setBusy('note');
    try {
      await api.post(`/leads/${id}/notes`, { content: note.trim() });
      setNote('');
      await mutate();
    } catch (err) {
      toast.error('Erro ao salvar anotação', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function addQuote() {
    const parsed = quoteSchema.safeParse({ amount: quote.amount.trim(), description: quote.description.trim() || undefined, markSent: quote.markSent });
    if (!parsed.success) {
      setQuoteErr(parsed.error.issues[0]?.message ?? 'Dados inválidos');
      return;
    }
    setQuoteErr(null);
    setBusy('quote');
    try {
      await api.post(`/leads/${id}/quotes`, { amount: quote.amount.trim(), description: quote.description.trim() || undefined, markSent: quote.markSent });
      setQuote({ amount: '', description: '', markSent: true });
      await mutate();
      toast.success('Orçamento registrado');
    } catch (err) {
      setQuoteErr(err instanceof ApiError ? errorMessage(err) : 'Erro ao salvar');
    } finally {
      setBusy(null);
    }
  }

  if (error) return <Alert tone="danger">{errorMessage(error)}</Alert>;
  if (!lead) return <PageLoader />;

  const c = lead.contact;
  const closed = lead.status === 'WON' || lead.status === 'LOST';

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link href="/leads" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Leads
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{c?.name || formatPhone(c?.phone) || 'Lead'}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <LeadStatusBadge status={lead.status} />
              <AttributionBadge status={lead.attributionStatus} />
              <span className="text-xs text-muted-foreground">Criado em {formatDateTime(lead.createdAt)}</span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <TagList tags={lead.tags} empty={!writable ? <span className="text-xs text-muted-foreground">Sem etiquetas</span> : undefined} />
              {writable && (
                <TagPicker
                  leadId={lead.id}
                  value={lead.tags ?? []}
                  className="h-7 px-2"
                  onSaved={(tags) => void mutate((prev) => (prev ? { ...prev, tags } : prev), { revalidate: false })}
                />
              )}
            </div>
          </div>
          {writable && (
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">Mover para</span>
              <Select value={lead.status} onChange={(e) => setTarget(e.target.value as LeadStatus)} className="w-[200px]" aria-label="Status do lead">
                {LEAD_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {LEAD_STATUS_LABELS[s]}
                  </option>
                ))}
              </Select>
            </div>
          )}
        </div>
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="flex flex-col gap-6 xl:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>Contato e negócio</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid gap-4 sm:grid-cols-3">
                <Info label="Nome">{c?.name}</Info>
                <Info label="Telefone">{formatPhone(c?.phone)}</Info>
                <Info label="E-mail">{c?.email}</Info>
                <Info label="Empresa">{c?.companyName}</Info>
                <Info label="Origem declarada">{lead.declaredSource}</Info>
                <Info label="Qualificação">
                  {writable ? (
                    <Select
                      className="h-8"
                      value={lead.qualificationStatus}
                      disabled={busy === 'qual'}
                      onChange={(e) => void patch('qual', { qualificationStatus: e.target.value })}
                    >
                      <option value="PENDING">Pendente</option>
                      <option value="QUALIFIED">Qualificado</option>
                      <option value="DISQUALIFIED">Desqualificado</option>
                    </Select>
                  ) : (
                    lead.qualificationStatus
                  )}
                </Info>
                <Info label="Responsável">
                  {writable ? (
                    <Select
                      className="h-8"
                      value={lead.assignedUserId ?? ''}
                      disabled={busy === 'assign'}
                      onChange={(e) => void patch('assign', { assignedUserId: e.target.value || null })}
                    >
                      <option value="">Sem responsável</option>
                      {members
                        ?.filter((m) => m.status === 'ACTIVE')
                        .map((m) => (
                          <option key={m.userId} value={m.userId}>
                            {m.name}
                          </option>
                        ))}
                    </Select>
                  ) : lead.assignedUserId ? (
                    names.get(lead.assignedUserId)
                  ) : null}
                </Info>
                <Info label="Valor estimado">
                  {writable && !closed ? (
                    <div className="flex gap-1">
                      <Input className="h-8" inputMode="decimal" value={estimated} onChange={(e) => setEstimated(e.target.value)} placeholder="0,00" />
                      <Button
                        size="sm"
                        variant="outline"
                        loading={busy === 'est'}
                        disabled={estimated === (lead.estimatedValue != null ? String(lead.estimatedValue) : '')}
                        onClick={() => void patch('est', { estimatedValue: estimated.trim() || null })}
                      >
                        Salvar
                      </Button>
                    </div>
                  ) : (
                    formatMoney(lead.estimatedValue, lead.currency)
                  )}
                </Info>
                {lead.status === 'WON' && <Info label="Valor da venda">{formatMoney(lead.saleValue, lead.currency)}</Info>}
                {lead.status === 'LOST' && <Info label="Motivo da perda">{lead.lostReason}</Info>}
                {lead.closedAt && <Info label="Encerrado em">{formatDateTime(lead.closedAt)}</Info>}
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Atribuição</CardTitle>
              <Badge tone={ATTRIBUTION_LABELS[lead.attributionStatus]?.tone}>{ATTRIBUTION_LABELS[lead.attributionStatus]?.label}</Badge>
            </CardHeader>
            <Table>
              <THead>
                <tr>
                  <TH>Tipo</TH>
                  <TH>Confiança</TH>
                  <TH>Origem / mídia</TH>
                  <TH>Campanha</TH>
                  <TH>Click IDs</TH>
                  <TH>Capturado</TH>
                </tr>
              </THead>
              <TBody>
                {lead.attributions.length === 0 && <TableMessage colSpan={6}>Nenhum registro de atribuição.</TableMessage>}
                {lead.attributions.map((a) => (
                  <TR key={a.id}>
                    <TD className="whitespace-nowrap">{ATTRIBUTION_TYPE_LABELS[a.attributionType] ?? a.attributionType}</TD>
                    <TD>
                      <Badge tone={ATTRIBUTION_LABELS[a.confidence]?.tone}>{ATTRIBUTION_LABELS[a.confidence]?.label ?? a.confidence}</Badge>
                    </TD>
                    <TD>{[a.source, a.medium].filter(Boolean).join(' / ') || '—'}</TD>
                    <TD className="max-w-[220px]">
                      <p className="truncate" title={a.campaign ?? ''}>
                        {a.campaign || '—'}
                      </p>
                      {(a.content || a.keyword || a.adGroup) && (
                        <p className="truncate text-xs text-muted-foreground">{[a.adGroup, a.content, a.keyword].filter(Boolean).join(' · ')}</p>
                      )}
                      {a.landingPage && (
                        <p className="truncate text-xs text-muted-foreground" title={a.landingPage}>
                          {a.landingPage}
                        </p>
                      )}
                    </TD>
                    <TD>
                      <div className="flex max-w-[220px] flex-wrap gap-1">
                        {clickIds(a).length === 0
                          ? '—'
                          : clickIds(a).map(([k, v]) => (
                              <Badge key={k} title={String(v)}>
                                {k}
                              </Badge>
                            ))}
                      </div>
                    </TD>
                    <TD className="whitespace-nowrap text-muted-foreground">{formatDateTime(a.capturedAt)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Conversões enviadas</CardTitle>
            </CardHeader>
            <Table>
              <THead>
                <tr>
                  <TH>Evento</TH>
                  <TH>Valor</TH>
                  <TH>Ocorrido</TH>
                  <TH>Entregas</TH>
                </tr>
              </THead>
              <TBody>
                {lead.conversions.length === 0 && <TableMessage colSpan={4}>Nenhuma conversão registrada.</TableMessage>}
                {lead.conversions.map((ev) => (
                  <TR key={ev.id}>
                    <TD className="font-medium">{INTERNAL_EVENT_LABELS[ev.eventName] ?? ev.eventName}</TD>
                    <TD>{ev.conversionValue != null ? formatMoney(ev.conversionValue, ev.currency) : '—'}</TD>
                    <TD className="whitespace-nowrap text-muted-foreground">{formatDateTime(ev.occurredAt)}</TD>
                    <TD>
                      <div className="flex flex-wrap gap-1">
                        {ev.deliveries.length === 0 && <span className="text-xs text-muted-foreground">Sem destino configurado</span>}
                        {ev.deliveries.map((d) => (
                          <Badge key={d.id} tone={DELIVERY_STATE_LABELS[d.deliveryStatus]?.tone} title={d.skipReason ?? undefined}>
                            {PLATFORM_LABELS[d.platform] ?? d.platform}: {DELIVERY_STATE_LABELS[d.deliveryStatus]?.label ?? d.deliveryStatus}
                          </Badge>
                        ))}
                      </div>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </Card>
        </div>

        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Conversas</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {lead.conversations.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma conversa com este contato.</p>}
              {lead.conversations.map((cv) => (
                <Link key={cv.id} href={`/atendimento?c=${cv.id}`} className="flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm hover:bg-muted">
                  <MessageSquare className="h-4 w-4 text-primary" />
                  <span className="flex-1">{cv.lastMessageAt ? formatDateTime(cv.lastMessageAt) : 'Sem mensagens'}</span>
                  <Badge tone={CONVERSATION_STATUS_LABELS[cv.status]?.tone}>{CONVERSATION_STATUS_LABELS[cv.status]?.label}</Badge>
                </Link>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Orçamentos</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {writable && !closed && (
                <div className="flex flex-col gap-2 rounded-md bg-muted/50 p-3">
                  <Field label="Valor (R$)">
                    <Input inputMode="decimal" value={quote.amount} onChange={(e) => setQuote((q) => ({ ...q, amount: e.target.value }))} placeholder="0,00" />
                  </Field>
                  <Field label="Descrição">
                    <Textarea rows={2} value={quote.description} onChange={(e) => setQuote((q) => ({ ...q, description: e.target.value }))} />
                  </Field>
                  <Checkbox label="Marcar como enviado (move o lead para “Orçamento enviado”)" checked={quote.markSent} onChange={(e) => setQuote((q) => ({ ...q, markSent: e.target.checked }))} />
                  {quoteErr && <p className="text-xs text-danger">{quoteErr}</p>}
                  <Button size="sm" className="self-end" loading={busy === 'quote'} onClick={() => void addQuote()} disabled={!quote.amount.trim()}>
                    Registrar orçamento
                  </Button>
                </div>
              )}
              {lead.quotes.length === 0 && <p className="text-sm text-muted-foreground">Nenhum orçamento.</p>}
              {lead.quotes.map((q) => (
                <div key={q.id} className="rounded-md border border-border px-3 py-2 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="font-medium">{formatMoney(q.amount, q.currency)}</span>
                    <Badge tone={q.status === 'SENT' ? 'info' : q.status === 'ACCEPTED' ? 'success' : q.status === 'REJECTED' ? 'danger' : 'neutral'}>
                      {{ DRAFT: 'Rascunho', SENT: 'Enviado', ACCEPTED: 'Aceito', REJECTED: 'Recusado' }[q.status] ?? q.status}
                    </Badge>
                  </div>
                  {q.description && <p className="mt-1 text-muted-foreground">{q.description}</p>}
                  <p className="mt-1 text-xs text-muted-foreground">{formatDateTime(q.sentAt || q.createdAt)}</p>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Anotações</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {writable && (
                <div className="flex flex-col gap-2">
                  <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Escreva uma anotação interna..." />
                  <Button size="sm" className="self-end" loading={busy === 'note'} disabled={!note.trim()} onClick={() => void addNote()}>
                    Adicionar
                  </Button>
                </div>
              )}
              {lead.notes.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma anotação.</p>}
              {lead.notes.map((n) => (
                <div key={n.id} className="rounded-md bg-muted/50 px-3 py-2 text-sm">
                  <p className="whitespace-pre-wrap">{n.content}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {n.userId ? names.get(n.userId) ?? 'Usuário' : 'Sistema'} · {formatDateTime(n.createdAt)}
                  </p>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Histórico de status</CardTitle>
            </CardHeader>
            <CardContent>
              <ol className="relative flex flex-col gap-3 border-l border-border pl-4">
                {lead.statusHistory.map((h) => (
                  <li key={h.id} className="text-sm">
                    <span className="absolute -left-1.5 mt-1.5 h-3 w-3 rounded-full border-2 border-surface bg-primary" />
                    <p>
                      {h.previousStatus ? `${LEAD_STATUS_LABELS[h.previousStatus]} → ` : ''}
                      <strong>{LEAD_STATUS_LABELS[h.newStatus]}</strong>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatDateTime(h.changedAt)}
                      {h.changedBy ? ` · ${names.get(h.changedBy) ?? 'Usuário'}` : ' · Automático'}
                    </p>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </div>
      </div>

      <StatusChangeDialog
        lead={target && target !== lead.status ? lead : null}
        target={target && target !== lead.status ? target : null}
        onClose={() => setTarget(null)}
        onDone={() => {
          toast.success('Status atualizado');
          void mutate();
        }}
      />
    </div>
  );
}
