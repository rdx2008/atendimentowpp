'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import useSWR from 'swr';
import { Plus, Search, Users } from 'lucide-react';
import { createLeadSchema, formatPhone, LEAD_STATUS_LABELS, LEAD_STATUSES, REALTIME_EVENTS, type LeadStatus } from '@lead/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth, useRealtime } from '@/lib/auth';
import { formatDateTime, formatMoney } from '@/lib/format';
import type { Lead, Member, Paged, Website } from '@/lib/types';
import { qs } from '@/lib/utils';
import { AttributionBadge, LeadStatusBadge } from '@/components/status';
import { TagList } from '@/components/tags/tag-badge';
import { useLeadTags } from '@/components/tags/tag-picker';
import { Alert, Button, Card, Dialog, EmptyState, Field, Input, PageHeader, Pagination, Select, Table, TableMessage, TBody, TD, TH, THead, TR } from '@/components/ui';
import { useToast } from '@/components/ui/toast';

function sourceOf(l: Lead) {
  const a = l.attributions?.find((x) => x.attributionType === 'CTWA') || l.attributions?.find((x) => x.attributionType === 'LAST_NON_DIRECT') || l.attributions?.[0];
  if (!a) return l.declaredSource || '—';
  return [a.source, a.medium].filter(Boolean).join(' / ') + (a.campaign ? ` · ${a.campaign}` : '');
}

function CreateLeadDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (l: Lead) => void }) {
  const { data: websites } = useSWR<Website[]>(open ? '/websites' : null);
  const { data: members } = useSWR<Member[]>(open ? '/members' : null);
  const [form, setForm] = React.useState({ name: '', phone: '', email: '', companyName: '', estimatedValue: '', declaredSource: '', websiteId: '', assignedUserId: '' });
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  React.useEffect(() => {
    if (open) {
      setForm({ name: '', phone: '', email: '', companyName: '', estimatedValue: '', declaredSource: '', websiteId: '', assignedUserId: '' });
      setErrors({});
      setError(null);
    }
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = {
      contact: {
        phone: form.phone.trim(),
        ...(form.name.trim() ? { name: form.name.trim() } : {}),
        ...(form.email.trim() ? { email: form.email.trim() } : {}),
        ...(form.companyName.trim() ? { companyName: form.companyName.trim() } : {}),
      },
      ...(form.estimatedValue.trim() ? { estimatedValue: form.estimatedValue.trim() } : {}),
      ...(form.declaredSource.trim() ? { declaredSource: form.declaredSource.trim() } : {}),
      ...(form.websiteId ? { websiteId: form.websiteId } : {}),
      ...(form.assignedUserId ? { assignedUserId: form.assignedUserId } : {}),
    };
    const parsed = createLeadSchema.safeParse(body);
    if (!parsed.success) {
      const fe: Record<string, string> = {};
      for (const i of parsed.error.issues) fe[i.path.join('.')] = i.message;
      setErrors(fe);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const lead = await api.post<Lead>('/leads', body);
      onCreated(lead);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof ApiError) setErrors(err.fieldErrors());
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Novo lead"
      description="Cadastre um lead manualmente (ex.: contato por telefone ou indicação)."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" form="create-lead" loading={busy}>
            Criar lead
          </Button>
        </>
      }
    >
      <form id="create-lead" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {error && <Alert tone="danger" className="sm:col-span-2">{error}</Alert>}
        <Field label="Telefone (WhatsApp) *" error={errors['contact.phone']}>
          <Input value={form.phone} onChange={set('phone')} placeholder="(11) 98765-4321" invalid={!!errors['contact.phone']} autoFocus />
        </Field>
        <Field label="Nome" error={errors['contact.name']}>
          <Input value={form.name} onChange={set('name')} />
        </Field>
        <Field label="E-mail" error={errors['contact.email']}>
          <Input type="email" value={form.email} onChange={set('email')} invalid={!!errors['contact.email']} />
        </Field>
        <Field label="Empresa" error={errors['contact.companyName']}>
          <Input value={form.companyName} onChange={set('companyName')} />
        </Field>
        <Field label="Valor estimado (R$)" error={errors.estimatedValue}>
          <Input inputMode="decimal" value={form.estimatedValue} onChange={set('estimatedValue')} placeholder="0,00" invalid={!!errors.estimatedValue} />
        </Field>
        <Field label="Origem declarada" hint="Como o cliente disse que nos conheceu.">
          <Input value={form.declaredSource} onChange={set('declaredSource')} placeholder="Ex.: indicação, Instagram" />
        </Field>
        <Field label="Site">
          <Select value={form.websiteId} onChange={set('websiteId')}>
            <option value="">Nenhum</option>
            {websites?.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name} ({w.domain})
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Responsável">
          <Select value={form.assignedUserId} onChange={set('assignedUserId')}>
            <option value="">Eu mesmo</option>
            {members
              ?.filter((m) => m.status === 'ACTIVE')
              .map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name}
                </option>
              ))}
          </Select>
        </Field>
      </form>
    </Dialog>
  );
}

