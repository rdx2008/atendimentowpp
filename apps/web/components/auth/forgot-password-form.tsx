'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { MailCheck } from 'lucide-react';
import { forgotPasswordSchema } from '@lead/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { Alert, Button, Field, Input } from '@/components/ui';
import { PublicCard } from './public-shell';

export function ForgotPasswordForm() {
  const router = useRouter();
  const [email, setEmail] = React.useState('');
  const [fieldError, setFieldError] = React.useState<string | undefined>();
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [sent, setSent] = React.useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFieldError(undefined);
    const parsed = forgotPasswordSchema.safeParse({ email });
    if (!parsed.success) {
      setFieldError('E-mail inválido');
      return;
    }
    setLoading(true);
    try {
      await api.post('/auth/password/forgot', parsed.data, { noRetry: true });
      setSent(true);
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof ApiError) setFieldError(err.fieldErrors().email);
    } finally {
      setLoading(false);
    }
  }

  if (sent) {
    return (
      <PublicCard title="Verifique seu e-mail">
        <div className="flex flex-col gap-4">
          <div className="flex justify-center text-primary">
            <MailCheck className="h-10 w-10" />
          </div>
          <p className="text-center text-sm text-muted-foreground">
            Se o e-mail estiver cadastrado, enviaremos um link para redefinir a senha. O link vale por 60 minutos.
          </p>
          <p className="text-center text-xs text-muted-foreground">
            Não chegou? Confira a caixa de spam ou fale com o administrador da sua empresa.
          </p>
          <Button variant="outline" className="w-full" onClick={() => router.push('/login')}>
            Voltar ao login
          </Button>
        </div>
      </PublicCard>
    );
  }

  return (
    <PublicCard title="Esqueci minha senha">
      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        <p className="text-sm text-muted-foreground">Informe o e-mail da sua conta. Enviaremos um link para você criar uma nova senha.</p>
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="E-mail" htmlFor="email" error={fieldError}>
          <Input
            id="email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            invalid={!!fieldError}
            required
            autoFocus
          />
        </Field>
        <Button type="submit" loading={loading} size="lg" className="w-full">
          Enviar link
        </Button>
        <Link href="/login" className="self-center text-xs font-medium text-primary hover:underline">
          Voltar ao login
        </Link>
      </form>
    </PublicCard>
  );
}
