import type { Metadata, Viewport } from 'next';
import './globals.css';
import { Providers } from './providers';

/** Dinâmico: a configuração (PUBLIC_API_URL) é lida em runtime, não no build. */
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: { default: 'Lead Platform', template: '%s · Lead Platform' },
  description: 'Leads, WhatsApp e inteligência de conversão',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0f766e',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const publicApiUrl = (process.env.PUBLIC_API_URL || 'http://localhost:3001').replace(/\/+$/, '');
  return (
    <html lang="pt-BR">
      <body>
        <Providers publicApiUrl={publicApiUrl}>{children}</Providers>
      </body>
    </html>
  );
}
