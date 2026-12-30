import type { Metadata } from 'next';
import { Suspense } from 'react';
import { PublicBackground } from '@/components/auth/public-shell';
import { AcceptInviteForm } from '@/components/auth/accept-invite-form';
import { PageLoader } from '@/components/ui';

/** Página pública (sem sessão). O link do e-mail traz um token: não vaza no Referer. */
export const metadata: Metadata = { title: 'Aceitar convite', referrer: 'no-referrer' };

export default function Page() {
  return (
    <PublicBackground>
      <Suspense fallback={<PageLoader />}>
        <AcceptInviteForm />
      </Suspense>
    </PublicBackground>
  );
}
