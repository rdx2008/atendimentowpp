'use client';

import * as React from 'react';
import useSWR from 'swr';
import { Copy, Globe, KeyRound, Plus, Radar, Trash2 } from 'lucide-react';
import { CONSENT_MODES, createWebsiteSchema, DEFAULT_WA_REF_TEMPLATE, trackingConfigSchema } from '@lead/shared';
import { DateRangePicker, type DateRange } from '@/components/date-range';
import {
  Alert,
  Badge,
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
  PageHeader,
  PageLoader,
  Pagination,
  Select,
  Table,
  TableMessage,
  Tabs,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '@/components/ui';
import { useToast } from '@/components/ui/toast';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatNumber, lastNDays } from '@/lib/format';
import { CONNECTION_LABELS, CONSENT_MODE_LABELS, PLATFORM_LABELS, PROVIDER_LABELS } from '@/lib/labels';
import type { Paged, Website } from '@/lib/types';
import { copyToClipboard, qs } from '@/lib/utils';

function CreateWebsiteDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (w: Website) => void }) {
  const [form, setForm] = React.useState({ name: '', domain: '', allowedDomains: '', timezone: 'America/Sao_Paulo' });
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setForm({ name: '', domain: '', allowedDomains: '', timezone: 'America/Sao_Paulo' });
      setErrors({});
      setError(null);
    }
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = {
      name: form.name.trim(),
      domain: form.domain.trim(),
      allowedDomains: form.allowedDomains
        .split(/[,\s]+/)
        .map((d) => d.trim())
        .filter(Boolean),
      timezone: form.timezone,
    };
    const parsed = createWebsiteSchema.safeParse(body);
    if (!parsed.success) {
      const fe: Record<string, string> = {};
      for (const i of parsed.error.issues) fe[String(i.path[0])] = i.message;
      setErrors(fe);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onCreated(await api.post<Website>('/websites', body));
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
      title="Novo site"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" form="create-site" loading={busy}>
            Criar site
          </Button>
        </>
      }
    >
      <form id="create-site" onSubmit={submit} className="flex flex-col gap-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Nome" error={errors.name}>
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Site institucional" autoFocus />
        </Field>
        <Field label="Domínio principal" error={errors.domain} hint="Sem https://, ex.: www.minhaempresa.com.br">
          <Input value={form.domain} onChange={(e) => setForm({ ...form, domain: e.target.value })} placeholder="minhaempresa.com.br" />
        </Field>
        <Field label="Domínios adicionais permitidos" hint="Separe por vírgula (landing pages, subdomínios).">
          <Input value={form.allowedDomains} onChange={(e) => setForm({ ...form, allowedDomains: e.target.value })} placeholder="lp.minhaempresa.com.br" />
        </Field>
        <Field label="Fuso horário">
          <Input value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })} />
        </Field>
      </form>
    </Dialog>
  );
}

