'use client';

import * as React from 'react';
import useSWR from 'swr';
import { Search } from 'lucide-react';
import { api, ApiError, errorMessage } from '@/lib/api';
import type { AdAccount, AdOAuthPending, AdOAuthPendingAccount, AdOAuthProvider, AdPlatform } from '@/lib/types';
import { Alert, Badge, Button, Checkbox, Dialog, EmptyState, Input, PageLoader } from '@/components/ui';
import { useToast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';

/** Máximo de contas por chamada de conexão (limite da API). */
const MAX_CONNECT = 50;
const EXPIRED_MESSAGE = 'Conexão expirada. Faça o login novamente.';

export const OAUTH_PROVIDER_LABELS: Record<AdOAuthProvider, string> = { google: 'Google', meta: 'Facebook' };

export function providerForPlatform(platform: AdPlatform): AdOAuthProvider {
  return platform === 'GOOGLE_ADS' ? 'google' : 'meta';
}

/** Google: 123-456-7890 · Meta: act_<id>. */
export function formatAdAccountId(platform: AdPlatform | AdOAuthProvider, id: string): string {
  if (platform === 'GOOGLE_ADS' || platform === 'google') {
    const digits = id.replace(/\D/g, '');
    return digits.length === 10 ? `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}` : id;
  }
  return id.startsWith('act_') ? id : `act_${id}`;
}

/** Status da conta na Meta (account_status). 1 = ativa. */
const META_ACCOUNT_STATUS: Record<number, string> = {
  2: 'desativada',
  3: 'pagamento pendente',
  7: 'em análise de risco',
  8: 'acerto pendente',
  9: 'em período de carência',
  100: 'encerramento pendente',
  101: 'encerrada',
};

/** Mensagens para `?oauth_error=<code>` no retorno do login. */
export const OAUTH_ERROR_MESSAGES: Record<string, { title: string; description: string }> = {
  expired: { title: 'O link de login expirou', description: 'Tente conectar novamente.' },
  invalid: { title: 'Retorno de login inválido', description: 'Comece a conexão novamente pelo botão desta página.' },
  denied: { title: 'Login cancelado', description: 'O acesso foi cancelado ou a permissão foi negada.' },
  scope: {
    title: 'Permissão não concedida',
    description: 'A permissão de acesso ao Google Ads não foi concedida. Conecte de novo e marque a caixa de permissão na tela do Google.',
  },
  exchange_failed: {
    title: 'Não foi possível concluir o login',
    description: 'O login foi feito, mas não conseguimos ler as contas de anúncio (ex.: developer token do Google Ads sem aprovação). Tente novamente ou fale com o administrador.',
  },
  no_accounts: { title: 'Nenhuma conta de anúncio encontrada', description: 'Esse login não tem acesso a nenhuma conta de anúncio. Entre com outro usuário ou peça acesso à conta.' },
};

function defaultSelection(accounts: AdOAuthPendingAccount[]): Set<string> {
  const fresh = accounts.filter((a) => !a.alreadyConnected).map((a) => a.externalAccountId);
  // Sem contas novas: provavelmente é uma reconexão, então pré-seleciona as já conectadas.
  const ids = fresh.length ? fresh : accounts.map((a) => a.externalAccountId);
  return new Set(ids.slice(0, MAX_CONNECT));
}

function AccountRow({ account, provider, checked, onToggle }: { account: AdOAuthPendingAccount; provider: AdOAuthProvider; checked: boolean; onToggle: () => void }) {
  const inactive = provider === 'meta' && account.accountStatus != null && account.accountStatus !== 1;
  const viaMcc =
    provider === 'google' && account.loginCustomerId && account.loginCustomerId.replace(/\D/g, '') !== account.externalAccountId.replace(/\D/g, '')
      ? formatAdAccountId('google', account.loginCustomerId)
      : null;
  return (
    <li>
      <label className={cn('flex cursor-pointer items-start gap-3 px-3 py-3 hover:bg-muted/60', checked && 'bg-muted/40')}>
        <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 rounded border-border accent-[var(--color-primary)]" checked={checked} onChange={onToggle} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium">{account.name || formatAdAccountId(provider, account.externalAccountId)}</span>
            {account.alreadyConnected && (
              <Badge tone="warning" title="As credenciais desta conta serão substituídas pelas deste login.">
                já conectada · será reconectada
              </Badge>
            )}
            {account.testAccount && <Badge tone="info">conta de teste</Badge>}
            {inactive && <Badge tone="danger">{META_ACCOUNT_STATUS[account.accountStatus as number] ?? 'inativa'}</Badge>}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            ID {formatAdAccountId(provider, account.externalAccountId)}
            {account.currency ? ` · ${account.currency}` : ''}
            {account.businessName ? ` · ${account.businessName}` : ''}
            {viaMcc ? ` · via MCC ${viaMcc}` : ''}
          </p>
          {account.warning && <p className="mt-0.5 text-xs text-amber-700">{account.warning}</p>}
        </div>
      </label>
    </li>
  );
}

/**
 * Passo final do login Google/Facebook: escolhe quais contas de anúncio do
 * login serão conectadas à empresa.
 */
export function AdOAuthAccountsDialog({
  pendingId,
  onClose,
  onConnected,
  onRetry,
}: {
  pendingId: string | null;
  onClose: () => void;
  onConnected: (accounts: AdAccount[]) => void;
  /** Recomeça o login (quando a conexão pendente expirou). */
  onRetry?: (provider: AdOAuthProvider) => void;
}) {
  const toast = useToast();
  const { data, error, isLoading } = useSWR<AdOAuthPending>(pendingId ? `/ad-oauth/pending/${pendingId}` : null, {
    revalidateOnFocus: false,
    revalidateIfStale: false,
    shouldRetryOnError: false,
  });
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [search, setSearch] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [submitExpired, setSubmitExpired] = React.useState(false);
  const lastProvider = React.useRef<AdOAuthProvider | null>(null);

  React.useEffect(() => {
    if (data) {
      setSelected(defaultSelection(data.accounts));
      lastProvider.current = data.provider;
    }
  }, [data]);

  React.useEffect(() => {
    setSearch('');
    setSubmitError(null);
    setSubmitExpired(false);
  }, [pendingId]);

  const expired = error instanceof ApiError && error.status === 404;
  const provider = data?.provider ?? 'google';
  const accounts = data?.accounts ?? [];
  const term = search.trim().toLowerCase();
  const visible = term
    ? accounts.filter(
        (a) =>
          (a.name || '').toLowerCase().includes(term) ||
          a.externalAccountId.includes(term.replace(/[^0-9a-z_]/g, '')) ||
          formatAdAccountId(provider, a.externalAccountId).toLowerCase().includes(term) ||
          (a.businessName || '').toLowerCase().includes(term),
      )
    : accounts;
  const allVisibleSelected = visible.length > 0 && visible.every((a) => selected.has(a.externalAccountId));
  const count = selected.size;
  const tooMany = count > MAX_CONNECT;
  const reconnecting = accounts.filter((a) => a.alreadyConnected && selected.has(a.externalAccountId)).length;

  function toggle(id: string) {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setSelected((s) => {
      const next = new Set(s);
      if (allVisibleSelected) for (const a of visible) next.delete(a.externalAccountId);
      else for (const a of visible) next.add(a.externalAccountId);
      return next;
    });
  }

  const done = React.useRef(false);
  React.useEffect(() => {
    done.current = false;
  }, [pendingId]);

  async function connect() {
    if (!pendingId || !count || tooMany || done.current) return;
    setBusy(true);
    setSubmitError(null);
    try {
      const created = await api.post<AdAccount[]>(`/ad-oauth/pending/${pendingId}/connect`, { externalAccountIds: [...selected] });
      // Conexão consumida: impede um segundo envio (que voltaria como "expirada").
      done.current = true;
      const n = Array.isArray(created) ? created.length : count;
      toast.success(n === 1 ? 'Conta conectada' : `${n} contas conectadas`, 'A primeira sincronização foi agendada.');
      onConnected(Array.isArray(created) ? created : []);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setSubmitExpired(true);
        setSubmitError(EXPIRED_MESSAGE);
      } else setSubmitError(errorMessage(err));
    } finally {
      if (!done.current) setBusy(false);
    }
  }

  const retryProvider = data?.provider ?? lastProvider.current;
  const showRetry = !!onRetry && !!retryProvider && (expired || submitExpired);

  return (
    <Dialog
      open={!!pendingId}
      onClose={onClose}
      size="lg"
      title="Escolha as contas de anúncio"
      description={
        data?.identity
          ? `Conectado como ${data.identity} (${OAUTH_PROVIDER_LABELS[provider]}). Selecione as contas que serão usadas nesta empresa.`
          : 'Selecione as contas que serão usadas nesta empresa.'
      }
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {expired ? 'Fechar' : 'Cancelar'}
          </Button>
          {showRetry && retryProvider ? (
            <Button onClick={() => onRetry?.(retryProvider)}>Fazer login novamente</Button>
          ) : (
            !expired && (
              <Button onClick={() => void connect()} loading={busy} disabled={!data || !count || tooMany}>
                {count === 1 ? 'Conectar 1 conta' : `Conectar ${count} contas`}
              </Button>
            )
          )}
        </>
      }
    >
      {isLoading && <PageLoader />}
      {expired && <Alert tone="warning">{EXPIRED_MESSAGE}</Alert>}
      {error && !expired && <Alert tone="danger">{errorMessage(error)}</Alert>}
      {data && (
        <div className="flex flex-col gap-3">
          {submitError && <Alert tone="danger">{submitError}</Alert>}
          {accounts.length === 0 ? (
            <EmptyState title="Nenhuma conta de anúncio encontrada" description="Esse login não tem acesso a nenhuma conta de anúncio." />
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Checkbox
                  label={term ? `Selecionar as ${visible.length} exibidas` : `Selecionar todas (${accounts.length})`}
                  checked={allVisibleSelected}
                  onChange={toggleAll}
                  disabled={visible.length === 0}
                />
                {accounts.length > 8 && (
                  <div className="relative w-full sm:w-64">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input className="pl-8" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar por nome ou ID" aria-label="Buscar contas" />
                  </div>
                )}
              </div>
              <ul className="divide-y divide-border overflow-hidden rounded-md border border-border">
                {visible.map((a) => (
                  <AccountRow key={a.externalAccountId} account={a} provider={provider} checked={selected.has(a.externalAccountId)} onToggle={() => toggle(a.externalAccountId)} />
                ))}
                {visible.length === 0 && <li className="px-3 py-4 text-center text-sm text-muted-foreground">Nenhuma conta corresponde à busca.</li>}
              </ul>
              {tooMany && <Alert tone="warning">Selecione no máximo {MAX_CONNECT} contas por vez.</Alert>}
              {reconnecting > 0 && !tooMany && (
                <p className="text-xs text-muted-foreground">
                  {reconnecting === 1 ? '1 conta selecionada já está conectada' : `${reconnecting} contas selecionadas já estão conectadas`} — as credenciais serão substituídas pelas deste login.
                </p>
              )}
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}
