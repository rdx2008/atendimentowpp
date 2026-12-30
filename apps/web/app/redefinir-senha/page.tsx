import type { Metadata } from 'next';
import { Suspense } from 'react';
import { PublicBackground } from '@/components/auth/public-shell';
import { ResetPasswordForm } from '@/components/auth/reset-password-form';
import { PageLoader } from '@/components/ui';

/** Página pública (sem sessão). O link do e-mail traz um token: não vaza no Referer. */
export const metadata: Metadata = { title: 'Redefinir senha', referrer: 'no-referrer' };

export default function Page() {
  return (
    <PublicBackground>
      <Suspense fallback={<PageLoader />}>
        <ResetPasswordForm />
      </Suspense>
    </PublicBackground>
  );
}
