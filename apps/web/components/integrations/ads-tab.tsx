'use client';

import * as React from 'react';
import useSWR from 'swr';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Copy, Facebook, KeyRound, Megaphone, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime } from '@/lib/format';
import { PLATFORM_LABELS } from '@/lib/labels';
import type { AdAccount, AdOAuthProvider, AdOAuthProviders, IntegrationsOverview } from '@/lib/types';
import { copyToClipboard } from '@/lib/utils';
import { ConnectionBadge } from '@/components/status';
import { Alert, Badge, Button, Card, CardContent, CardHeader, CardTitle, ConfirmDialog, Dialog, EmptyState, Field, Input, PageLoader, Select } from '@/components/ui';
import { useToast } from '@/components/ui/toast';
import { AdOAuthAccountsDialog, formatAdAccountId, OAUTH_ERROR_MESSAGES, OAUTH_PROVIDER_LABELS, providerForPlatform } from './ad-oauth-dialog';

// Tipos mantidos aqui por compatibilidade; a definição fica em lib/types.
export type { AdAccount, ConversionMapping, IntegrationConfig, IntegrationsOverview } from '@/lib/types';

const GOOGLE_FIELDS = [
  { key: 'developerToken', label: 'Developer token', required: true },
  { key: 'clientId', label: 'OAuth Client ID', required: true },
  { key: 'clientSecret', label: 'OAuth Client Secret', required: true, secret: true },
  { key: 'refreshToken', label: 'Refresh token', required: true, secret: true },
  { key: 'loginCustomerId', label: 'Login customer ID (MCC, opcional)', required: false },
];
const META_FIELDS = [{ key: 'accessToken', label: 'Token de acesso (System User)', required: true, secret: true }];

/** Aviso de expiração quando faltam 10 dias ou menos. */
const EXPIRY_WARNING_DAYS = 10;
const dayMonthFmt = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' });

function expiryInfo(a: AdAccount): { expired: boolean; label: string } | null {
  if (!a.credentialsExpireAt) return null;
  const at = new Date(a.credentialsExpireAt);
  if (Number.isNaN(at.getTime())) return null;
  const diff = at.getTime() - Date.now();
  if (diff <= 0) return { expired: true, label: 'Conexão expirada — reconecte' };
  if (diff <= EXPIRY_WARNING_DAYS * 86_400_000) return { expired: false, label: `Conexão expira em ${dayMonthFmt.format(at)} — reconecte` };
  return null;
}

function GoogleMark() {
  return (
    <span aria-hidden className="flex h-4 w-4 items-center justify-center rounded-full bg-white text-[11px] leading-none font-bold text-[#4285F4]">
      G
    </span>
  );
}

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
      title="Inserir credenciais manualmente"
      description="Opção avançada: use se preferir informar as credenciais da API em vez de fazer login. O investimento das campanhas é sincronizado diariamente (últimos 30 dias na primeira sincronização)."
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

