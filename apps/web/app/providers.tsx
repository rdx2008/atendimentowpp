'use client';

import * as React from 'react';
import { SWRConfig } from 'swr';
import { ApiError, swrFetcher } from '@/lib/api';
import { AuthProvider } from '@/lib/auth';
import { ToastProvider } from '@/components/ui/toast';

export function Providers({ children, publicApiUrl }: { children: React.ReactNode; publicApiUrl: string }) {
  return (
    <SWRConfig
      value={{
        fetcher: swrFetcher,
        revalidateOnFocus: false,
        shouldRetryOnError: (err) => !(err instanceof ApiError) || err.status >= 500,
        errorRetryCount: 2,
      }}
    >
      <ToastProvider>
        <AuthProvider publicApiUrl={publicApiUrl}>{children}</AuthProvider>
      </ToastProvider>
    </SWRConfig>
  );
}
