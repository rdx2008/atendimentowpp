'use client';

import * as React from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { Building2, Copy, ExternalLink, Globe, Plus, RefreshCw } from 'lucide-react';
import { createTenantSchema } from '@lead/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import type { CustomDomainsOverview, EmailStatus } from '@/lib/types';
import { copyToClipboard } from '@/lib/utils';
import { DomainStatusBadge } from '@/components/settings/branding-tab';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Field,
  Input,
  PageHeader,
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

interface Plan {
  id: string;
  code: string;
  name: string;
  limits: Record<string, number>;
}

interface TenantRow {
  id: string;
  name: string;
  legalName: string | null;
  documentNumber: string | null;
  status: 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
  timezone: string;
  currency: string;
  createdAt: string;
  plan: { code: string; name: string } | null;
  membersCount: number;
}

const STATUS: Record<TenantRow['status'], { label: string; tone: 'success' | 'danger' | 'neutral' }> = {
  ACTIVE: { label: 'Ativa', tone: 'success' },
  SUSPENDED: { label: 'Suspensa', tone: 'danger' },
  ARCHIVED: { label: 'Arquivada', tone: 'neutral' },
};

const EMPTY = { name: '', legalName: '', documentNumber: '', timezone: 'America/Sao_Paulo', currency: 'BRL', planCode: '', ownerName: '', ownerEmail: '', ownerPassword: '' };

interface CreateTenantResult {
  name: string;
  ownerExisted?: boolean;
  ownerInvited?: boolean;
}

