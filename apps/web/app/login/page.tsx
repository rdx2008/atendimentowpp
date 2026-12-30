'use client';

import * as React from 'react';
import { Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { KeyRound } from 'lucide-react';
import { loginSchema } from '@lead/shared';
import { ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useBrandColor } from '@/lib/use-brand-color';
import { BrandMark, PublicBackground, takeLoginEmail, usePublicBranding } from '@/components/auth/public-shell';
import { Alert, Button, Card, Field, Input, PageLoader } from '@/components/ui';

function safeNext(next: string | null) {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/login')) return '/dashboard';
  return next;
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const { status, login } = useAuth();
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [mfaCode, setMfaCode] = React.useState('');
  const [needMfa, setNeedMfa] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string>>({});
  const [loading, setLoading] = React.useState(false);
  const next = safeNext(params.get('next'));
  const branding = usePublicBranding();
  useBrandColor(branding?.primaryColor);

  // E-mail deixado pelo convite aceito / senha redefinida (sessionStorage, nunca na URL).
  React.useEffect(() => {
    const saved = takeLoginEmail();
    if (saved) setEmail(saved);
  }, []);

  React.useEffect(() => {
    if (status === 'authenticated') router.replace(next);
  }, [status, next, router]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFieldErrors({});
    const parsed = loginSchema.safeParse({ email, password, mfaCode: needMfa ? mfaCode : undefined });
    if (!parsed.success) {
      const fe: Record<string, string> = {};
      for (const i of parsed.error.issues) {
        const k = String(i.path[0] ?? '');
        if (!fe[k]) fe[k] = k === 'email' ? 'E-mail inválido' : k === 'mfaCode' ? 'Informe os 6 dígitos' : 'Campo obrigatório';
      }
      setFieldErrors(fe);
      return;
    }
    setLoading(true);
    try {
      const r = await login(parsed.data);
      if (r.mfaSetupRequired) router.replace('/configuracoes?tab=perfil&mfa=setup');
      else router.replace(next);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'MFA_CODE_REQUIRED') {
        setNeedMfa(true);
        setError(null);
      } else if (err instanceof ApiError && err.code === 'MFA_CODE_INVALID') {
        setNeedMfa(true);
        setError('Código do autenticador inválido. Tente novamente.');
        setMfaCode('');
      } else {
        setError(errorMessage(err));
        if (err instanceof ApiError) setFieldErrors(err.fieldErrors());
      }
    } finally {
      setLoading(false);
    }
  }

  if (status === 'loading' || status === 'authenticated') return <PageLoader label="Verificando sessão..." />;

  return (
    <Card className="w-full max-w-sm p-6">
      <div className="mb-6 flex flex-col items-center gap-2 text-center">
        <BrandMark branding={branding} />
        <h1 className="text-xl font-semibold">Entrar no painel</h1>
        <p className="text-sm text-muted-foreground">{branding?.name ? branding.name : 'Leads, WhatsApp e conversões em um só lugar'}</p>
      </div>
      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="E-mail" htmlFor="email" error={fieldErrors.email}>
          <Input
            id="email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            invalid={!!fieldErrors.email}
            disabled={needMfa}
            required
            autoFocus
          />
        </Field>
        <Field label="Senha" htmlFor="password" error={fieldErrors.password}>
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            invalid={!!fieldErrors.password}
            disabled={needMfa}
            required
          />
        </Field>
        {needMfa && (
          <Field label="Código do autenticador" htmlFor="mfa" error={fieldErrors.mfaCode} hint="Abra seu app autenticador e informe o código de 6 dígitos.">
            <div className="relative">
              <KeyRound className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="mfa"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                className="pl-9 tracking-[0.4em]"
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                autoFocus
              />
            </div>
          </Field>
        )}
        <Button type="submit" loading={loading} size="lg" className="w-full">
          {needMfa ? 'Verificar e entrar' : 'Entrar'}
        </Button>
        {!needMfa && (
          <Link href="/esqueci-senha" className="self-center text-xs font-medium text-primary hover:underline">
            Esqueci minha senha
          </Link>
        )}
        {needMfa && (
          <Button
            variant="link"
            className="self-center text-xs"
            onClick={() => {
              setNeedMfa(false);
              setMfaCode('');
              setError(null);
            }}
          >
            Usar outra conta
          </Button>
        )}
      </form>
    </Card>
  );
}

export default function LoginPage() {
  return (
    <PublicBackground>
      <Suspense fallback={<PageLoader />}>
        <LoginForm />
      </Suspense>
    </PublicBackground>
  );
}
