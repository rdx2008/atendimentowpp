'use client';

import * as React from 'react';
import useSWR from 'swr';
import { MessageSquareText, Pencil, Plus, Trash2, UsersRound } from 'lucide-react';
import { quickReplySchema, teamSchema } from '@lead/shared';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatNumber } from '@/lib/format';
import type { Member, Paged, QuickReply } from '@/lib/types';
import { qs } from '@/lib/utils';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Field,
  Input,
  PageLoader,
  Pagination,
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

// ------------------------------------------------------------------ equipes
interface Team {
  id: string;
  name: string;
  description: string | null;
  members: { userId: string }[];
}

function TeamDialog({ open, onClose, team, members, onSaved }: { open: boolean; onClose: () => void; team: Team | null; members: Member[]; onSaved: () => void }) {
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [ids, setIds] = React.useState<string[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setName(team?.name ?? '');
      setDescription(team?.description ?? '');
      setIds(team?.members.map((m) => m.userId) ?? []);
      setError(null);
    }
  }, [open, team]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = { name: name.trim(), ...(description.trim() ? { description: description.trim() } : {}), memberIds: ids };
    const parsed = teamSchema.safeParse(body);
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Dados inválidos');
    setBusy(true);
    setError(null);
    try {
      if (team) await api.patch(`/teams/${team.id}`, body);
      else await api.post('/teams', body);
      onSaved();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={team ? 'Editar equipe' : 'Nova equipe'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" form="team-form" loading={busy}>
            Salvar
          </Button>
        </>
      }
    >
      <form id="team-form" onSubmit={submit} className="flex flex-col gap-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Nome">
          <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <Field label="Descrição">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="Membros">
          <div className="flex max-h-60 flex-col gap-2 overflow-y-auto rounded-md border border-border p-3">
            {members
              .filter((m) => m.status === 'ACTIVE')
              .map((m) => (
                <Checkbox
                  key={m.userId}
                  label={`${m.name} (${m.email})`}
                  checked={ids.includes(m.userId)}
                  onChange={(e) => setIds((cur) => (e.target.checked ? [...cur, m.userId] : cur.filter((x) => x !== m.userId)))}
                />
              ))}
          </div>
        </Field>
      </form>
    </Dialog>
  );
}