function CreateTenantDialog({
  open,
  onClose,
  plans,
  onCreated,
  emailEnabled,
}: {
  open: boolean;
  onClose: () => void;
  plans: Plan[];
  onCreated: (r: CreateTenantResult & { ownerEmail: string }) => void;
  emailEnabled: boolean;
}) {
  const [form, setForm] = React.useState(EMPTY);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  React.useEffect(() => {
    if (open) {
      setForm(EMPTY);
      setErrors({});
      setError(null);
    }
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = {
      name: form.name.trim(),
      ...(form.legalName.trim() ? { legalName: form.legalName.trim() } : {}),
      ...(form.documentNumber.trim() ? { documentNumber: form.documentNumber.trim() } : {}),
      timezone: form.timezone.trim() || 'America/Sao_Paulo',
      currency: form.currency.trim().toUpperCase() || 'BRL',
      ...(form.planCode ? { planCode: form.planCode } : {}),
      owner: { name: form.ownerName.trim(), email: form.ownerEmail.trim(), ...(form.ownerPassword ? { password: form.ownerPassword } : {}) },
    };
    const parsed = createTenantSchema.safeParse(body);
    if (!parsed.success) {
      const fe: Record<string, string> = {};
      for (const i of parsed.error.issues) fe[i.path.join('.')] = i.message;
      setErrors(fe);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<CreateTenantResult>('/tenants', body);
      onCreated({ ...r, name: r?.name ?? parsed.data.name, ownerEmail: parsed.data.owner.email });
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
      size="lg"
      title="Nova empresa"
      description="Cria a empresa e o usuário proprietário. Se o e-mail já existir, o usuário é vinculado como proprietário."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" form="create-tenant" loading={busy}>
            Criar empresa
          </Button>
        </>
      }
    >
      <form id="create-tenant" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {error && <Alert tone="danger" className="sm:col-span-2">{error}</Alert>}
        <Field label="Nome fantasia *" error={errors.name}>
          <Input value={form.name} onChange={set('name')} autoFocus invalid={!!errors.name} />
        </Field>
        <Field label="Razão social" error={errors.legalName}>
          <Input value={form.legalName} onChange={set('legalName')} />
        </Field>
        <Field label="CNPJ / documento" error={errors.documentNumber}>
          <Input value={form.documentNumber} onChange={set('documentNumber')} />
        </Field>
        <Field label="Plano" error={errors.planCode}>
          <Select value={form.planCode} onChange={set('planCode')}>
            <option value="">Padrão (sem plano)</option>
            {plans.map((p) => (
              <option key={p.id} value={p.code}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Fuso horário" error={errors.timezone}>
          <Input value={form.timezone} onChange={set('timezone')} />
        </Field>
        <Field label="Moeda" error={errors.currency}>
          <Input value={form.currency} maxLength={3} onChange={set('currency')} />
        </Field>
        <p className="pt-2 text-sm font-semibold sm:col-span-2">Proprietário</p>
        <Field label="Nome *" error={errors['owner.name']}>
          <Input value={form.ownerName} onChange={set('ownerName')} invalid={!!errors['owner.name']} />
        </Field>
        <Field label="E-mail *" error={errors['owner.email']}>
          <Input type="email" value={form.ownerEmail} onChange={set('ownerEmail')} invalid={!!errors['owner.email']} />
        </Field>
        <Field
          label={emailEnabled ? 'Senha inicial (opcional)' : 'Senha inicial *'}
          error={errors['owner.password']}
          hint={
            emailEnabled
              ? 'Deixe em branco para enviar um convite por e-mail. Se preencher: mínimo de 10 caracteres, com letras e números.'
              : 'Obrigatória para um proprietário novo (o envio de e-mail não está configurado). Mínimo de 10 caracteres, com letras e números.'
          }
          className="sm:col-span-2"
        >
          <Input type="password" autoComplete="new-password" value={form.ownerPassword} onChange={set('ownerPassword')} invalid={!!errors['owner.password']} />
        </Field>
      </form>
    </Dialog>
  );
}

function CustomDomainsCard() {
  const toast = useToast();
  const { data, error, isLoading, mutate } = useSWR<CustomDomainsOverview>('/custom-domains');
  const [busy, setBusy] = React.useState<string | null>(null);

  async function check(tenantId: string) {
    setBusy(tenantId);
    try {
      await api.post(`/custom-domains/${tenantId}/check`);
      await mutate();
      toast.success('Verificação concluída');
    } catch (err) {
      toast.error('Não foi possível verificar', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function copy(text: string) {
    if (await copyToClipboard(text)) toast.success('Copiado');
    else toast.error('Não foi possível copiar');
  }

  return (
    <Card className="mt-6">
      <CardHeader>
        <div>
          <CardTitle>Domínios próprios</CardTitle>
          <CardDescription>Empresas que configuraram um endereço próprio para o painel. Depois que o DNS estiver correto, ative o domínio no servidor.</CardDescription>
        </div>
      </CardHeader>
      {error && <Alert tone="danger" className="m-4">{errorMessage(error)}</Alert>}
      {data && (
        <CardContent className="grid gap-4 border-b border-border lg:grid-cols-3">
          <Field
            className="lg:col-span-2"
            label="Domínios para o Coolify"
            hint="Cole esta lista no campo Domains do serviço web no Coolify e faça Redeploy; depois clique em Verificar."
          >
            <div className="flex items-start gap-2">
              <Textarea readOnly rows={2} value={data.coolifyDomains} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} aria-label="Domínios para o Coolify" />
              <Button variant="outline" size="sm" onClick={() => void copy(data.coolifyDomains)} disabled={!data.coolifyDomains}>
                <Copy className="h-3.5 w-3.5" /> Copiar
              </Button>
            </div>
          </Field>
          <div className="flex flex-col gap-1.5 text-sm">
            <p className="font-medium">Destino do DNS</p>
            {data.dns.cnameTarget && (
              <p className="text-muted-foreground">
                CNAME → <span className="font-mono text-foreground">{data.dns.cnameTarget}</span>
              </p>
            )}
            {data.dns.ips.length > 0 && (
              <p className="text-muted-foreground">
                A → <span className="font-mono text-foreground">{data.dns.ips.join(', ')}</span>
              </p>
            )}
            {!data.dns.cnameTarget && data.dns.ips.length === 0 && <p className="text-muted-foreground">Não configurado no servidor.</p>}
          </div>
        </CardContent>
      )}
      <Table>
        <THead>
          <tr>
            <TH>Empresa</TH>
            <TH>Domínio</TH>
            <TH>Status</TH>
            <TH>Mensagem</TH>
            <TH>Última verificação</TH>
            <TH className="text-right">Ações</TH>
          </tr>
        </THead>
        <TBody>
          {isLoading && <TableMessage colSpan={6}>Carregando...</TableMessage>}
          {data?.items.length === 0 && (
            <tr>
              <td colSpan={6}>
                <EmptyState icon={Globe} title="Nenhum domínio próprio" description="As empresas configuram o domínio em Configurações → Marca e domínio." />
              </td>
            </tr>
          )}
          {data?.items.map((d) => (
            <TR key={d.id}>
              <TD className="font-medium">{d.name}</TD>
              <TD className="font-mono text-xs">
                {d.customDomain && d.customDomainStatus === 'ACTIVE' ? (
                  <a href={`https://${d.customDomain}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                    {d.customDomain} <ExternalLink className="h-3 w-3" />
                  </a>
                ) : (
                  d.customDomain ?? '—'
                )}
              </TD>
              <TD>
                <DomainStatusBadge status={d.customDomainStatus} />
              </TD>
              <TD className="max-w-[320px] text-xs text-muted-foreground">
                <p className="line-clamp-2" title={d.customDomainMessage ?? ''}>
                  {d.customDomainMessage || '—'}
                </p>
              </TD>
              <TD className="whitespace-nowrap text-muted-foreground">{formatDateTime(d.customDomainCheckedAt)}</TD>
              <TD>
                <div className="flex justify-end">
                  <Button size="sm" variant="outline" loading={busy === d.id} disabled={!!busy || !d.customDomain} onClick={() => void check(d.id)}>
                    <RefreshCw className="h-3.5 w-3.5" /> Verificar
                  </Button>
                </div>
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}

export default function EmpresasPage() {
  const { me, switchTenant } = useAuth();
  const toast = useToast();
  const allowed = !!me?.user.isSuperAdmin && !me.mfaSetupRequired;
  const { data: tenants, error, isLoading, mutate } = useSWR<TenantRow[]>(allowed ? '/tenants' : null);
  const { data: plans = [] } = useSWR<Plan[]>(allowed ? '/plans' : null);
  const { data: emailStatus } = useSWR<EmailStatus>(allowed ? '/email/status' : null);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [suspending, setSuspending] = React.useState<TenantRow | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  async function update(t: TenantRow, body: Record<string, unknown>, ok: string) {
    setBusy(t.id);
    try {
      await api.patch(`/tenants/${t.id}`, body);
      toast.success(ok);
      setSuspending(null);
      await mutate();
    } catch (err) {
      toast.error('Não foi possível atualizar', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  if (!me?.user.isSuperAdmin) return <Alert tone="warning">Área restrita ao Super Admin.</Alert>;
  if (me.mfaSetupRequired)
    return (
      <Alert tone="warning" title="MFA obrigatório">
        Ative a autenticação em dois fatores para administrar empresas.{' '}
        <Link href="/configuracoes?tab=perfil&mfa=setup" className="font-medium underline">
          Configurar MFA
        </Link>
      </Alert>
    );

  return (
    <div>
      <PageHeader
        title="Empresas"
        description="Cadastro administrativo de clientes da plataforma (Super Admin). Todas as ações são auditadas."
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" /> Nova empresa
          </Button>
        }
      />
      {error && <Alert tone="danger" className="mb-4">{errorMessage(error)}</Alert>}
      <Card>
        <Table>
          <THead>
            <tr>
              <TH>Empresa</TH>
              <TH>Status</TH>
              <TH>Plano</TH>
              <TH className="text-right">Usuários</TH>
              <TH>Criada em</TH>
              <TH className="text-right">Ações</TH>
            </tr>
          </THead>
          <TBody>
            {isLoading && <TableMessage colSpan={6}>Carregando...</TableMessage>}
            {tenants?.length === 0 && (
              <tr>
                <td colSpan={6}>
                  <EmptyState icon={Building2} title="Nenhuma empresa cadastrada" />
                </td>
              </tr>
            )}
            {tenants?.map((t) => (
              <TR key={t.id}>
                <TD>
                  <p className="font-medium">{t.name}</p>
                  <p className="text-xs text-muted-foreground">{[t.legalName, t.documentNumber].filter(Boolean).join(' · ') || t.timezone}</p>
                </TD>
                <TD>
                  <Badge tone={STATUS[t.status].tone}>{STATUS[t.status].label}</Badge>
                </TD>
                <TD>
                  <Select
                    className="h-8 w-[170px] text-xs"
                    value={t.plan?.code ?? ''}
                    disabled={busy === t.id}
                    onChange={(e) => void update(t, { planCode: e.target.value || null }, 'Plano atualizado')}
                    aria-label="Plano"
                  >
                    <option value="">Padrão</option>
                    {plans.map((p) => (
                      <option key={p.id} value={p.code}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                </TD>
                <TD className="text-right">{t.membersCount}</TD>
                <TD className="whitespace-nowrap text-muted-foreground">{formatDateTime(t.createdAt)}</TD>
                <TD>
                  <div className="flex justify-end gap-2">
                    {t.status === 'ACTIVE' && me.activeTenant?.id !== t.id && !me.domainTenant && (
                      <Button size="sm" variant="ghost" onClick={() => void switchTenant(t.id).then(() => toast.success('Empresa ativa', t.name)).catch((err) => toast.error('Falha', errorMessage(err)))}>
                        Acessar
                      </Button>
                    )}
                    {t.status === 'ACTIVE' ? (
                      <Button size="sm" variant="outline" onClick={() => setSuspending(t)}>
                        Suspender
                      </Button>
                    ) : (
                      <Button size="sm" variant="outline" loading={busy === t.id} onClick={() => void update(t, { status: 'ACTIVE' }, 'Empresa reativada')}>
                        Ativar
                      </Button>
                    )}
                  </div>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </Card>
      <CustomDomainsCard />
      <CreateTenantDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        plans={plans}
        emailEnabled={!!emailStatus?.enabled}
        onCreated={(r) => {
          if (r.ownerInvited) toast.success(`Empresa criada: ${r.name}`, `Convite enviado para ${r.ownerEmail} definir a senha.`);
          else if (r.ownerExisted) toast.success(`Empresa criada: ${r.name}`, `${r.ownerEmail} já tinha conta e foi vinculado como proprietário.`);
          else toast.success(`Empresa criada: ${r.name}`);
          void mutate();
        }}
      />
      <ConfirmDialog
        open={!!suspending}
        onClose={() => setSuspending(null)}
        onConfirm={() => suspending && update(suspending, { status: 'SUSPENDED' }, 'Empresa suspensa')}
        loading={!!busy}
        danger
        title="Suspender empresa"
        confirmLabel="Suspender"
        description={`Os usuários de "${suspending?.name}" perderão o acesso imediatamente. O rastreamento e os webhooks podem ser recusados enquanto a empresa estiver suspensa.`}
      />
    </div>
  );
}