function WebsiteCard({ site, canManage, onChanged }: { site: Website; canManage: boolean; onChanged: () => void }) {
  const toast = useToast();
  const cfg = site.config;
  const [form, setForm] = React.useState({
    trackingEnabled: cfg?.trackingEnabled ?? true,
    consentMode: cfg?.consentMode ?? 'OPTIONAL',
    attributionWindowDays: String(cfg?.attributionWindowDays ?? 30),
    waRefEnabled: cfg?.waRefEnabled ?? true,
    waRefTemplate: cfg?.waRefTemplate ?? DEFAULT_WA_REF_TEMPLATE,
  });
  const [saving, setSaving] = React.useState(false);
  const [confirm, setConfirm] = React.useState<'rotate' | 'delete' | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);

  async function saveConfig() {
    const body = {
      trackingEnabled: form.trackingEnabled,
      consentMode: form.consentMode,
      attributionWindowDays: Number(form.attributionWindowDays),
      waRefEnabled: form.waRefEnabled,
      waRefTemplate: form.waRefTemplate.trim(),
    };
    const parsed = trackingConfigSchema.safeParse(body);
    if (!parsed.success) {
      setFormError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
      return;
    }
    if (form.waRefEnabled && !form.waRefTemplate.includes('{code}')) {
      setFormError('O modelo da referência precisa conter {code}.');
      return;
    }
    setFormError(null);
    setSaving(true);
    try {
      await api.patch(`/websites/${site.id}/config`, body);
      toast.success('Configuração salva');
      onChanged();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function act(kind: 'rotate' | 'delete' | 'status') {
    setBusy(true);
    try {
      if (kind === 'rotate') {
        await api.post(`/websites/${site.id}/rotate-key`);
        toast.success('Nova chave gerada', 'Atualize o snippet instalado no site.');
      } else if (kind === 'delete') {
        await api.delete(`/websites/${site.id}`);
        toast.success('Site removido');
      } else {
        await api.patch(`/websites/${site.id}`, { status: site.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE' });
      }
      setConfirm(null);
      onChanged();
    } catch (err) {
      toast.error('Ação não concluída', errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-primary" />
            <CardTitle>{site.name}</CardTitle>
            <Badge tone={site.status === 'ACTIVE' ? 'success' : 'neutral'}>{site.status === 'ACTIVE' ? 'Ativo' : 'Pausado'}</Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {site.domain}
            {site.allowedDomains.length > 0 && ` · ${site.allowedDomains.join(', ')}`} · Último evento: {formatDateTime(site.lastEventAt)}
          </p>
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" loading={busy && !confirm} onClick={() => void act('status')}>
              {site.status === 'ACTIVE' ? 'Pausar' : 'Ativar'}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setConfirm('rotate')}>
              <KeyRound className="h-4 w-4" /> Rotacionar chave
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirm('delete')} aria-label="Remover site">
              <Trash2 className="h-4 w-4 text-danger" />
            </Button>
          </div>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <p className="text-sm font-medium">Código de instalação</p>
            <Button
              size="sm"
              variant="outline"
              onClick={async () => ((await copyToClipboard(site.snippet)) ? toast.success('Snippet copiado') : toast.error('Não foi possível copiar'))}
            >
              <Copy className="h-3.5 w-3.5" /> Copiar
            </Button>
          </div>
          <pre className="overflow-x-auto rounded-md bg-slate-900 px-4 py-3 text-xs text-slate-100">
            <code>{site.snippet}</code>
          </pre>
          <p className="mt-1.5 text-xs text-muted-foreground">
            Cole antes do fechamento da tag <code>&lt;/head&gt;</code> em todas as páginas. Chave pública: <code>{site.siteKey}</code>
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Modo de consentimento" hint={CONSENT_MODE_LABELS[form.consentMode]}>
            <Select value={form.consentMode} disabled={!canManage} onChange={(e) => setForm({ ...form, consentMode: e.target.value as typeof form.consentMode })}>
              {CONSENT_MODES.map((m) => (
                <option key={m} value={m}>
                  {{ DISABLED: 'Desativado', OPTIONAL: 'Opcional', REQUIRED: 'Obrigatório' }[m]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Janela de atribuição (dias)" hint="De 1 a 365 dias.">
            <Input
              type="number"
              min={1}
              max={365}
              disabled={!canManage}
              value={form.attributionWindowDays}
              onChange={(e) => setForm({ ...form, attributionWindowDays: e.target.value })}
            />
          </Field>
          <Field label="Modelo da referência no WhatsApp" hint="Inserido na mensagem pré-preenchida. Use {code}.">
            <Input disabled={!canManage || !form.waRefEnabled} value={form.waRefTemplate} onChange={(e) => setForm({ ...form, waRefTemplate: e.target.value })} />
          </Field>
          <Checkbox label="Rastreamento ativo" checked={form.trackingEnabled} disabled={!canManage} onChange={(e) => setForm({ ...form, trackingEnabled: e.target.checked })} />
          <Checkbox
            label="Inserir código de referência nos links do WhatsApp"
            checked={form.waRefEnabled}
            disabled={!canManage}
            onChange={(e) => setForm({ ...form, waRefEnabled: e.target.checked })}
          />
        </div>
        {formError && <Alert tone="danger">{formError}</Alert>}
        {canManage && (
          <div className="flex justify-end">
            <Button size="sm" onClick={() => void saveConfig()} loading={saving}>
              Salvar configuração
            </Button>
          </div>
        )}
      </CardContent>
      <ConfirmDialog
        open={confirm === 'rotate'}
        onClose={() => setConfirm(null)}
        onConfirm={() => act('rotate')}
        loading={busy}
        title="Rotacionar chave do site"
        confirmLabel="Gerar nova chave"
        description="A chave atual deixará de funcionar imediatamente. Você precisará reinstalar o snippet no site."
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onClose={() => setConfirm(null)}
        onConfirm={() => act('delete')}
        loading={busy}
        danger
        title="Remover site"
        confirmLabel="Remover"
        description={`O site "${site.name}" deixará de receber eventos. O histórico é preservado.`}
      />
    </Card>
  );
}

interface TrackingReport {
  received: number;
  processed: number;
  rejected: number;
  duplicated: number;
  pending: number;
  byEvent: { eventName: string; total: number }[];
  sites: { id: string; name: string; domain: string; lastEventAt: string | null; status: string }[];
  integrations: { id: string; name: string; provider: string; status: string; lastSuccessAt: string | null; statusReason: string | null }[];
  whatsapp: { id: string; name: string; provider: string; connectionStatus: string; lastEventAt: string | null }[];
  adAccounts: { id: string; accountName: string | null; platform: string; connectionStatus: string; lastSyncAt: string | null }[];
}

function ReportTab() {
  const [range, setRange] = React.useState<DateRange>(() => lastNDays(7));
  const { data, error } = useSWR<TrackingReport>(`/reports/tracking${qs(range)}`, { keepPreviousData: true });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <DateRangePicker value={range} onChange={setRange} />
      </div>
      {error && <Alert tone="danger">{errorMessage(error)}</Alert>}
      {!data && !error && <PageLoader />}
      {data && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {[
              ['Recebidos', data.received],
              ['Processados', data.processed],
              ['Rejeitados', data.rejected],
              ['Duplicados', data.duplicated],
              ['Pendentes', data.pending],
            ].map(([label, v]) => (
              <Card key={label as string} className="p-4">
                <p className="text-xs font-medium text-muted-foreground uppercase">{label}</p>
                <p className="mt-1 text-2xl font-semibold">{formatNumber(v as number)}</p>
              </Card>
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Eventos por tipo</CardTitle>
              </CardHeader>
              <CardContent>
                {data.byEvent.length === 0 && <p className="text-sm text-muted-foreground">Nenhum evento no período.</p>}
                <ul className="flex flex-col gap-2">
                  {data.byEvent.map((e) => (
                    <li key={e.eventName} className="flex justify-between text-sm">
                      <code>{e.eventName}</code>
                      <span className="font-medium">{formatNumber(e.total)}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Fontes de dados</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-2 text-sm">
                {data.sites.map((s) => (
                  <div key={s.id} className="flex justify-between gap-2">
                    <span>Site · {s.name}</span>
                    <span className="text-muted-foreground">{s.lastEventAt ? formatDateTime(s.lastEventAt) : 'Sem eventos'}</span>
                  </div>
                ))}
                {data.whatsapp.map((w) => (
                  <div key={w.id} className="flex justify-between gap-2">
                    <span>
                      WhatsApp · {w.name} <span className="text-xs text-muted-foreground">({PROVIDER_LABELS[w.provider] ?? w.provider})</span>
                    </span>
                    <Badge tone={CONNECTION_LABELS[w.connectionStatus]?.tone}>{CONNECTION_LABELS[w.connectionStatus]?.label ?? w.connectionStatus}</Badge>
                  </div>
                ))}
                {data.integrations.map((i) => (
                  <div key={i.id} className="flex justify-between gap-2">
                    <span>
                      {PLATFORM_LABELS[i.provider] ?? i.provider} · {i.name}
                    </span>
                    <span className="text-muted-foreground">{i.status === 'ACTIVE' ? `Último envio: ${formatDateTime(i.lastSuccessAt)}` : i.status}</span>
                  </div>
                ))}
                {data.adAccounts.map((a) => (
                  <div key={a.id} className="flex justify-between gap-2">
                    <span>
                      {PLATFORM_LABELS[a.platform] ?? a.platform} · {a.accountName || 'Conta'}
                    </span>
                    <span className="text-muted-foreground">Sincronizado: {formatDateTime(a.lastSyncAt)}</span>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

interface EventRow {
  id: string;
  websiteId: string;
  eventName: string;
  eventId: string;
  eventTimestamp: string;
  url: string | null;
  visitorId: string;
  sessionId: string;
  leadId: string | null;
  processingStatus: 'PENDING' | 'PROCESSED' | 'REJECTED' | 'DUPLICATE';
  rejectionReason: string | null;
}

const EVENT_STATUS: Record<string, { label: string; tone: 'neutral' | 'success' | 'danger' | 'warning' }> = {
  PENDING: { label: 'Pendente', tone: 'neutral' },
  PROCESSED: { label: 'Processado', tone: 'success' },
  REJECTED: { label: 'Rejeitado', tone: 'danger' },
  DUPLICATE: { label: 'Duplicado', tone: 'warning' },
};

function EventsTab({ websites }: { websites: Website[] }) {
  const [page, setPage] = React.useState(1);
  const [websiteId, setWebsiteId] = React.useState('');
  const [status, setStatus] = React.useState('');
  const [eventName, setEventName] = React.useState('');
  const { data, error, isLoading } = useSWR<Paged<EventRow>>(`/events${qs({ page, pageSize: 25, websiteId, status, eventName })}`, { keepPreviousData: true, refreshInterval: 15000 });
  const names = new Map(websites.map((w) => [w.id, w.name]));
  return (
    <Card>
      <div className="flex flex-wrap gap-2 border-b border-border p-3">
        <Select className="w-[200px]" value={websiteId} onChange={(e) => (setWebsiteId(e.target.value), setPage(1))} aria-label="Site">
          <option value="">Todos os sites</option>
          {websites.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </Select>
        <Select className="w-[180px]" value={eventName} onChange={(e) => (setEventName(e.target.value), setPage(1))} aria-label="Evento">
          <option value="">Todos os eventos</option>
          {['page_view', 'session_start', 'whatsapp_click', 'form_submit', 'custom'].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </Select>
        <Select className="w-[160px]" value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))} aria-label="Status">
          <option value="">Todos os status</option>
          {Object.entries(EVENT_STATUS).map(([k, v]) => (
            <option key={k} value={k}>
              {v.label}
            </option>
          ))}
        </Select>
      </div>
      {error && <Alert tone="danger" className="m-3">{errorMessage(error)}</Alert>}
      <Table>
        <THead>
          <tr>
            <TH>Data</TH>
            <TH>Evento</TH>
            <TH>Site</TH>
            <TH>URL</TH>
            <TH>Visitante</TH>
            <TH>Status</TH>
          </tr>
        </THead>
        <TBody>
          {isLoading && !data && <TableMessage colSpan={6}>Carregando...</TableMessage>}
          {data?.items.length === 0 && <TableMessage colSpan={6}>Nenhum evento recebido.</TableMessage>}
          {data?.items.map((e) => (
            <TR key={e.id}>
              <TD className="whitespace-nowrap text-muted-foreground">{formatDateTime(e.eventTimestamp)}</TD>
              <TD>
                <code className="text-xs">{e.eventName}</code>
              </TD>
              <TD>{names.get(e.websiteId) ?? '—'}</TD>
              <TD className="max-w-[320px] truncate text-xs text-muted-foreground" title={e.url ?? ''}>
                {e.url || '—'}
              </TD>
              <TD className="font-mono text-xs text-muted-foreground">{e.visitorId.slice(0, 10)}…</TD>
              <TD>
                <Badge tone={EVENT_STATUS[e.processingStatus]?.tone} title={e.rejectionReason ?? undefined}>
                  {EVENT_STATUS[e.processingStatus]?.label ?? e.processingStatus}
                </Badge>
                {e.rejectionReason && <p className="mt-0.5 text-[11px] text-red-600">{e.rejectionReason}</p>}
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
      {data && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onChange={setPage} />}
    </Card>
  );
}

export default function RastreamentoPage() {
  const { can } = useAuth();
  const toast = useToast();
  const canManage = can('websites.manage');
  const canReports = can('reports.read');
  const [tab, setTab] = React.useState('sites');
  const [createOpen, setCreateOpen] = React.useState(false);
  const { data: websites, error, mutate } = useSWR<Website[]>('/websites');

  return (
    <div>
      <PageHeader
        title="Rastreamento"
        description="Sites monitorados, script de instalação e eventos recebidos."
        actions={
          canManage && (
            <Button onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" /> Novo site
            </Button>
          )
        }
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        items={[
          { value: 'sites', label: 'Sites' },
          { value: 'report', label: 'Relatório', hidden: !canReports },
          { value: 'events', label: 'Eventos recentes' },
        ]}
      />
      {error && <Alert tone="danger" className="mb-4">{errorMessage(error)}</Alert>}
      {tab === 'sites' && (
        <div className="flex flex-col gap-4">
          {!websites && !error && <PageLoader />}
          {websites?.length === 0 && (
            <Card>
              <EmptyState
                icon={Radar}
                title="Nenhum site cadastrado"
                description="Cadastre seu site para gerar o script de rastreamento e atribuir os leads do WhatsApp às campanhas."
                action={canManage && <Button onClick={() => setCreateOpen(true)}>Cadastrar site</Button>}
              />
            </Card>
          )}
          {websites?.map((w) => <WebsiteCard key={`${w.id}:${w.siteKey}`} site={w} canManage={canManage} onChanged={() => void mutate()} />)}
        </div>
      )}
      {tab === 'report' && canReports && <ReportTab />}
      {tab === 'events' && <EventsTab websites={websites || []} />}
      <CreateWebsiteDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          toast.success('Site criado', 'Copie o snippet e instale no seu site.');
          void mutate();
        }}
      />
    </div>
  );
}
