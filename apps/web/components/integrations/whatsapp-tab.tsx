'use client';

import * as React from 'react';
import useSWR from 'swr';
import { Power, QrCode, RefreshCw, ShieldCheck, Smartphone, Trash2 } from 'lucide-react';
import { createWhatsappAccountSchema, formatPhone, REALTIME_EVENTS } from '@lead/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useRealtime } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { PROVIDER_LABELS } from '@/lib/labels';
import type { WhatsAppAccount } from '@/lib/types';
import { ConnectionBadge } from '@/components/status';
import { Alert, Badge, Button, Card, CardContent, CardHeader, CardTitle, ConfirmDialog, Dialog, EmptyState, Field, Input, PageLoader } from '@/components/ui';
import { useToast } from '@/components/ui/toast';
import { EvolutionConnectDialog } from './evolution-connect-dialog';
import { UnofficialWarning } from './qr-connect-dialog';

interface AccountsResponse {
  items: WhatsAppAccount[];
  providers: { CLOUD_API: boolean; EVOLUTION: boolean };
}

const EMPTY_CLOUD = { name: '', phoneNumber: '', phoneNumberId: '', businessAccountId: '', accessToken: '' };

function CloudApiDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const toast = useToast();
  const [form, setForm] = React.useState(EMPTY_CLOUD);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const set = (k: keyof typeof EMPTY_CLOUD) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  React.useEffect(() => {
    if (open) {
      setForm(EMPTY_CLOUD);
      setErrors({});
      setError(null);
    }
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = {
      provider: 'CLOUD_API' as const,
      name: form.name.trim(),
      phoneNumber: form.phoneNumber.trim(),
      phoneNumberId: form.phoneNumberId.trim(),
      businessAccountId: form.businessAccountId.trim(),
      accessToken: form.accessToken.trim(),
    };
    const parsed = createWhatsappAccountSchema.safeParse(body);
    if (!parsed.success) {
      const fe: Record<string, string> = {};
      for (const i of parsed.error.issues) fe[String(i.path[0])] = i.message;
      setErrors(fe);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ account: WhatsAppAccount; error?: string | null }>('/whatsapp/accounts', body);
      onCreated();
      if (r.error) {
        toast.error('Número cadastrado, mas a validação falhou', r.error);
      } else {
        toast.success('Cloud API conectada', formatPhone(r.account.phoneNumber));
      }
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
      title="Conectar WhatsApp Cloud API (oficial)"
      description="Use os dados do app no Meta for Developers (WhatsApp > Configuração da API)."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" form="cloud-api" loading={busy}>
            Conectar
          </Button>
        </>
      }
    >
      <form id="cloud-api" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {error && <Alert tone="danger" className="sm:col-span-2">{error}</Alert>}
        <Field label="Nome da conexão" error={errors.name}>
          <Input value={form.name} onChange={set('name')} autoFocus invalid={!!errors.name} />
        </Field>
        <Field label="Número de telefone" error={errors.phoneNumber} hint="Com DDI e DDD, ex.: 5511987654321">
          <Input value={form.phoneNumber} onChange={set('phoneNumber')} invalid={!!errors.phoneNumber} />
        </Field>
        <Field label="Phone number ID" error={errors.phoneNumberId}>
          <Input value={form.phoneNumberId} onChange={set('phoneNumberId')} invalid={!!errors.phoneNumberId} />
        </Field>
        <Field label="WhatsApp Business Account ID" error={errors.businessAccountId}>
          <Input value={form.businessAccountId} onChange={set('businessAccountId')} invalid={!!errors.businessAccountId} />
        </Field>
        <Field label="Token de acesso permanente" error={errors.accessToken} hint="Token de usuário do sistema. É armazenado criptografado." className="sm:col-span-2">
          <Input type="password" autoComplete="off" value={form.accessToken} onChange={set('accessToken')} invalid={!!errors.accessToken} />
        </Field>
      </form>
    </Dialog>
  );
}

