import type { Metadata } from 'next';
import { Suspense } from 'react';
import { PublicBackground } from '@/components/auth/public-shell';
import { ForgotPasswordForm } from '@/components/auth/forgot-password-form';
import { PageLoader } from '@/components/ui';

/** Página pública (sem sessão). */
export const metadata: Metadata = { title: 'Esqueci minha senha', referrer: 'no-referrer' };

export default function Page() {
  return (
    <PublicBackground>
      <Suspense fallback={<PageLoader />}>
        <ForgotPasswordForm />
      </Suspense>
    </PublicBackground>
  );
}
