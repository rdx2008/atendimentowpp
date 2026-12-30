'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { CheckCircle2 } from 'lucide-react';
import { acceptInviteSchema } from '@lead/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { Alert, Button, Field, Input, PageLoader } from '@/components/ui';
import { PublicCard, rememberLoginEmail, zodFieldErrors } from './public-shell';

/** GET /auth/invite/:token */
interface InviteInfo {
  email: string;
  name: string;
  tenantName: string | null;
  expiresAt: string;
}

function InvalidInvite({ message }: { message: string }) {
  return (
    <PublicCard title="Convite">
      <div className="flex flex-col gap-4">
        <Alert tone="danger">{message}</Alert>
        <p className="text-center text-sm text-muted-foreground">Peça ao administrador da empresa para reenviar o convite.</p>
        <Link href="/login" className="self-center text-xs font-medium text-primary hover:underline">
          Ir para o login
        </Link>
      </div>
    </PublicCard>
  );
}

export function AcceptInviteForm() {
  const router = useRouter();
  const params = useSearchParams();
  const token = params.get('token') ?? '';
  const [invite, setInvite] = React.useState<InviteInfo | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(token ? null : 'Convite inválido ou expirado');
  const [name, setName] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [confirm, setConfirm] = React.useState('');
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [doneEmail, setDoneEmail] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!token) return;
    let cancelled = false;
    api
      .get<InviteInfo>(`/auth/invite/${encodeURIComponent(token)}`, { noRetry: true })
      .then((r) => {
        if (cancelled) return;
        setInvite(r);
        setName(r.name ?? '');
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof ApiError && (err.status === 404 || err.status === 400) ? 'Convite inválido ou expirado' : errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!invite) return;
    setError(null);
    setErrors({});
    const trimmed = name.trim();
    const body = { token, password, ...(trimmed && trimmed !== invite.name ? { name: trimmed } : {}) };
    const parsed = acceptInviteSchema.safeParse(body);
    const fe = parsed.success ? {} : zodFieldErrors(parsed.error.issues);
    if (!trimmed) fe.name = 'Informe seu nome';
    if (password && confirm !== password) fe.confirm = 'As senhas não conferem';
    if (fe.token) {
      setLoadError('Convite inválido ou expirado');
      return;
    }
    if (!parsed.success || fe.name || fe.confirm) {
      setErrors(fe);
      return;
    }
    setLoading(true);
    try {
      const r = await api.post<{ ok: boolean; email: string }>('/auth/invite/accept', parsed.data, { noRetry: true });
      const email = r?.email || invite.email;
      rememberLoginEmail(email);
      setDoneEmail(email);
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof ApiError) setErrors(err.fieldErrors());
    } finally {
      setLoading(false);
    }
  }

  if (loadError) return <InvalidInvite message={loadError} />;
  if (!invite) return <PageLoader label="Verificando convite..." />;

  if (doneEmail) {
    return (
      <PublicCard title="Cadastro concluído">
        <div className="flex flex-col gap-4">
          <div className="flex justify-center text-emerald-600">
            <CheckCircle2 className="h-10 w-10" />
          </div>
          <p className="text-center text-sm text-muted-foreground">
            Sua conta <span className="font-medium text-foreground">{doneEmail}</span> está ativa. Entre com a senha que você acabou de criar.
          </p>
          <Button size="lg" className="w-full" onClick={() => router.replace('/login')}>
            Ir para o login
          </Button>
        </div>
      </PublicCard>
    );
  }

  return (
    <PublicCard
      title="Aceitar convite"
      subtitle={
        invite.tenantName ? (
          <>
            Você foi convidado para acessar <span className="font-medium text-foreground">{invite.tenantName}</span>
          </>
        ) : (
          'Conclua seu cadastro para acessar o painel'
        )
      }
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="E-mail" htmlFor="email">
          <Input id="email" type="email" autoComplete="username" value={invite.email} readOnly disabled />
        </Field>
        <Field label="Seu nome" htmlFor="name" error={errors.name}>
          <Input id="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} invalid={!!errors.name} required />
        </Field>
        <Field label="Crie uma senha" htmlFor="password" error={errors.password} hint="Mínimo de 10 caracteres, com letras e números.">
          <Input
            id="password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            invalid={!!errors.password}
            required
            autoFocus
          />
        </Field>
        <Field label="Confirmar senha" htmlFor="confirm" error={errors.confirm}>
          <Input
            id="confirm"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            invalid={!!errors.confirm}
            required
          />
        </Field>
        <Button type="submit" loading={loading} size="lg" className="w-full">
          Concluir cadastro
        </Button>
        <p className="text-center text-xs text-muted-foreground">Convite válido até {formatDateTime(invite.expiresAt)}.</p>
      </form>
    </PublicCard>
  );
}