export function WhatsAppTab() {
  const toast = useToast();
  const { data, error, mutate } = useSWR<AccountsResponse>('/whatsapp/accounts');
  const [qrOpen, setQrOpen] = React.useState(false);
  const [qrAccount, setQrAccount] = React.useState<WhatsAppAccount | null>(null);
  const [cloudOpen, setCloudOpen] = React.useState(false);
  const [confirm, setConfirm] = React.useState<{ kind: 'disconnect' | 'remove'; account: WhatsAppAccount } | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const refresh = React.useCallback(() => void mutate(), [mutate]);

  useRealtime(REALTIME_EVENTS.WHATSAPP_CONNECTION, refresh);

  async function run(key: string, fn: () => Promise<unknown>, ok?: string) {
    setBusy(key);
    try {
      await fn();
      if (ok) toast.success(ok);
      await mutate();
      setConfirm(null);
    } catch (err) {
      toast.error('Ação não concluída', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const evolution = !!data?.providers.EVOLUTION;
  const closeQr = React.useCallback(() => {
    setQrOpen(false);
    setQrAccount(null);
  }, []);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-2">
                <QrCode className="h-4 w-4 text-primary" /> Conectar via QR Code ou código (Evolution API)
              </CardTitle>
              <p className="mt-1 text-sm text-muted-foreground">Conexão rápida lendo um QR Code com o celular, como no WhatsApp Web, ou digitando um código de pareamento no WhatsApp.</p>
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <UnofficialWarning />
            {data && !evolution && <Alert tone="info">A Evolution API não está configurada neste ambiente (EVOLUTION_API_URL / EVOLUTION_API_KEY).</Alert>}
            <Button
              className="self-start"
              disabled={!evolution}
              onClick={() => {
                setQrAccount(null);
                setQrOpen(true);
              }}
            >
              <QrCode className="h-4 w-4" /> Conectar via Evolution
            </Button>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-primary" /> Conectar Cloud API oficial
              </CardTitle>
              <p className="mt-1 text-sm text-muted-foreground">API oficial da Meta. Recomendada para alto volume, templates e maior estabilidade.</p>
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Alert tone="info">Exige um app no Meta for Developers, número verificado e token permanente. Fora da janela de 24h, apenas templates aprovados podem ser enviados.</Alert>
            <Button className="self-start" variant="outline" onClick={() => setCloudOpen(true)}>
              <ShieldCheck className="h-4 w-4" /> Conectar Cloud API
            </Button>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Números conectados</CardTitle>
          <Button size="sm" variant="ghost" onClick={refresh} aria-label="Atualizar lista">
            <RefreshCw className="h-4 w-4" />
          </Button>
        </CardHeader>
        {error && <Alert tone="danger" className="m-4">{errorMessage(error)}</Alert>}
        {!data && !error && <PageLoader />}
        {data?.items.length === 0 && <EmptyState icon={Smartphone} title="Nenhum número conectado" description="Conecte um número de WhatsApp para começar a receber conversas." />}
        <ul className="divide-y divide-border">
          {data?.items.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-4 px-5 py-4">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary">
                <Smartphone className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium">{a.name}</p>
                  <Badge tone={a.provider === 'CLOUD_API' ? 'info' : 'purple'}>{PROVIDER_LABELS[a.provider] ?? a.provider}</Badge>
                  <ConnectionBadge status={a.connectionStatus} />
                </div>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  {a.phoneNumber ? formatPhone(a.phoneNumber) : 'Número ainda não identificado'}
                  {a.lastConnectedAt && ` · Conectado em ${formatDateTime(a.lastConnectedAt)}`}
                </p>
                {a.statusReason && a.connectionStatus !== 'CONNECTED' && <p className="mt-0.5 text-xs text-red-600">{a.statusReason}</p>}
              </div>
              <div className="flex flex-wrap gap-2">
                {a.provider === 'EVOLUTION' && a.connectionStatus !== 'CONNECTED' && (
                  <Button
                    size="sm"
                    disabled={!evolution}
                    onClick={() => {
                      setQrAccount(a);
                      setQrOpen(true);
                    }}
                  >
                    <QrCode className="h-4 w-4" /> Reconectar
                  </Button>
                )}
                <Button size="sm" variant="outline" loading={busy === `refresh:${a.id}`} onClick={() => void run(`refresh:${a.id}`, () => api.post(`/whatsapp/accounts/${a.id}/refresh-status`), 'Status atualizado')}>
                  <RefreshCw className="h-4 w-4" /> Status
                </Button>
                {a.connectionStatus === 'CONNECTED' && (
                  <Button size="sm" variant="outline" onClick={() => setConfirm({ kind: 'disconnect', account: a })}>
                    <Power className="h-4 w-4" /> Desconectar
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => setConfirm({ kind: 'remove', account: a })} aria-label="Remover número">
                  <Trash2 className="h-4 w-4 text-danger" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </Card>

      <EvolutionConnectDialog open={qrOpen} onClose={closeQr} account={qrAccount} onChanged={refresh} />
      <CloudApiDialog open={cloudOpen} onClose={() => setCloudOpen(false)} onCreated={refresh} />
      <ConfirmDialog
        open={confirm?.kind === 'disconnect'}
        onClose={() => setConfirm(null)}
        loading={!!busy}
        title="Desconectar número"
        confirmLabel="Desconectar"
        description={`O número "${confirm?.account.name}" deixará de receber e enviar mensagens até ser reconectado.`}
        onConfirm={() => confirm && run(`disc:${confirm.account.id}`, () => api.post(`/whatsapp/accounts/${confirm.account.id}/disconnect`), 'Número desconectado')}
      />
      <ConfirmDialog
        open={confirm?.kind === 'remove'}
        onClose={() => setConfirm(null)}
        loading={!!busy}
        danger
        title="Remover número"
        confirmLabel="Remover"
        description={`A conexão "${confirm?.account.name}" será removida. O histórico de conversas é preservado, mas novas mensagens deixarão de ser recebidas.`}
        onConfirm={() => confirm && run(`rm:${confirm.account.id}`, () => api.delete(`/whatsapp/accounts/${confirm.account.id}`), 'Número removido')}
      />
    </div>
  );
}
