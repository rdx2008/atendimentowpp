'use client';

import * as React from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { Contact as ContactIcon, Download, Search, ShieldAlert } from 'lucide-react';
import { formatPhone } from '@lead/shared';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { CONVERSATION_STATUS_LABELS } from '@/lib/labels';
import type { Contact, Conversation, Lead, Paged } from '@/lib/types';
import { downloadJson, qs } from '@/lib/utils';
import { LeadStatusBadge } from '@/components/status';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Input,
  PageHeader,
  PageLoader,
  Pagination,
  Table,
  TableMessage,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '@/components/ui';
import { useToast } from '@/components/ui/toast';

interface ContactDetail extends Contact {
  identities: { id: string; type: string; value: string }[];
  leads: Lead[];
  conversations: Conversation[];
}

const IDENTITY_LABELS: Record<string, string> = { PHONE: 'Telefone', WA_ID: 'WhatsApp ID', WA_LID: 'WhatsApp LID', EMAIL: 'E-mail' };

function ContactDrawer({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const { data, error, mutate } = useSWR<ContactDetail>(id ? `/contacts/${id}` : null);
  const [exporting, setExporting] = React.useState(false);
  const [anonOpen, setAnonOpen] = React.useState(false);
  const [anonBusy, setAnonBusy] = React.useState(false);
  const lgpd = can('data.export');

  async function doExport() {
    if (!id) return;
    setExporting(true);
    try {
      const json = await api.get(`/contacts/${id}/export`);
      downloadJson(json, `contato-${id}-${new Date().toISOString().slice(0, 10)}.json`);
      toast.success('Exportação concluída', 'O arquivo JSON foi baixado. A solicitação foi registrada na auditoria.');
    } catch (err) {
      toast.error('Falha na exportação', errorMessage(err));
    } finally {
      setExporting(false);
    }
  }

  async function doAnonymize() {
    if (!id) return;
    setAnonBusy(true);
    try {
      await api.post(`/contacts/${id}/anonymize`);
      toast.success('Contato anonimizado');
      setAnonOpen(false);
      await mutate();
      onChanged();
    } catch (err) {
      toast.error('Falha ao anonimizar', errorMessage(err));
    } finally {
      setAnonBusy(false);
    }
  }

  return (
    <Dialog open={!!id} onClose={onClose} side="right" title={data?.name || formatPhone(data?.phone) || 'Contato'} description={data ? `Cadastrado em ${formatDateTime(data.createdAt)}` : undefined}>
      {error && <Alert tone="danger">{errorMessage(error)}</Alert>}
      {!data && !error && <PageLoader />}
      {data && (
        <div className="flex flex-col gap-6">
          {data.anonymizedAt && (
            <Alert tone="info" title="Contato anonimizado">
              Dados pessoais removidos em {formatDateTime(data.anonymizedAt)}.
            </Alert>
          )}
          <dl className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <dt className="text-xs text-muted-foreground">Telefone</dt>
              <dd>{formatPhone(data.phone) || '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">E-mail</dt>
              <dd className="break-all">{data.email || '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Empresa</dt>
              <dd>{data.companyName || '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Consentimento</dt>
              <dd>{{ UNKNOWN: 'Desconhecido', GRANTED: 'Concedido', DENIED: 'Negado' }[data.consentStatus ?? 'UNKNOWN'] ?? data.consentStatus}</dd>
            </div>
          </dl>

          {data.identities.length > 0 && (
            <section>
              <h3 className="mb-2 text-sm font-semibold">Identidades</h3>
              <ul className="flex flex-col gap-1 text-sm">
                {data.identities.map((i) => (
                  <li key={i.id} className="flex justify-between gap-2 rounded bg-muted/50 px-3 py-1.5">
                    <span className="text-muted-foreground">{IDENTITY_LABELS[i.type] ?? i.type}</span>
                    <span className="truncate font-mono text-xs">{i.value}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section>
            <h3 className="mb-2 text-sm font-semibold">Leads</h3>
            {data.leads.length === 0 && <p className="text-sm text-muted-foreground">Nenhum lead.</p>}
            <ul className="flex flex-col gap-2">
              {data.leads.map((l) => (
                <li key={l.id}>
                  <Link href={`/leads/${l.id}`} className="flex items-center justify-between rounded-md border border-border px-3 py-2 text-sm hover:bg-muted">
                    <span>{formatDateTime(l.createdAt)}</span>
                    <LeadStatusBadge status={l.status} />
                  </Link>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h3 className="mb-2 text-sm font-semibold">Conversas</h3>
            {data.conversations.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma conversa.</p>}
            <ul className="flex flex-col gap-2">
              {data.conversations.map((c) => (
                <li key={c.id}>
                  <Link href={`/atendimento?c=${c.id}`} className="flex items-center justify-between rounded-md border border-border px-3 py-2 text-sm hover:bg-muted">
                    <span className="truncate">{c.lastMessagePreview || formatDateTime(c.createdAt)}</span>
                    <Badge tone={CONVERSATION_STATUS_LABELS[c.status]?.tone}>{CONVERSATION_STATUS_LABELS[c.status]?.label}</Badge>
                  </Link>
                </li>
              ))}
            </ul>
          </section>

          {lgpd && (
            <section className="rounded-md border border-border p-4">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                <ShieldAlert className="h-4 w-4 text-primary" /> LGPD — direitos do titular
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">As ações abaixo são registradas na auditoria.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="outline" size="sm" loading={exporting} onClick={() => void doExport()}>
                  <Download className="h-4 w-4" /> Exportar dados (JSON)
                </Button>
                <Button variant="danger" size="sm" disabled={!!data.anonymizedAt} onClick={() => setAnonOpen(true)}>
                  Anonimizar titular
                </Button>
              </div>
            </section>
          )}
        </div>
      )}
      <ConfirmDialog
        open={anonOpen}
        onClose={() => setAnonOpen(false)}
        onConfirm={doAnonymize}
        loading={anonBusy}
        danger
        title="Anonimizar contato"
        confirmLabel="Anonimizar definitivamente"
        confirmText="ANONIMIZAR"
        description={
          <div className="flex flex-col gap-2">
            <p>
              Esta ação é <strong>irreversível</strong>. Serão removidos nome, telefone, e-mail, empresa, identificadores de clique, anotações e o conteúdo e as mídias de todas as mensagens deste contato.
            </p>
            <p>Métricas agregadas e o histórico financeiro serão preservados.</p>
          </div>
        }
      />
    </Dialog>
  );
}

export default function ContatosPage() {
  const [search, setSearch] = React.useState('');
  const [q, setQ] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [selected, setSelected] = React.useState<string | null>(null);

  React.useEffect(() => {
    const t = setTimeout(() => {
      setQ(search.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [search]);

  const { data, error, isLoading, mutate } = useSWR<Paged<Contact>>(`/contacts${qs({ search: q, page, pageSize: 25 })}`, { keepPreviousData: true });

  return (
    <div>
      <PageHeader title="Contatos" description="Pessoas que conversaram com a empresa ou foram cadastradas como lead." />
      <Card>
        <div className="border-b border-border p-3">
          <div className="relative max-w-md">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar por nome, telefone ou e-mail" className="pl-8" />
          </div>
        </div>
        {error && <Alert tone="danger" className="m-3">{errorMessage(error)}</Alert>}
        <Table>
          <THead>
            <tr>
              <TH>Nome</TH>
              <TH>Telefone</TH>
              <TH>E-mail</TH>
              <TH className="text-right">Leads</TH>
              <TH>Cadastrado</TH>
            </tr>
          </THead>
          <TBody>
            {isLoading && !data && <TableMessage colSpan={5}>Carregando...</TableMessage>}
            {data?.items.length === 0 && (
              <tr>
                <td colSpan={5}>
                  <EmptyState icon={ContactIcon} title="Nenhum contato encontrado" />
                </td>
              </tr>
            )}
            {data?.items.map((c) => (
              <TR key={c.id} className="cursor-pointer" onClick={() => setSelected(c.id)}>
                <TD className="font-medium">
                  {c.name || '—'}
                  {c.anonymizedAt && <Badge className="ml-2">Anonimizado</Badge>}
                </TD>
                <TD className="whitespace-nowrap">{formatPhone(c.phone) || '—'}</TD>
                <TD className="text-muted-foreground">{c.email || '—'}</TD>
                <TD className="text-right">{c._count?.leads ?? 0}</TD>
                <TD className="whitespace-nowrap text-muted-foreground">{formatDateTime(c.createdAt)}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
        {data && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onChange={setPage} />}
      </Card>
      <ContactDrawer id={selected} onClose={() => setSelected(null)} onChanged={() => void mutate()} />
    </div>
  );
}
