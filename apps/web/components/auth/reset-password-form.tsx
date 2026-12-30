'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { CheckCircle2 } from 'lucide-react';
import { resetPasswordSchema } from '@lead/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { Alert, Button, Field, Input } from '@/components/ui';
import { PublicCard, zodFieldErrors } from './public-shell';

export function ResetPasswordForm() {
  const router = useRouter();
  const params = useSearchParams();
  const token = params.get('token') ?? '';
  const [password, setPassword] = React.useState('');
  const [confirm, setConfirm] = React.useState('');
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [done, setDone] = React.useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setErrors({});
    const parsed = resetPasswordSchema.safeParse({ token, password });
    const fe = parsed.success ? {} : zodFieldErrors(parsed.error.issues);
    if (password && confirm !== password) fe.confirm = 'As senhas não conferem';
    if (fe.token) {
      setError('Link inválido ou expirado. Solicite um novo link.');
      return;
    }
    if (!parsed.success || fe.confirm) {
      setErrors(fe);
      return;
    }
    setLoading(true);
    try {
      await api.post('/auth/password/reset', parsed.data, { noRetry: true });
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof ApiError) setErrors(err.fieldErrors());
    } finally {
      setLoading(false);
    }
  }

  if (!token) {
    return (
      <PublicCard title="Redefinir senha">
        <div className="flex flex-col gap-4">
          <Alert tone="danger">Link inválido ou expirado. Solicite um novo link de redefinição.</Alert>
          <Button className="w-full" onClick={() => router.push('/esqueci-senha')}>
            Solicitar novo link
          </Button>
          <Link href="/login" className="self-center text-xs font-medium text-primary hover:underline">
            Voltar ao login
          </Link>
        </div>
      </PublicCard>
    );
  }

  if (done) {
    return (
      <PublicCard title="Senha redefinida">
        <div className="flex flex-col gap-4">
          <div className="flex justify-center text-emerald-600">
            <CheckCircle2 className="h-10 w-10" />
          </div>
          <p className="text-center text-sm text-muted-foreground">
            Sua senha foi alterada e as sessões abertas foram encerradas. Entre novamente com a nova senha.
          </p>
          <Button size="lg" className="w-full" onClick={() => router.replace('/login')}>
            Ir para o login
          </Button>
        </div>
      </PublicCard>
    );
  }

  return (
    <PublicCard title="Redefinir senha">
      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        <p className="text-sm text-muted-foreground">Crie uma nova senha para acessar o painel.</p>
        {error && (
          <Alert tone="danger">
            {error}{' '}
            <Link href="/esqueci-senha" className="font-medium underline">
              Solicitar novo link
            </Link>
          </Alert>
        )}
        <Field label="Nova senha" htmlFor="password" error={errors.password} hint="Mínimo de 10 caracteres, com letras e números.">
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
        <Field label="Confirmar nova senha" htmlFor="confirm" error={errors.confirm}>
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
          Salvar nova senha
        </Button>
      </form>
    </PublicCard>
  );
}
