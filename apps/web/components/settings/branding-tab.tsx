'use client';

import * as React from 'react';
import useSWR from 'swr';
import { Copy, ExternalLink, Globe, ImageUp, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { CUSTOM_DOMAIN_STATUS_LABELS, customDomainSchema, type CustomDomainStatus } from '@lead/shared';
import { api, apiFetch, errorMessage, parseError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { brandCssVars, isHexColor } from '@/lib/color';
import { formatDateTime } from '@/lib/format';
import type { CustomDomainState, TenantBranding } from '@/lib/types';
import { copyToClipboard } from '@/lib/utils';
import { ColorPicker } from '@/components/color-picker';
import {
  Alert,
  Badge,
  type BadgeTone,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  Field,
  Input,
  PageLoader,
} from '@/components/ui';
import { useToast } from '@/components/ui/toast';

const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const LOGO_MAX = 1024 * 1024;

export const DOMAIN_STATUS_TONES: Record<CustomDomainStatus, BadgeTone> = {
  PENDING_DNS: 'warning',
  PENDING_ACTIVATION: 'info',
  ACTIVE: 'success',
  ERROR: 'danger',
};

export function DomainStatusBadge({ status }: { status: CustomDomainStatus | null | undefined }) {
  if (!status) return <Badge>Não configurado</Badge>;
  return <Badge tone={DOMAIN_STATUS_TONES[status] ?? 'neutral'}>{CUSTOM_DOMAIN_STATUS_LABELS[status] ?? status}</Badge>;
}

function CopyButton({ value, label = 'Copiar' }: { value: string; label?: string }) {
  const toast = useToast();
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-label={label}
      title={label}
      onClick={async () => {
        if (await copyToClipboard(value)) toast.success('Copiado');
        else toast.error('Não foi possível copiar');
      }}
    >
      <Copy className="h-3.5 w-3.5" />
    </Button>
  );
}

// ------------------------------------------------------------------ logo
function LogoCard({ branding, manage, onChange }: { branding: TenantBranding; manage: boolean; onChange: (b: TenantBranding) => void }) {
  const toast = useToast();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [busy, setBusy] = React.useState<'upload' | 'remove' | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState(false);

  async function upload(file: File) {
    setError(null);
    if (!LOGO_TYPES.includes(file.type)) return setError('Formato não suportado. Envie PNG, JPG ou WEBP (SVG não é aceito).');
    if (file.size > LOGO_MAX) return setError('Arquivo maior que 1 MB. Reduza a imagem e tente novamente.');
    setBusy('upload');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiFetch('/tenant/branding/logo', { method: 'POST', body: fd });
      if (!res.ok) throw await parseError(res);
      onChange((await res.json()) as TenantBranding);
      toast.success('Logotipo atualizado');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  async function remove() {
    setBusy('remove');
    try {
      onChange(await api.delete<TenantBranding>('/tenant/branding/logo'));
      toast.success('Logotipo removido');
      setConfirm(false);
    } catch (err) {
      toast.error('Não foi possível remover', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Logotipo</CardTitle>
          <CardDescription>Aparece no menu do painel e na tela de login do domínio próprio. PNG, JPG ou WEBP de até 1 MB; prefira imagens horizontais com fundo transparente.</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex h-20 w-48 items-center justify-center overflow-hidden rounded-md border border-dashed border-border bg-muted/40 p-2">
            {branding.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={branding.logoUrl} alt={`Logotipo de ${branding.name}`} className="max-h-full max-w-full object-contain" />
            ) : (
              <span className="text-xs text-muted-foreground">Sem logotipo</span>
            )}
          </div>
          {manage && (
            <div className="flex flex-wrap gap-2">
              <input
                ref={inputRef}
                type="file"
                accept={LOGO_TYPES.join(',')}
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void upload(f);
                }}
              />
              <Button variant="outline" loading={busy === 'upload'} disabled={!!busy} onClick={() => inputRef.current?.click()}>
                <ImageUp className="h-4 w-4" /> {branding.logoUrl ? 'Trocar logotipo' : 'Enviar logotipo'}
              </Button>
              {branding.logoUrl && (
                <Button variant="ghost" disabled={!!busy} onClick={() => setConfirm(true)}>
                  <Trash2 className="h-4 w-4 text-danger" /> Remover
                </Button>
              )}
            </div>
          )}
        </div>
      </CardContent>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={remove}
        loading={busy === 'remove'}
        danger
        title="Remover logotipo"
        confirmLabel="Remover"
        description="O painel volta a exibir o nome da empresa no lugar do logotipo."
      />
    </Card>
  );
}

// ------------------------------------------------------------------ cor
function ColorCard({ branding, manage, onChange }: { branding: TenantBranding; manage: boolean; onChange: (b: TenantBranding) => void }) {
  const toast = useToast();
  const [draft, setDraft] = React.useState<string | null>(branding.primaryColor);
  const [busy, setBusy] = React.useState<'save' | 'reset' | null>(null);
  React.useEffect(() => setDraft(branding.primaryColor), [branding.primaryColor]);

  async function save(primaryColor: string | null, kind: 'save' | 'reset') {
    setBusy(kind);
    try {
      onChange(await api.patch<TenantBranding>('/tenant/branding', { primaryColor }));
      toast.success(primaryColor ? 'Cor da marca salva' : 'Cor padrão restaurada');
    } catch (err) {
      toast.error('Não foi possível salvar', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const dirty = (draft ?? null) !== (branding.primaryColor ?? null);
  const previewStyle = isHexColor(draft) ? (brandCssVars(draft) as unknown as React.CSSProperties) : undefined;

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Cor principal</CardTitle>
          <CardDescription>Usada em botões, links e no menu ativo. A cor do texto é ajustada automaticamente para manter a leitura.</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="grid gap-6 md:grid-cols-2">
        <div className="flex flex-col gap-3">
          <ColorPicker value={draft} onChange={setDraft} disabled={!manage || !!busy} />
          {!draft && <p className="text-xs text-muted-foreground">Usando a cor padrão da plataforma.</p>}
          {manage && (
            <div className="flex flex-wrap gap-2">
              <Button loading={busy === 'save'} disabled={!dirty || !draft || !!busy} onClick={() => draft && void save(draft, 'save')}>
                Salvar cor
              </Button>
              <Button variant="outline" loading={busy === 'reset'} disabled={!branding.primaryColor || !!busy} onClick={() => void save(null, 'reset')}>
                <RotateCcw className="h-4 w-4" /> Restaurar padrão
              </Button>
              {dirty && (
                <Button variant="ghost" disabled={!!busy} onClick={() => setDraft(branding.primaryColor)}>
                  Desfazer
                </Button>
              )}
            </div>
          )}
        </div>
        <div className="flex flex-col gap-3 rounded-md border border-border bg-background p-4" style={previewStyle}>
          <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Pré-visualização</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button tabIndex={-1}>Botão principal</Button>
            <Button variant="outline" tabIndex={-1}>
              Secundário
            </Button>
            <Button variant="link" tabIndex={-1}>
              Link
            </Button>
          </div>
          <div className="flex w-48 items-center gap-3 rounded-md bg-primary-soft px-3 py-2 text-sm font-medium text-primary">
            <Globe className="h-4 w-4" /> Item ativo do menu
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// --------------------------------------------------------------- domínio
function DnsInstructions({ domain, dns, txt }: { domain: string; dns: CustomDomainState['dns']; txt: CustomDomainState['txt'] }) {
  return (
    <div className="flex flex-col gap-3 rounded-md bg-muted/50 p-4 text-sm">
      <p className="font-medium">Configure o DNS no provedor do seu domínio (Registro.br, Cloudflare, GoDaddy...):</p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-muted-foreground uppercase">
            <tr>
              <th className="py-1 pr-4 font-semibold">Tipo</th>
              <th className="py-1 pr-4 font-semibold">Nome</th>
              <th className="py-1 font-semibold">Valor</th>
            </tr>
          </thead>
          <tbody className="font-mono text-xs">
            {txt && (
              <tr>
                <td className="py-1 pr-4">TXT</td>
                <td className="py-1 pr-4 break-all">
                  {txt.name} <CopyButton value={txt.name} />
                </td>
                <td className="py-1">
                  <span className="break-all">{txt.value}</span> <CopyButton value={txt.value} />
                </td>
              </tr>
            )}
            {dns.cnameTarget && (
              <tr>
                <td className="py-1 pr-4">CNAME</td>
                <td className="py-1 pr-4 break-all">{domain}</td>
                <td className="py-1">
                  <span className="break-all">{dns.cnameTarget}</span> <CopyButton value={dns.cnameTarget} />
                </td>
              </tr>
            )}
            {dns.ips.map((ip) => (
              <tr key={ip}>
                <td className="py-1 pr-4">A</td>
                <td className="py-1 pr-4 break-all">{domain}</td>
                <td className="py-1">
                  {ip} <CopyButton value={ip} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {txt && (
        <p className="text-xs text-muted-foreground">
          O registro <strong>TXT</strong> é obrigatório: ele comprova que o domínio pertence à sua empresa. Mantenha-o enquanto usar o domínio.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        {dns.cnameTarget && dns.ips.length > 0
          ? 'Use o registro CNAME (recomendado) ou, se o provedor não permitir CNAME, os registros A. Não use os dois ao mesmo tempo.'
          : dns.cnameTarget
            ? 'Crie o registro CNAME acima.'
            : 'Crie os registros A acima.'}{' '}
        Se usar Cloudflare, deixe o proxy desativado (nuvem cinza). A propagação do DNS pode levar de alguns minutos a algumas horas.
      </p>
    </div>
  );
}

function DomainCard({ state, manage, onChange }: { state: CustomDomainState; manage: boolean; onChange: (d: CustomDomainState) => void }) {
  const toast = useToast();
  const [domain, setDomain] = React.useState('');
  const [fieldError, setFieldError] = React.useState<string | undefined>();
  const [busy, setBusy] = React.useState<'save' | 'check' | 'remove' | null>(null);
  const [confirm, setConfirm] = React.useState(false);

  async function run(kind: 'save' | 'check' | 'remove', fn: () => Promise<CustomDomainState>, ok?: string) {
    setBusy(kind);
    try {
      const next = await fn();
      onChange(next);
      if (ok) toast.success(ok);
      return next;
    } catch (err) {
      toast.error('Não foi possível concluir', errorMessage(err));
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = customDomainSchema.safeParse({ domain });
    if (!parsed.success) return setFieldError(parsed.error.issues[0]?.message ?? 'Domínio inválido');
    setFieldError(undefined);
    const r = await run('save', () => api.put<CustomDomainState>('/tenant/domain', { domain: parsed.data.domain }), 'Domínio cadastrado');
    if (r) setDomain('');
  }

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Domínio próprio (opcional)</CardTitle>
          <CardDescription>
            Abra o painel em um endereço da sua empresa, como <span className="font-mono">painel.suaempresa.com.br</span>, com seu logotipo e sua cor na tela de
            login. O painel continua funcionando normalmente no endereço principal.
          </CardDescription>
        </div>
        {state.domain && <DomainStatusBadge status={state.status} />}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!state.domain ? (
          manage ? (
            <form onSubmit={submit} className="flex flex-wrap items-start gap-2">
              <Field className="min-w-[260px] flex-1" error={fieldError} hint="Use um subdomínio dedicado ao painel. Não informe http:// nem caminhos.">
                <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="painel.suaempresa.com.br" invalid={!!fieldError} aria-label="Domínio" />
              </Field>
              <Button type="submit" loading={busy === 'save'} disabled={!domain.trim()}>
                <Globe className="h-4 w-4" /> Usar domínio próprio
              </Button>
            </form>
          ) : (
            <p className="text-sm text-muted-foreground">Nenhum domínio próprio configurado. Peça a um proprietário ou administrador para configurar.</p>
          )
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <div>
                <p className="text-xs text-muted-foreground">Domínio</p>
                {state.status === 'ACTIVE' ? (
                  <a href={`https://${state.domain}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-sm font-medium text-primary hover:underline">
                    https://{state.domain} <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                ) : (
                  <p className="font-mono text-sm font-medium break-all">{state.domain}</p>
                )}
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Última verificação</p>
                <p className="text-sm">{formatDateTime(state.checkedAt)}</p>
              </div>
              {state.activatedAt && (
                <div>
                  <p className="text-xs text-muted-foreground">Ativo desde</p>
                  <p className="text-sm">{formatDateTime(state.activatedAt)}</p>
                </div>
              )}
              {manage && (
                <div className="ml-auto flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" loading={busy === 'check'} disabled={!!busy} onClick={() => void run('check', () => api.post<CustomDomainState>('/tenant/domain/check'))}>
                    <RefreshCw className="h-3.5 w-3.5" /> Verificar agora
                  </Button>
                  <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => setConfirm(true)}>
                    <Trash2 className="h-3.5 w-3.5 text-danger" /> Remover domínio
                  </Button>
                </div>
              )}
            </div>
            {state.message && (
              <Alert tone={state.status === 'ERROR' ? 'danger' : state.status === 'ACTIVE' ? 'success' : state.status === 'PENDING_DNS' ? 'warning' : 'info'}>{state.message}</Alert>
            )}
            {state.status !== 'ACTIVE' && (
              <>
                <DnsInstructions domain={state.domain} dns={state.dns} txt={state.txt} />
                <p className="text-sm text-muted-foreground">
                  Depois que o DNS estiver correto, o administrador da plataforma ativa o domínio no servidor (certificado HTTPS incluído). A verificação se repete
                  automaticamente a cada poucos minutos — você também pode clicar em “Verificar agora”.
                </p>
              </>
            )}
          </>
        )}
      </CardContent>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        loading={busy === 'remove'}
        danger
        title="Remover domínio próprio"
        confirmLabel="Remover"
        description={
          <>
            O endereço <strong className="font-mono">{state.domain}</strong> deixará de abrir o painel. Os usuários continuam acessando pelo endereço principal.
          </>
        }
        onConfirm={async () => {
          const r = await run('remove', () => api.delete<CustomDomainState>('/tenant/domain'), 'Domínio removido');
          if (r) setConfirm(false);
        }}
      />
    </Card>
  );
}

export function BrandingTab() {
  const { can, reloadMe } = useAuth();
  const manage = can('tenant.manage');
  const { data, error, mutate } = useSWR<TenantBranding>('/tenant/branding', {
    // Enquanto o domínio não estiver ativo, acompanha a verificação automática do servidor.
    refreshInterval: (d) => (d?.domain.domain && d.domain.status !== 'ACTIVE' ? 60_000 : 0),
  });

  const onBranding = React.useCallback(
    (b: TenantBranding) => {
      void mutate(b, { revalidate: false });
      // Atualiza logo/cor no menu (vêm de /auth/me).
      void reloadMe();
    },
    [mutate, reloadMe],
  );
  const onDomain = React.useCallback(
    (d: CustomDomainState) => {
      void mutate((prev) => (prev ? { ...prev, domain: d } : prev), { revalidate: false });
    },
    [mutate],
  );

  if (error) return <Alert tone="danger">{errorMessage(error)}</Alert>;
  if (!data) return <PageLoader />;

  return (
    <div className="flex flex-col gap-6">
      {!manage && (
        <Alert tone="info">Somente proprietários e administradores podem alterar a marca e o domínio da empresa.</Alert>
      )}
      <LogoCard branding={data} manage={manage} onChange={onBranding} />
      <ColorCard branding={data} manage={manage} onChange={onBranding} />
      <DomainCard state={data.domain} manage={manage} onChange={onDomain} />
    </div>
  );
}