function LeadsList() {
  const { can } = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  const toast = useToast();
  const initialStatus = params.get('status');
  const [status, setStatus] = React.useState<LeadStatus | ''>(
    initialStatus && (LEAD_STATUSES as readonly string[]).includes(initialStatus) ? (initialStatus as LeadStatus) : '',
  );
  const [tagId, setTagId] = React.useState(params.get('tagId') ?? '');
  const [search, setSearch] = React.useState('');
  const [q, setQ] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [createOpen, setCreateOpen] = React.useState(false);
  const pageSize = 25;

  React.useEffect(() => {
    const t = setTimeout(() => {
      setQ(search.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [search]);

  const { data, error, isLoading, mutate } = useSWR<Paged<Lead>>(`/leads${qs({ status, tagId, search: q, page, pageSize })}`, { keepPreviousData: true });
  const { data: members } = useSWR<Member[]>('/members');
  const { data: tags } = useLeadTags();
  const names = React.useMemo(() => new Map((members || []).map((m) => [m.userId, m.name])), [members]);
  useRealtime<Partial<Lead> & { id?: string }>(REALTIME_EVENTS.LEAD_UPDATED, (p) => {
    // Evento parcial (só etiquetas): mescla no item da lista sem recarregar.
    const partial = !!p?.id && Object.keys(p).every((k) => k === 'id' || k === 'tags');
    if (partial && !tagId) {
      void mutate((prev) => (prev ? { ...prev, items: prev.items.map((l) => (l.id === p.id ? { ...l, ...p } : l)) } : prev), { revalidate: false });
    } else void mutate();
  });

  return (
    <div>
      <PageHeader
        title="Leads"
        description="Todos os leads captados pelo WhatsApp, site e cadastro manual."
        actions={
          can('leads.write') && (
            <Button onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" /> Novo lead
            </Button>
          )
        }
      />
      <Card>
        <div className="flex flex-wrap gap-2 border-b border-border p-3">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar por nome, telefone ou e-mail" className="pl-8" />
          </div>
          <Select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as LeadStatus | '');
              setPage(1);
            }}
            className="w-[200px]"
            aria-label="Status"
          >
            <option value="">Todos os status</option>
            {LEAD_STATUSES.map((s) => (
              <option key={s} value={s}>
                {LEAD_STATUS_LABELS[s]}
              </option>
            ))}
          </Select>
          {(tags?.length || tagId) ? (
            <Select
              value={tagId}
              onChange={(e) => {
                setTagId(e.target.value);
                setPage(1);
              }}
              className="w-[200px]"
              aria-label="Etiqueta"
            >
              <option value="">Todas as etiquetas</option>
              {tagId && tags && !tags.some((t) => t.id === tagId) && <option value={tagId}>Etiqueta removida</option>}
              {tags?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.leadCount})
                </option>
              ))}
            </Select>
          ) : null}
        </div>
        {error && <Alert tone="danger" className="m-3">{errorMessage(error)}</Alert>}
        <Table>
          <THead>
            <tr>
              <TH>Contato</TH>
              <TH>Status</TH>
              <TH>Etiquetas</TH>
              <TH>Origem</TH>
              <TH>Atribuição</TH>
              <TH className="text-right">Valor</TH>
              <TH>Responsável</TH>
              <TH>Criado em</TH>
            </tr>
          </THead>
          <TBody>
            {isLoading && !data && <TableMessage colSpan={8}>Carregando...</TableMessage>}
            {data?.items.length === 0 && (
              <tr>
                <td colSpan={8}>
                  <EmptyState icon={Users} title="Nenhum lead encontrado" description="Ajuste os filtros ou cadastre um novo lead." />
                </td>
              </tr>
            )}
            {data?.items.map((l) => (
              <TR key={l.id} className="cursor-pointer" onClick={() => router.push(`/leads/${l.id}`)}>
                <TD>
                  <Link href={`/leads/${l.id}`} className="font-medium hover:text-primary" onClick={(e) => e.stopPropagation()}>
                    {l.contact?.name || formatPhone(l.contact?.phone) || 'Sem nome'}
                  </Link>
                  <p className="text-xs text-muted-foreground">{formatPhone(l.contact?.phone)}</p>
                </TD>
                <TD>
                  <LeadStatusBadge status={l.status} />
                </TD>
                <TD className="max-w-[220px]">
                  <TagList tags={l.tags} max={3} empty={<span className="text-muted-foreground">—</span>} />
                </TD>
                <TD className="max-w-[260px] truncate text-muted-foreground" title={sourceOf(l)}>
                  {sourceOf(l)}
                </TD>
                <TD>
                  <AttributionBadge status={l.attributionStatus} />
                </TD>
                <TD className="text-right whitespace-nowrap">{formatMoney(l.status === 'WON' ? l.saleValue : l.estimatedValue, l.currency)}</TD>
                <TD className="text-muted-foreground">{l.assignedUserId ? names.get(l.assignedUserId) ?? '—' : 'Sem responsável'}</TD>
                <TD className="whitespace-nowrap text-muted-foreground">{formatDateTime(l.createdAt)}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
        {data && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onChange={setPage} />}
      </Card>
      <CreateLeadDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(l) => {
          toast.success('Lead criado');
          void mutate();
          router.push(`/leads/${l.id}`);
        }}
      />
    </div>
  );
}

export default function LeadsPage() {
  return (
    <Suspense fallback={null}>
      <LeadsList />
    </Suspense>
  );
}
