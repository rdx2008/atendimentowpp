'use client';

import * as React from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { Plus, RefreshCw, RotateCcw, Send, Trash2 } from 'lucide-react';
import { INTERNAL_EVENTS } from '@lead/shared';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime, formatMoney } from '@/lib/format';
import { DELIVERY_STATE_LABELS, INTERNAL_EVENT_LABELS, PLATFORM_LABELS } from '@/lib/labels';
import type { ConversionEvent, GoogleConversionAction, IntegrationConfig, IntegrationsOverview, Paged } from '@/lib/types';
import { qs } from '@/lib/utils';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Field,
  Input,
  PageLoader,
  Pagination,
  Select,
  Table,
  TableMessage,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '@/components/ui';
import { useToast } from '@/components/ui/toast';
import { formatAdAccountId } from './ad-oauth-dialog';

type Provider = IntegrationConfig['provider'];

const PROVIDER_FIELDS: Record<Provider, { config: { key: string; label: string; required?: boolean; hint?: string }[]; credentials: { key: string; label: string }[] }> = {
  GA4: {
    config: [{ key: 'measurementId', label: 'Measurement ID', required: true, hint: 'Ex.: G-XXXXXXXXXX' }],
    credentials: [{ key: 'apiSecret', label: 'API secret (Measurement Protocol)' }],
  },
  META_CAPI: {
    config: [
      { key: 'pixelId', label: 'Pixel / Dataset ID', required: true },
      { key: 'testEventCode', label: 'Test event code (opcional)', hint: 'Use apenas durante testes no Gerenciador de Eventos.' },
    ],
    credentials: [{ key: 'accessToken', label: 'Token de acesso da Conversions API' }],
  },
  GOOGLE_ADS_CONVERSIONS: { config: [], credentials: [] },
};

const MAPPING_HELP: Record<Provider, { placeholder: string; help: string }> = {
  GA4: { placeholder: 'generate_lead', help: 'Nome do evento no GA4 (ex.: generate_lead, qualify_lead, purchase).' },
  META_CAPI: { placeholder: 'Lead', help: 'Evento padrão da Meta (ex.: Lead, Contact, Schedule, Purchase) ou um evento personalizado.' },
  GOOGLE_ADS_CONVERSIONS: {
    placeholder: 'customers/1234567890/conversionActions/987654321',
    help: 'Resource name da ação de conversão: customers/{customerId}/conversionActions/{id}.',
  },
};