export function TeamsTab() {
  const { can } = useAuth();
  const toast = useToast();
  const { data, error, mutate } = useSWR<Team[]>('/teams');
  const { data: members = [] } = useSWR<Member[]>('/members');
  const names = new Map(members.map((m) => [m.userId, m.name]));
  const [editing, setEditing] = React.useState<Team | null>(null);
  const [open, setOpen] = React.useState(false);
  const [removing, setRemoving] = React.useState<Team | null>(null);
  const [busy, setBusy] = React.useState(false);
  const manage = can('teams.manage');

  return (
    <Card>
      <CardHeader>
        <CardTitle>Equipes</CardTitle>
        {manage && (
          <Button
            onClick={() => {
              setEditing(null);
              setOpen(true);
            }}
          >
            <Plus className="h-4 w-4" /> Nova equipe
          </Button>
        )}
      </CardHeader>
      {error && <Alert tone="danger" className="m-4">{errorMessage(error)}</Alert>}
      {!data && !error && <PageLoader />}
      {data?.length === 0 && <EmptyState icon={UsersRound} title="Nenhuma equipe" description="Agrupe atendentes por área (ex.: Comercial, Suporte)." />}
      <ul className="divide-y divide-border">
        {data?.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
            <div className="min-w-0 flex-1">
              <p className="font-medium">{t.name}</p>
              {t.description && <p className="text-sm text-muted-foreground">{t.description}</p>}
              <p className="mt-1 text-xs text-muted-foreground">{t.members.length ? t.members.map((m) => names.get(m.userId) ?? 'Usuário').join(', ') : 'Sem membros'}</p>
            </div>
            {manage && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setEditing(t);
                    setOpen(true);
                  }}
                >
                  <Pencil className="h-3.5 w-3.5" /> Editar
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setRemoving(t)} aria-label="Excluir equipe">
                  <Trash2 className="h-4 w-4 text-danger" />
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>
      <TeamDialog open={open} onClose={() => setOpen(false)} team={editing} members={members} onSaved={() => (toast.success('Equipe salva'), void mutate())} />
      <ConfirmDialog
        open={!!removing}
        onClose={() => setRemoving(null)}
        loading={busy}
        danger
        title="Excluir equipe"
        confirmLabel="Excluir"
        description={`A equipe "${removing?.name}" será excluída. Os usuários não são afetados.`}
        onConfirm={async () => {
          if (!removing) return;
          setBusy(true);
          try {
            await api.delete(`/teams/${removing.id}`);
            toast.success('Equipe excluída');
            setRemoving(null);
            await mutate();
          } catch (err) {
            toast.error('Falha ao excluir', errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      />
    </Card>
  );
}

// -------------------------------------------------------- respostas rápidas
export function QuickRepliesTab() {
  const { can } = useAuth();
  const toast = useToast();
  const { data, error, mutate } = useSWR<QuickReply[]>('/quick-replies');
  const [shortcut, setShortcut] = React.useState('');
  const [content, setContent] = React.useState('');
  const [formError, setFormError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const manage = can('teams.manage');

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const body = { shortcut: shortcut.trim().replace(/^\//, ''), content: content.trim() };
    const parsed = quickReplySchema.safeParse(body);
    if (!parsed.success) return setFormError('Atalho: letras, números, "-" ou "_" (sem espaços). Conteúdo obrigatório.');
    setFormError(null);
    setBusy('save');
    try {
      await api.post('/quick-replies', body);
      setShortcut('');
      setContent('');
      toast.success('Resposta rápida salva');
      await mutate();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function remove(id: string) {
    setBusy(id);
    try {
      await api.delete(`/quick-replies/${id}`);
      await mutate();
    } catch (err) {
      toast.error('Falha ao excluir', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {manage && (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Nova resposta rápida</CardTitle>
              <p className="mt-1 text-sm text-muted-foreground">No atendimento, digite “/” seguido do atalho para inserir o texto. Usar um atalho existente substitui o conteúdo.</p>
            </div>
          </CardHeader>
          <CardContent>
            <form onSubmit={save} className="grid gap-3 sm:grid-cols-[200px_1fr]">
              <Field label="Atalho">
                <Input value={shortcut} onChange={(e) => setShortcut(e.target.value)} placeholder="boas-vindas" />
              </Field>
              <Field label="Mensagem">
                <Textarea rows={3} value={content} onChange={(e) => setContent(e.target.value)} placeholder="Olá! Obrigado pelo contato..." />
              </Field>
              {formError && <p className="text-sm text-danger sm:col-span-2">{formError}</p>}
              <div className="sm:col-span-2">
                <Button type="submit" loading={busy === 'save'}>
                  Salvar
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}
      <Card>
        {error && <Alert tone="danger" className="m-4">{errorMessage(error)}</Alert>}
        {!data && !error && <PageLoader />}
        {data?.length === 0 && <EmptyState icon={MessageSquareText} title="Nenhuma resposta rápida" />}
        <ul className="divide-y divide-border">
          {data?.map((q) => (
            <li key={q.id} className="flex items-start gap-3 px-5 py-3">
              <code className="shrink-0 rounded bg-primary-soft px-2 py-0.5 text-xs font-semibold text-primary">/{q.shortcut}</code>
              <p className="min-w-0 flex-1 text-sm whitespace-pre-wrap">{q.content}</p>
              {manage && (
                <Button size="sm" variant="ghost" loading={busy === q.id} onClick={() => void remove(q.id)} aria-label="Excluir">
                  <Trash2 className="h-4 w-4 text-danger" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

// ----------------------------------------------------------------- plano
interface Usage {
  limits: { maxWebsites: number; maxWhatsappAccounts: number; maxUsers: number; maxEventsPerMonth: number; maxStorageMb: number };
  usage: { websites: number; whatsappAccounts: number; users: number; eventsThisMonth: number; period: string };
  billingEnabled: boolean;
}

function UsageBar({ label, used, max }: { label: string; used: number; max: number }) {
  const pct = max > 0 ? Math.min(100, (used / max) * 100) : 0;
  const color = pct >= 100 ? 'bg-red-500' : pct >= 80 ? 'bg-amber-500' : 'bg-primary';
  return (
    <div>
      <div className="flex justify-between text-sm">
        <span>{label}</span>
        <span className="text-muted-foreground">
          {formatNumber(used)} de {formatNumber(max)}
        </span>
      </div>
      <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted">
        <div className={`h-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function PlanTab() {
  const { data, error } = useSWR<Usage>('/billing/usage');
  if (error) return <Alert tone="danger">{errorMessage(error)}</Alert>;
  if (!data) return <PageLoader />;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Plano e uso</CardTitle>
          <p className="mt-1 text-sm text-muted-foreground">Período {data.usage.period}. {data.billingEnabled ? '' : 'Cobrança automática desativada — fale com o suporte para alterar o plano.'}</p>
        </div>
      </CardHeader>
      <CardContent className="flex max-w-2xl flex-col gap-4">
        <UsageBar label="Usuários ativos" used={data.usage.users} max={data.limits.maxUsers} />
        <UsageBar label="Números de WhatsApp" used={data.usage.whatsappAccounts} max={data.limits.maxWhatsappAccounts} />
        <UsageBar label="Sites" used={data.usage.websites} max={data.limits.maxWebsites} />
        <UsageBar label="Eventos de rastreamento no mês" used={data.usage.eventsThisMonth} max={data.limits.maxEventsPerMonth} />
        <p className="text-sm text-muted-foreground">Armazenamento de mídia: até {formatNumber(data.limits.maxStorageMb)} MB.</p>
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------- auditoria
interface AuditRow {
  id: string;
  userId: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  ip: string | null;
  metadataJson: unknown;
  createdAt: string;
}

export function AuditTab() {
  const [page, setPage] = React.useState(1);
  const [search, setSearch] = React.useState('');
  const [q, setQ] = React.useState('');
  const { data: members = [] } = useSWR<Member[]>('/members');
  const names = new Map(members.map((m) => [m.userId, m.name]));
  React.useEffect(() => {
    const t = setTimeout(() => {
      setQ(search.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [search]);
  const { data, error, isLoading } = useSWR<Paged<AuditRow>>(`/audit${qs({ page, pageSize: 25, search: q })}`, { keepPreviousData: true });
  return (
    <Card>
      <div className="border-b border-border p-3">
        <Input className="max-w-sm" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filtrar por ação (ex.: lead, whatsapp, auth)" />
      </div>
      {error && <Alert tone="danger" className="m-3">{errorMessage(error)}</Alert>}
      <Table>
        <THead>
          <tr>
            <TH>Data</TH>
            <TH>Ação</TH>
            <TH>Usuário</TH>
            <TH>Entidade</TH>
            <TH>IP</TH>
            <TH>Detalhes</TH>
          </tr>
        </THead>
        <TBody>
          {isLoading && !data && <TableMessage colSpan={6}>Carregando...</TableMessage>}
          {data?.items.length === 0 && <TableMessage colSpan={6}>Nenhum registro.</TableMessage>}
          {data?.items.map((a) => (
            <TR key={a.id}>
              <TD className="whitespace-nowrap text-muted-foreground">{formatDateTime(a.createdAt)}</TD>
              <TD>
                <code className="text-xs">{a.action}</code>
              </TD>
              <TD>{a.userId ? names.get(a.userId) ?? a.userId.slice(0, 8) : 'Sistema'}</TD>
              <TD className="text-xs text-muted-foreground">{a.entityType ? `${a.entityType}${a.entityId ? ` · ${a.entityId.slice(0, 8)}` : ''}` : '—'}</TD>
              <TD className="text-xs text-muted-foreground">{a.ip || '—'}</TD>
              <TD className="max-w-[320px] truncate font-mono text-[11px] text-muted-foreground" title={a.metadataJson ? JSON.stringify(a.metadataJson) : ''}>
                {a.metadataJson ? JSON.stringify(a.metadataJson) : '—'}
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
      {data && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onChange={setPage} />}
    </Card>
  );
}