/** Caixa só para o Super Admin: o que falta configurar para o login Google/Facebook funcionar. */
function OAuthSetupHelp({ providers }: { providers: AdOAuthProviders }) {
  const toast = useToast();
  const pending = (Object.keys(OAUTH_PROVIDER_LABELS) as AdOAuthProvider[]).filter((p) => providers[p] && !providers[p].enabled);
  if (!pending.length) return null;

  async function copy(text: string) {
    if (await copyToClipboard(text)) toast.success('Copiado');
    else toast.error('Não foi possível copiar');
  }

  return (
    <CardContent className="border-b border-border">
      <Alert tone="info" title="Configuração do login (visível só para o Super Admin)">
        <div className="flex flex-col gap-3">
          {pending.map((p) => {
            const st = providers[p];
            return (
              <div key={p}>
                <p className="font-medium">Login com {OAUTH_PROVIDER_LABELS[p]}</p>
                {st.missing.length > 0 && (
                  <p className="mt-1">
                    Defina no Coolify as variáveis:{' '}
                    {st.missing.map((v, i) => (
                      <React.Fragment key={v}>
                        {i > 0 && ', '}
                        <code className="rounded bg-white/70 px-1 py-0.5 text-xs">{v}</code>
                      </React.Fragment>
                    ))}
                    .
                  </p>
                )}
                {st.redirectUri && (
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <span>URL de retorno a cadastrar no {p === 'google' ? 'Google Cloud (OAuth)' : 'app da Meta (Login do Facebook)'}:</span>
                    <code className="rounded bg-white/70 px-1 py-0.5 text-xs break-all">{st.redirectUri}</code>
                    <Button size="sm" variant="outline" onClick={() => void copy(st.redirectUri)}>
                      <Copy className="h-3.5 w-3.5" /> Copiar
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
          <p className="text-xs">Depois de salvar as variáveis, reinicie a API para o botão de login ficar disponível.</p>
        </div>
      </Alert>
    </CardContent>
  );
}

export function AdsTab() {
  const toast = useToast();
  const { me, can } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const canManage = can('integrations.manage');
  const { data, error, mutate } = useSWR<IntegrationsOverview>('/integrations');
  const { data: providers } = useSWR<AdOAuthProviders>(canManage ? '/ad-oauth/providers' : null);
  const [open, setOpen] = React.useState(false);
  const [removing, setRemoving] = React.useState<AdAccount | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [oauthFailure, setOauthFailure] = React.useState<{ title: string; description: string } | null>(null);

  const pendingId = canManage ? params.get('oauth') : null;
  const oauthError = params.get('oauth_error');
  const handledError = React.useRef<string | null>(null);

  const clearOAuthQuery = React.useCallback(() => {
    router.replace(`${pathname}?tab=ads`, { scroll: false });
  }, [router, pathname]);

  React.useEffect(() => {
    if (!oauthError) {
      handledError.current = null;
      return;
    }
    if (handledError.current === oauthError) return;
    handledError.current = oauthError;
    const msg = OAUTH_ERROR_MESSAGES[oauthError] ?? { title: 'Não foi possível conectar a conta', description: 'Tente novamente.' };
    toast.error(msg.title, msg.description);
    setOauthFailure(msg);
    clearOAuthQuery();
  }, [oauthError, toast, clearOAuthQuery]);

  /** Provedor habilitado? Enquanto carrega (ou se a consulta falhar) deixa tentar: a API responde com a mensagem. */
  const enabled = (p: AdOAuthProvider) => providers?.[p]?.enabled ?? true;

  async function startOAuth(p: AdOAuthProvider) {
    setBusy(`oauth:${p}`);
    setOauthFailure(null);
    try {
      const { url } = await api.post<{ url: string }>(`/ad-oauth/${p}/start`);
      window.location.assign(url);
      // Mantém o botão em carregamento enquanto o navegador sai da página.
    } catch (err) {
      toast.error(`Não foi possível iniciar o login com ${OAUTH_PROVIDER_LABELS[p]}`, errorMessage(err));
      setBusy(null);
    }
  }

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

  const oauthBusy = busy?.startsWith('oauth:') ?? false;

  return (
    <Card>
      <CardHeader>
        <div className="min-w-0 flex-1">
          <CardTitle>Contas de anúncio</CardTitle>
          <p className="mt-1 text-sm text-muted-foreground">Importa campanhas e investimento para calcular CPL, custo por venda e ROAS.</p>
        </div>
        {canManage && (
          <div className="flex flex-col items-start gap-1.5 sm:items-end">
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void startOAuth('google')} loading={busy === 'oauth:google'} disabled={!enabled('google') || oauthBusy}>
                {busy !== 'oauth:google' && <GoogleMark />} Conectar com Google
              </Button>
              <Button onClick={() => void startOAuth('meta')} loading={busy === 'oauth:meta'} disabled={!enabled('meta') || oauthBusy}>
                {busy !== 'oauth:meta' && <Facebook className="h-4 w-4" />} Conectar com Facebook
              </Button>
            </div>
            {!enabled('google') && <p className="text-xs text-muted-foreground">Login com Google não configurado</p>}
            {!enabled('meta') && <p className="text-xs text-muted-foreground">Login com Facebook não configurado</p>}
            <Button variant="link" size="sm" onClick={() => setOpen(true)}>
              <KeyRound className="h-3.5 w-3.5" /> Inserir credenciais manualmente (avançado)
            </Button>
          </div>
        )}
      </CardHeader>
      {canManage && me?.user.isSuperAdmin && providers && <OAuthSetupHelp providers={providers} />}
      {oauthFailure && (
        <CardContent className="border-b border-border">
          <Alert tone="warning" title={oauthFailure.title}>
            {oauthFailure.description}
          </Alert>
        </CardContent>
      )}
      {error && <Alert tone="danger" className="m-4">{errorMessage(error)}</Alert>}
      {!data && !error && <PageLoader />}
      {data?.adAccounts.length === 0 && (
        <EmptyState icon={Megaphone} title="Nenhuma conta de anúncios" description="Conecte o Google Ads ou o Meta Ads fazendo login com a sua conta Google ou Facebook." />
      )}
      <ul className="divide-y divide-border">
        {data?.adAccounts.map((a) => {
          const provider = providerForPlatform(a.platform);
          const isOAuth = a.authMethod === 'OAUTH';
          const expiry = expiryInfo(a);
          const canReconnect = canManage && (isOAuth || a.connectionStatus === 'ERROR' || !!expiry);
          return (
            <li key={a.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium">{a.accountName || formatAdAccountId(a.platform, a.externalAccountId)}</p>
                  <Badge tone={a.platform === 'GOOGLE_ADS' ? 'info' : 'purple'}>{PLATFORM_LABELS[a.platform]}</Badge>
                  <ConnectionBadge status={a.connectionStatus} />
                  <Badge tone={isOAuth ? 'primary' : 'neutral'} title={isOAuth ? 'Conectada pelo login' : 'Credenciais informadas manualmente'}>
                    {isOAuth ? `Login ${OAUTH_PROVIDER_LABELS[provider]}` : 'Manual'}
                  </Badge>
                </div>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  ID {formatAdAccountId(a.platform, a.externalAccountId)} · {a.currency} · Última sincronização: {formatDateTime(a.lastSyncAt)}
                </p>
                {a.connectedIdentity && (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Conectado como {a.connectedIdentity}
                    {a.connectedAt ? ` em ${formatDate(a.connectedAt)}` : ''}
                  </p>
                )}
                {expiry && <p className={expiry.expired ? 'mt-0.5 text-xs font-medium text-red-600' : 'mt-0.5 text-xs font-medium text-amber-700'}>{expiry.label}</p>}
                {a.statusReason && <p className="mt-0.5 text-xs text-red-600">{a.statusReason}</p>}
              </div>
              {canReconnect && (
                <Button
                  size="sm"
                  variant={a.connectionStatus === 'ERROR' || expiry ? 'primary' : 'outline'}
                  loading={busy === `oauth:${provider}`}
                  disabled={!enabled(provider) || oauthBusy}
                  title={enabled(provider) ? `Fazer login com ${OAUTH_PROVIDER_LABELS[provider]} novamente` : `Login com ${OAUTH_PROVIDER_LABELS[provider]} não configurado`}
                  onClick={() => void startOAuth(provider)}
                >
                  <RotateCcw className="h-4 w-4" /> Reconectar
                </Button>
              )}
              {canManage && (
                <>
                  <Button size="sm" variant="outline" loading={busy === a.id} onClick={() => void sync(a)}>
                    <RefreshCw className="h-4 w-4" /> Sincronizar
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setRemoving(a)} aria-label="Remover conta">
                    <Trash2 className="h-4 w-4 text-danger" />
                  </Button>
                </>
              )}
            </li>
          );
        })}
      </ul>
      {canManage && (
        <>
          <AdAccountDialog open={open} onClose={() => setOpen(false)} onCreated={() => (toast.success('Conta conectada', 'A primeira sincronização foi agendada.'), void mutate())} />
          <AdOAuthAccountsDialog
            pendingId={pendingId}
            onClose={clearOAuthQuery}
            onConnected={() => {
              void mutate();
              clearOAuthQuery();
            }}
            onRetry={(p) => void startOAuth(p)}
          />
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
        </>
      )}
    </Card>
  );
}