function IntegrationDialog({ open, onClose, overview, onCreated }: { open: boolean; onClose: () => void; overview?: IntegrationsOverview; onCreated: () => void }) {
  const [provider, setProvider] = React.useState<Provider>('META_CAPI');
  const [name, setName] = React.useState('');
  const [config, setConfig] = React.useState<Record<string, string>>({});
  const [creds, setCreds] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const googleAccounts = (overview?.adAccounts || []).filter((a) => a.platform === 'GOOGLE_ADS');
  const fields = PROVIDER_FIELDS[provider];

  React.useEffect(() => {
    if (open) {
      setName('');
      setConfig({});
      setCreds({});
      setError(null);
    }
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (name.trim().length < 2) return setError('Informe um nome.');
    const cfg: Record<string, string> = {};
    for (const f of fields.config) if (config[f.key]?.trim()) cfg[f.key] = config[f.key].trim();
    if (provider === 'GOOGLE_ADS_CONVERSIONS') {
      if (!config.adAccountId) return setError('Selecione a conta do Google Ads.');
      cfg.adAccountId = config.adAccountId;
    }
    const missing = fields.config.filter((f) => f.required && !cfg[f.key]).map((f) => f.label);
    const missingCreds = fields.credentials.filter((f) => !creds[f.key]?.trim()).map((f) => f.label);
    if (missing.length || missingCreds.length) return setError(`Preencha: ${[...missing, ...missingCreds].join(', ')}`);
    const credentials: Record<string, string> = {};
    for (const f of fields.credentials) credentials[f.key] = creds[f.key].trim();
    setBusy(true);
    setError(null);
    try {
      await api.post('/integrations', { provider, name: name.trim(), config: cfg, credentials });
      onCreated();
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
      title="Novo destino de conversão"
      description="Envia eventos do funil (lead, qualificação, venda...) para as plataformas de anúncio e análise."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" form="integration" loading={busy}>
            Salvar destino
          </Button>
        </>
      }
    >
      <form id="integration" onSubmit={submit} className="flex flex-col gap-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Plataforma">
          <Select
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value as Provider);
              setConfig({});
              setCreds({});
            }}
          >
            <option value="META_CAPI">Meta Conversions API</option>
            <option value="GA4">Google Analytics 4</option>
            <option value="GOOGLE_ADS_CONVERSIONS">Google Ads (conversões offline)</option>
          </Select>
        </Field>
        <Field label="Nome">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Pixel principal" />
        </Field>
        {provider === 'GOOGLE_ADS_CONVERSIONS' && (
          <Field label="Conta do Google Ads" hint="As credenciais da conta de anúncios são reutilizadas.">
            <Select value={config.adAccountId ?? ''} onChange={(e) => setConfig({ adAccountId: e.target.value })}>
              <option value="">{googleAccounts.length ? 'Selecione' : 'Conecte uma conta Google Ads na aba Anúncios'}</option>
              {googleAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.accountName ? `${a.accountName} (${formatAdAccountId(a.platform, a.externalAccountId)})` : formatAdAccountId(a.platform, a.externalAccountId)}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {fields.config.map((f) => (
          <Field key={f.key} label={f.label} hint={f.hint}>
            <Input value={config[f.key] ?? ''} onChange={(e) => setConfig((c) => ({ ...c, [f.key]: e.target.value }))} />
          </Field>
        ))}
        {fields.credentials.map((f) => (
          <Field key={f.key} label={f.label} hint="Armazenado criptografado.">
            <Input type="password" autoComplete="off" value={creds[f.key] ?? ''} onChange={(e) => setCreds((c) => ({ ...c, [f.key]: e.target.value }))} />
          </Field>
        ))}
      </form>
    </Dialog>
  );
}

/** Tipos de ação de conversão do Google Ads (ConversionActionType). */
const CONVERSION_ACTION_TYPE_LABELS: Record<string, string> = {
  UPLOAD_CLICKS: 'Importação de cliques',
  UPLOAD_CALLS: 'Importação de chamadas',
  WEBPAGE: 'Página da web',
  WEBPAGE_CODELESS: 'Página da web (sem código)',
  AD_CALL: 'Chamadas do anúncio',
  WEBSITE_CALL: 'Chamadas do site',
  CLICK_TO_CALL: 'Clique para ligar',
  GOOGLE_ANALYTICS_4_CUSTOM: 'Google Analytics 4',
  GOOGLE_ANALYTICS_4_PURCHASE: 'Google Analytics 4 (compra)',
  STORE_SALES: 'Vendas na loja',
  STORE_SALES_DIRECT_UPLOAD: 'Vendas na loja (importação)',
  SALESFORCE: 'Salesforce',
  FLOODLIGHT_ACTION: 'Floodlight',
  FLOODLIGHT_TRANSACTION: 'Floodlight (transação)',
};

const actionTypeLabel = (t: string) => CONVERSION_ACTION_TYPE_LABELS[t] ?? t;

/** Ações de conversão da conta Google Ads do destino (somente GOOGLE_ADS_CONVERSIONS). */
function useConversionActions(integration: IntegrationConfig) {
  const adAccountId = integration.provider === 'GOOGLE_ADS_CONVERSIONS' ? integration.configJson?.adAccountId : undefined;
  return useSWR<GoogleConversionAction[]>(adAccountId ? `/ad-accounts/${adAccountId}/conversion-actions` : null, {
    shouldRetryOnError: false,
    revalidateIfStale: false,
  });
}

/** Nome do evento mapeado; para Google Ads mostra o nome da ação de conversão quando disponível. */
function MappedExternalName({ integration, externalName }: { integration: IntegrationConfig; externalName: string }) {
  const { data } = useConversionActions(integration);
  const action = data?.find((a) => a.resourceName === externalName);
  if (!action) return <code className="min-w-0 flex-1 truncate text-xs">{externalName}</code>;
  return (
    <span className="min-w-0 flex-1 truncate" title={externalName}>
      {action.name} <span className="text-xs text-muted-foreground">· {actionTypeLabel(action.type)}</span>
    </span>
  );
}

