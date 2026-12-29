'use client';

import * as React from 'react';
import useSWR from 'swr';
import { Megaphone, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { api, ApiError, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { PLATFORM_LABELS } from '@/lib/labels';
import { ConnectionBadge } from '@/components/status';
import { Alert, Badge, Button, Card, CardHeader, CardTitle, ConfirmDialog, Dialog, EmptyState, Field, Input, PageLoader, Select } from '@/components/ui';
import { useToast } from '@/components/ui/toast';

export interface AdAccount {
  id: string;
  platform: 'GOOGLE_ADS' | 'META_ADS';
  externalAccountId: string;
  accountName: string | null;
  currency: string;
  connectionStatus: string;
  statusReason: string | null;
  lastSyncAt: string | null;
  createdAt: string;
}

export interface IntegrationConfig {
  id: string;
  provider: 'GA4' | 'META_CAPI' | 'GOOGLE_ADS_CONVERSIONS';
  name: string;
  configJson: Record<string, string>;
  status: 'ACTIVE' | 'INACTIVE' | 'ERROR';
  statusReason: string | null;
  lastSyncAt: string | null;
  lastSuccessAt: string | null;
  createdAt: string;
}

export interface ConversionMapping {
  id: string;
  integrationId: string;
  internalEvent: string;
  externalName: string;
  enabled: boolean;
}

export interface IntegrationsOverview {
  integrations: IntegrationConfig[];
  adAccounts: AdAccount[];
  mappings: ConversionMapping[];
}

const GOOGLE_FIELDS = [
  { key: 'developerToken', label: 'Developer token', required: true },
  { key: 'clientId', label: 'OAuth Client ID', required: true },
  { key: 'clientSecret', label: 'OAuth Client Secret', required: true, secret: true },
  { key: 'refreshToken', label: 'Refresh token', required: true, secret: true },
  { key: 'loginCustomerId', label: 'Login customer ID (MCC, opcional)', required: false },
];
const META_FIELDS = [{ key: 'accessToken', label: 'Token de acesso (System User)', required: true, secret: true }];

function AdAccountDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const [platform, setPlatform] = React.useState<'GOOGLE_ADS' | 'META_ADS'>('GOOGLE_ADS');
  const [externalAccountId, setExternal] = React.useState('');
  const [accountName, setAccountName] = React.useState('');
  const [currency, setCurrency] = React.useState('BRL');
  const [creds, setCreds] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const fields = platform === 'GOOGLE_ADS' ? GOOGLE_FIELDS : META_FIELDS;

  React.useEffect(() => {
    if (open) {
      setExternal('');
      setAccountName('');
      setCurrency('BRL');
      setCreds({});
      setError(null);
    }
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const missing = fields.filter((f) => f.required && !creds[f.key]?.trim()).map((f) => f.label);
    if (externalAccountId.trim().length < 3) return setError('Informe o ID da conta de anúncios.');
    if (missing.length) return setError(`Preencha: ${missing.join(', ')}`);
    const credentials: Record<string, string> = {};
    for (const f of fields) if (creds[f.key]?.trim()) credentials[f.key] = creds[f.key].trim().replace(/-/g, f.key === 'loginCustomerId' ? '' : '-');
    setBusy(true);
    setError(null);
    try {
      await api.post('/ad-accounts', {
        platform,
        externalAccountId: externalAccountId.trim(),
        ...(accountName.trim() ? { accountName: accountName.trim() } : {}),
        currency: currency.trim().toUpperCase(),
        credentials,
      });
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? errorMessage(err) : 'Erro ao salvar');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Conectar conta de anúncios"
      description="O investimento das campanhas é sincronizado diariamente (últimos 30 dias na primeira sincronização)."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" form="ad-account" loading={busy}>
            Conectar
          </Button>
        </>
      }
    >
      <form id="ad-account" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {error && <Alert tone="danger" className="sm:col-span-2">{error}</Alert>}
        <Field label="Plataforma">
          <Select value={platform} onChange={(e) => (setPlatform(e.target.value as typeof platform), setCreds({}))}>
            <option value="GOOGLE_ADS">Google Ads</option>
            <option value="META_ADS">Meta Ads</option>
          </Select>
        </Field>
        <Field label={platform === 'GOOGLE_ADS' ? 'Customer ID' : 'ID da conta de anúncios'} hint={platform === 'GOOGLE_ADS' ? 'Ex.: 123-456-7890' : 'Ex.: act_1234567890'}>
          <Input value={externalAccountId} onChange={(e) => setExternal(e.target.value)} />
        </Field>
        <Field label="Nome (opcional)">
          <Input value={accountName} onChange={(e) => setAccountName(e.target.value)} />
        </Field>
        <Field label="Moeda">
          <Input value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value)} />
        </Field>
        {fields.map((f) => (
          <Field key={f.key} label={f.label} className={f.key === 'accessToken' ? 'sm:col-span-2' : undefined}>
            <Input
              type={f.secret ? 'password' : 'text'}
              autoComplete="off"
              value={creds[f.key] ?? ''}
              onChange={(e) => setCreds((c) => ({ ...c, [f.key]: e.target.value }))}
            />
          </Field>
        ))}
        <p className="text-xs text-muted-foreground sm:col-span-2">As credenciais são armazenadas criptografadas e nunca são exibidas novamente.</p>
      </form>
    </Dialog>
  );
}

