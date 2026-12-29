'use client';

import * as React from 'react';
import { KeyRound, ShieldCheck } from 'lucide-react';
import { changePasswordSchema } from '@lead/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { ROLE_LABELS } from '@/lib/labels';
import { copyToClipboard } from '@/lib/utils';
import { Alert, Badge, Button, Card, CardContent, CardHeader, CardTitle, Field, Input } from '@/components/ui';
import { useToast } from '@/components/ui/toast';

function PasswordCard() {
  const { applyToken } = useAuth();
  const toast = useToast();
  const [form, setForm] = React.useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const body = { currentPassword: form.currentPassword, newPassword: form.newPassword };
    const parsed = changePasswordSchema.safeParse(body);
    const fe: Record<string, string> = {};
    if (!parsed.success) for (const i of parsed.error.issues) fe[String(i.path[0])] = i.path[0] === 'currentPassword' ? 'Informe a senha atual' : i.message;
    if (form.newPassword !== form.confirm) fe.confirm = 'As senhas não conferem';
    setErrors(fe);
    if (Object.keys(fe).length) return;
    setBusy(true);
    try {
      const r = await api.post<{ accessToken: string }>('/auth/password', body);
      await applyToken(r.accessToken);
      setForm({ currentPassword: '', newPassword: '', confirm: '' });
      toast.success('Senha alterada', 'As outras sessões foram encerradas.');
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof ApiError) setErrors(err.fieldErrors());
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-primary" /> Alterar senha
        </CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="flex max-w-md flex-col gap-4">
          {error && <Alert tone="danger">{error}</Alert>}
          <Field label="Senha atual" error={errors.currentPassword}>
            <Input type="password" autoComplete="current-password" value={form.currentPassword} onChange={(e) => setForm({ ...form, currentPassword: e.target.value })} />
          </Field>
          <Field label="Nova senha" error={errors.newPassword} hint="Mínimo de 10 caracteres, com letras e números.">
            <Input type="password" autoComplete="new-password" value={form.newPassword} onChange={(e) => setForm({ ...form, newPassword: e.target.value })} />
          </Field>
          <Field label="Confirmar nova senha" error={errors.confirm}>
            <Input type="password" autoComplete="new-password" value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })} />
          </Field>
          <Button type="submit" className="self-start" loading={busy}>
            Alterar senha
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function MfaCard({ autoStart }: { autoStart: boolean }) {
  const { me, applyToken, reloadMe } = useAuth();
  const toast = useToast();
  const [setup, setSetup] = React.useState<{ qrCodeDataUrl: string; secret: string } | null>(null);
  const [code, setCode] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const enabled = !!me?.user.mfaEnabled;
  const started = React.useRef(false);

  const start = React.useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setSetup(await api.post<{ qrCodeDataUrl: string; secret: string }>('/auth/mfa/setup'));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }, []);

  React.useEffect(() => {
    if (autoStart && !enabled && !started.current) {
      started.current = true;
      void start();
    }
  }, [autoStart, enabled, start]);

  async function enable() {
    if (!/^\d{6}$/.test(code)) return setError('Informe o código de 6 dígitos do aplicativo.');
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ accessToken: string }>('/auth/mfa/enable', { code });
      await applyToken(r.accessToken);
      setSetup(null);
      setCode('');
      toast.success('MFA ativado', 'O código será solicitado nos próximos logins.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    if (!/^\d{6}$/.test(code)) return setError('Informe o código de 6 dígitos do aplicativo.');
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/mfa/disable', { code });
      setCode('');
      await reloadMe();
      toast.success('MFA desativado');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-primary" /> Autenticação em dois fatores (MFA)
        </CardTitle>
        <Badge tone={enabled ? 'success' : 'neutral'}>{enabled ? 'Ativo' : 'Inativo'}</Badge>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {me?.mfaSetupRequired && !enabled && (
          <Alert tone="warning" title="Obrigatório para Super Admin">
            Ative o MFA para acessar as funções administrativas e as empresas.
          </Alert>
        )}
        {error && <Alert tone="danger">{error}</Alert>}
        {enabled ? (
          <div className="flex max-w-md flex-col gap-3">
            <p className="text-sm text-muted-foreground">Sua conta está protegida. Para desativar, informe um código atual do aplicativo autenticador.</p>
            <div className="flex gap-2">
              <Input inputMode="numeric" maxLength={6} placeholder="000000" className="tracking-[0.3em]" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
              <Button variant="outline" loading={busy} onClick={() => void disable()}>
                Desativar MFA
              </Button>
            </div>
          </div>
        ) : setup ? (
          <div className="grid gap-6 md:grid-cols-[auto_1fr]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={setup.qrCodeDataUrl} alt="QR Code do autenticador" className="h-48 w-48 rounded-md border border-border bg-white p-2" />
            <div className="flex max-w-md flex-col gap-3 text-sm">
              <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
                <li>Abra um aplicativo autenticador (Google Authenticator, Microsoft Authenticator, 1Password...).</li>
                <li>Escaneie o QR Code ou digite a chave abaixo.</li>
                <li>Informe o código de 6 dígitos gerado para confirmar.</li>
              </ol>
              <div className="flex items-center gap-2 rounded-md bg-muted px-3 py-2">
                <code className="min-w-0 flex-1 truncate text-xs">{setup.secret}</code>
                <Button size="sm" variant="ghost" onClick={async () => ((await copyToClipboard(setup.secret)) ? toast.success('Chave copiada') : undefined)}>
                  Copiar
                </Button>
              </div>
              <div className="flex gap-2">
                <Input inputMode="numeric" maxLength={6} placeholder="000000" className="tracking-[0.3em]" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} autoFocus />
                <Button loading={busy} onClick={() => void enable()}>
                  Ativar MFA
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">Adicione uma camada extra de segurança exigindo um código do aplicativo autenticador no login.</p>
            <Button className="self-start" loading={busy} onClick={() => void start()}>
              Configurar MFA
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function ProfileTab({ autoStartMfa }: { autoStartMfa: boolean }) {
  const { me } = useAuth();
  if (!me) return null;
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardContent className="grid gap-4 sm:grid-cols-4">
          <div>
            <p className="text-xs text-muted-foreground">Nome</p>
            <p className="text-sm font-medium">{me.user.name}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">E-mail</p>
            <p className="text-sm font-medium break-all">{me.user.email}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Perfil</p>
            <p className="text-sm font-medium">
              {me.user.isSuperAdmin ? 'Super Admin' : ''}
              {me.user.isSuperAdmin && me.role ? ' · ' : ''}
              {me.role ? ROLE_LABELS[me.role] : ''}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Último acesso</p>
            <p className="text-sm font-medium">{formatDateTime(me.user.lastLoginAt)}</p>
          </div>
        </CardContent>
      </Card>
      <MfaCard autoStart={autoStartMfa} />
      <PasswordCard />
    </div>
  );
}