function MappingForm({ integration, onCreated }: { integration: IntegrationConfig; onCreated: () => void }) {
  const toast = useToast();
  const [internalEvent, setInternalEvent] = React.useState<string>(INTERNAL_EVENTS[1]);
  const [externalName, setExternalName] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const help = MAPPING_HELP[integration.provider];
  const isGoogle = integration.provider === 'GOOGLE_ADS_CONVERSIONS';
  const actions = useConversionActions(integration);
  const uploadable = actions.data?.filter((a) => a.uploadable).length ?? 0;
  // Lista de ações quando a API do Google respondeu; senão volta ao campo de texto (resource name).
  const useActionSelect = isGoogle && !actions.error && (actions.isLoading || uploadable > 0);

  async function submit() {
    if (externalName.trim().length < 2) return toast.error(useActionSelect ? 'Selecione a ação de conversão' : 'Informe o nome externo do evento');
    setBusy(true);
    try {
      await api.post('/integrations/mappings', { integrationId: integration.id, internalEvent, externalName: externalName.trim(), enabled: true });
      setExternalName('');
      onCreated();
      toast.success('Mapeamento criado');
    } catch (err) {
      toast.error('Falha ao criar mapeamento', errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-md bg-muted/50 p-3">
      <div className="grid gap-2 sm:grid-cols-[200px_1fr_auto]">
        <Select value={internalEvent} onChange={(e) => setInternalEvent(e.target.value)} aria-label="Evento interno">
          {INTERNAL_EVENTS.map((ev) => (
            <option key={ev} value={ev}>
              {INTERNAL_EVENT_LABELS[ev] ?? ev}
            </option>
          ))}
        </Select>
        {useActionSelect ? (
          <Select value={externalName} onChange={(e) => setExternalName(e.target.value)} disabled={actions.isLoading} aria-label="Ação de conversão do Google Ads">
            <option value="">{actions.isLoading ? 'Carregando ações de conversão...' : 'Selecione a ação de conversão'}</option>
            {actions.data?.map((a) => (
              <option key={a.resourceName} value={a.resourceName} disabled={!a.uploadable}>
                {a.name} — {actionTypeLabel(a.type)}
                {a.uploadable ? '' : ' (não recebe importação)'}
              </option>
            ))}
          </Select>
        ) : (
          <Input value={externalName} onChange={(e) => setExternalName(e.target.value)} placeholder={help.placeholder} aria-label="Evento na plataforma" />
        )}
        <Button size="md" onClick={() => void submit()} loading={busy}>
          <Plus className="h-4 w-4" /> Mapear
        </Button>
      </div>
      {isGoogle && actions.error && (
        <p className="text-xs text-amber-700">Não foi possível carregar as ações de conversão ({errorMessage(actions.error)}). Informe o resource name manualmente.</p>
      )}
      {isGoogle && actions.data && uploadable === 0 && (
        <p className="text-xs text-amber-700">
          Nenhuma ação do tipo &quot;Importação de cliques&quot; nesta conta. Crie uma no Google Ads (Metas › Conversões) ou informe o resource name manualmente.
        </p>
      )}
      {useActionSelect ? (
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span>Só ações do tipo &quot;Importação de cliques&quot; recebem conversões.</span>
          <button type="button" className="inline-flex items-center gap-1 text-primary hover:underline" onClick={() => void actions.mutate()} disabled={actions.isValidating}>
            <RefreshCw className={actions.isValidating ? 'h-3 w-3 animate-spin' : 'h-3 w-3'} /> Atualizar lista
          </button>
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">{help.help}</p>
      )}
    </div>
  );
}

function ConversionsHistory({ canRetry }: { canRetry: boolean }) {
  const toast = useToast();
  const [page, setPage] = React.useState(1);
  const [eventName, setEventName] = React.useState('');
  const [deliveryStatus, setDeliveryStatus] = React.useState('');
  const [busy, setBusy] = React.useState<string | null>(null);
  const { data, error, isLoading, mutate } = useSWR<Paged<ConversionEvent>>(`/conversions${qs({ page, pageSize: 20, eventName, deliveryStatus })}`, { keepPreviousData: true });

  async function retry(id: string) {
    setBusy(id);
    try {
      await api.post(`/conversions/${id}/retry`);
      toast.success('Reenvio agendado');
      setTimeout(() => void mutate(), 4000);
    } catch (err) {
      toast.error('Falha ao reenviar', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Histórico de conversões</CardTitle>
          <p className="mt-1 text-sm text-muted-foreground">Cada evento do funil e o resultado do envio para cada destino.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Select className="h-8 w-[180px] text-xs" value={eventName} onChange={(e) => (setEventName(e.target.value), setPage(1))} aria-label="Evento">
            <option value="">Todos os eventos</option>
            {INTERNAL_EVENTS.map((ev) => (
              <option key={ev} value={ev}>
                {INTERNAL_EVENT_LABELS[ev] ?? ev}
              </option>
            ))}
          </Select>
          <Select className="h-8 w-[150px] text-xs" value={deliveryStatus} onChange={(e) => (setDeliveryStatus(e.target.value), setPage(1))} aria-label="Status de entrega">
            <option value="">Todos os status</option>
            {Object.entries(DELIVERY_STATE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </Select>
        </div>
      </CardHeader>
      {error && <Alert tone="danger" className="m-4">{errorMessage(error)}</Alert>}
      <Table>
        <THead>
          <tr>
            <TH>Evento</TH>
            <TH>Valor</TH>
            <TH>Ocorrido</TH>
            <TH>Entregas</TH>
            {canRetry && <TH />}
          </tr>
        </THead>
        <TBody>
          {isLoading && !data && <TableMessage colSpan={5}>Carregando...</TableMessage>}
          {data?.items.length === 0 && <TableMessage colSpan={5}>Nenhuma conversão registrada.</TableMessage>}
          {data?.items.map((ev) => {
            const failed = ev.deliveries.some((d) => d.deliveryStatus === 'FAILED' || d.deliveryStatus === 'REJECTED');
            return (
              <TR key={ev.id}>
                <TD>
                  <p className="font-medium">{INTERNAL_EVENT_LABELS[ev.eventName] ?? ev.eventName}</p>
                  <Link href={`/leads/${ev.leadId}`} className="text-xs text-primary hover:underline">
                    Ver lead
                  </Link>
                </TD>
                <TD className="whitespace-nowrap">{ev.conversionValue != null ? formatMoney(ev.conversionValue, ev.currency) : '—'}</TD>
                <TD className="whitespace-nowrap text-muted-foreground">{formatDateTime(ev.occurredAt)}</TD>
                <TD>
                  <div className="flex flex-col gap-1">
                    {ev.deliveries.length === 0 && <span className="text-xs text-muted-foreground">Sem destino ({ev.status})</span>}
                    {ev.deliveries.map((d) => (
                      <div key={d.id} className="flex flex-wrap items-center gap-1.5 text-xs">
                        <Badge tone={DELIVERY_STATE_LABELS[d.deliveryStatus]?.tone}>{DELIVERY_STATE_LABELS[d.deliveryStatus]?.label ?? d.deliveryStatus}</Badge>
                        <span>{PLATFORM_LABELS[d.platform] ?? d.platform}</span>
                        {d.externalName && <code className="text-muted-foreground">{d.externalName}</code>}
                        {d.attemptCount > 1 && <span className="text-muted-foreground">· {d.attemptCount} tentativas</span>}
                        {d.skipReason && <span className="text-muted-foreground">· {d.skipReason}</span>}
                      </div>
                    ))}
                  </div>
                </TD>
                {canRetry && (
                  <TD className="text-right">
                    <Button size="sm" variant={failed ? 'outline' : 'ghost'} loading={busy === ev.id} onClick={() => void retry(ev.id)} title="Reenviar">
                      <RotateCcw className="h-3.5 w-3.5" /> Reenviar
                    </Button>
                  </TD>
                )}
              </TR>
            );
          })}
        </TBody>
      </Table>
      {data && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onChange={setPage} />}
    </Card>
  );
}

export function DestinationsTab({ canReports }: { canReports: boolean }) {
  const toast = useToast();
  const { data, error, mutate } = useSWR<IntegrationsOverview>('/integrations');
  const [open, setOpen] = React.useState(false);
  const [removing, setRemoving] = React.useState<IntegrationConfig | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  async function run(key: string, fn: () => Promise<unknown>, ok: string) {
    setBusy(key);
    try {
      await fn();
      toast.success(ok);
      await mutate();
      setRemoving(null);
    } catch (err) {
      toast.error('Ação não concluída', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const adName = (id?: string) => {
    const a = data?.adAccounts.find((x) => x.id === id);
    return a ? a.accountName || a.externalAccountId : id;
  };

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Destinos de conversão</CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">Configure para onde enviar os eventos e como cada evento interno se chama em cada plataforma.</p>
          </div>
          <Button onClick={() => setOpen(true)}>
            <Plus className="h-4 w-4" /> Novo destino
          </Button>
        </CardHeader>
        {error && <Alert tone="danger" className="m-4">{errorMessage(error)}</Alert>}
        {!data && !error && <PageLoader />}
        {data?.integrations.length === 0 && <EmptyState icon={Send} title="Nenhum destino configurado" description="Adicione a Meta Conversions API, o GA4 ou conversões do Google Ads." />}
        <div className="divide-y divide-border">
          {data?.integrations.map((i) => {
            const mappings = data.mappings.filter((m) => m.integrationId === i.id);
            return (
              <CardContent key={i.id} className="flex flex-col gap-3 py-5">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-medium">{i.name}</p>
                      <Badge tone="info">{PLATFORM_LABELS[i.provider] ?? i.provider}</Badge>
                      <Badge tone={i.status === 'ACTIVE' ? 'success' : i.status === 'ERROR' ? 'danger' : 'neutral'}>
                        {i.status === 'ACTIVE' ? 'Ativo' : i.status === 'ERROR' ? 'Erro' : 'Inativo'}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {Object.entries(i.configJson || {})
                        .map(([k, v]) => `${k}: ${k === 'adAccountId' ? adName(v) : v}`)
                        .join(' · ')}
                      {' · '}Último envio com sucesso: {formatDateTime(i.lastSuccessAt)}
                    </p>
                    {i.statusReason && <p className="mt-0.5 text-xs text-red-600">{i.statusReason}</p>}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    loading={busy === `st:${i.id}`}
                    onClick={() =>
                      void run(`st:${i.id}`, () => api.patch(`/integrations/${i.id}`, { status: i.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' }), i.status === 'ACTIVE' ? 'Destino desativado' : 'Destino ativado')
                    }
                  >
                    {i.status === 'ACTIVE' ? 'Desativar' : 'Ativar'}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setRemoving(i)} aria-label="Remover destino">
                    <Trash2 className="h-4 w-4 text-danger" />
                  </Button>
                </div>
                <div>
                  <p className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Mapeamento de eventos</p>
                  {mappings.length === 0 && <p className="mb-2 text-sm text-muted-foreground">Nenhum evento mapeado — nada será enviado para este destino.</p>}
                  <ul className="mb-3 flex flex-col gap-1">
                    {mappings.map((m) => (
                      <li key={m.id} className="flex items-center gap-2 text-sm">
                        <span className="font-medium">{INTERNAL_EVENT_LABELS[m.internalEvent] ?? m.internalEvent}</span>
                        <span className="text-muted-foreground">→</span>
                        <MappedExternalName integration={i} externalName={m.externalName} />
                        {!m.enabled && <Badge>Desativado</Badge>}
                        <button
                          type="button"
                          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-danger"
                          aria-label="Remover mapeamento"
                          onClick={() => void run(`map:${m.id}`, () => api.delete(`/integrations/mappings/${m.id}`), 'Mapeamento removido')}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                  <MappingForm integration={i} onCreated={() => void mutate()} />
                </div>
              </CardContent>
            );
          })}
        </div>
      </Card>

      {canReports && <ConversionsHistory canRetry />}

      <IntegrationDialog open={open} onClose={() => setOpen(false)} overview={data} onCreated={() => (toast.success('Destino criado', 'Agora mapeie os eventos que serão enviados.'), void mutate())} />
      <ConfirmDialog
        open={!!removing}
        onClose={() => setRemoving(null)}
        loading={!!busy}
        danger
        title="Remover destino"
        confirmLabel="Remover"
        description={`O destino "${removing?.name}" e seus mapeamentos serão removidos. Novos eventos não serão mais enviados para ele.`}
        onConfirm={() => removing && run(`rm:${removing.id}`, () => api.delete(`/integrations/${removing.id}`), 'Destino removido')}
      />
    </div>
  );
}