export function AdsTab() {
  const toast = useToast();
  const { data, error, mutate } = useSWR<IntegrationsOverview>('/integrations');
  const [open, setOpen] = React.useState(false);
  const [removing, setRemoving] = React.useState<AdAccount | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  async function sync(a: AdAccount) {
    setBusy(a.id);
    try {
      await api.post(`/ad-accounts/${a.id}/sync`);
      toast.success('Sincronização iniciada', 'Os dados serão atualizados em alguns minutos.');
    } catch (err) {
      toast.error('Falha ao sincronizar', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!removing) return;
    setBusy('remove');
    try {
      await api.delete(`/ad-accounts/${removing.id}`);
      toast.success('Conta removida');
      setRemoving(null);
      await mutate();
    } catch (err) {
      toast.error('Falha ao remover', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Contas de anúncio</CardTitle>
          <p className="mt-1 text-sm text-muted-foreground">Importa campanhas e investimento para calcular CPL, custo por venda e ROAS.</p>
        </div>
        <Button onClick={() => setOpen(true)}>
          <Plus className="h-4 w-4" /> Conectar conta
        </Button>
      </CardHeader>
      {error && <Alert tone="danger" className="m-4">{errorMessage(error)}</Alert>}
      {!data && !error && <PageLoader />}
      {data?.adAccounts.length === 0 && <EmptyState icon={Megaphone} title="Nenhuma conta de anúncios" description="Conecte o Google Ads ou o Meta Ads." />}
      <ul className="divide-y divide-border">
        {data?.adAccounts.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium">{a.accountName || a.externalAccountId}</p>
                <Badge tone={a.platform === 'GOOGLE_ADS' ? 'info' : 'purple'}>{PLATFORM_LABELS[a.platform]}</Badge>
                <ConnectionBadge status={a.connectionStatus} />
              </div>
              <p className="mt-0.5 text-sm text-muted-foreground">
                ID {a.externalAccountId} · {a.currency} · Última sincronização: {formatDateTime(a.lastSyncAt)}
              </p>
              {a.statusReason && <p className="mt-0.5 text-xs text-red-600">{a.statusReason}</p>}
            </div>
            <Button size="sm" variant="outline" loading={busy === a.id} onClick={() => void sync(a)}>
              <RefreshCw className="h-4 w-4" /> Sincronizar
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setRemoving(a)} aria-label="Remover conta">
              <Trash2 className="h-4 w-4 text-danger" />
            </Button>
          </li>
        ))}
      </ul>
      <AdAccountDialog open={open} onClose={() => setOpen(false)} onCreated={() => (toast.success('Conta conectada', 'A primeira sincronização foi agendada.'), void mutate())} />
      <ConfirmDialog
        open={!!removing}
        onClose={() => setRemoving(null)}
        onConfirm={remove}
        loading={busy === 'remove'}
        danger
        title="Remover conta de anúncios"
        confirmLabel="Remover"
        description="As campanhas e métricas importadas desta conta deixarão de ser atualizadas."
      />
    </Card>
  );
}
