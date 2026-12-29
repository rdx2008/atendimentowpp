import path from 'node:path';
import type { NextConfig } from 'next';

const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

const nextConfig: NextConfig = {
  // Standalone para a imagem Docker. NEXT_DISABLE_STANDALONE=1 permite build local no Windows
  // sem permissão de symlink (EPERM ao copiar os arquivos rastreados do pnpm).
  output: process.env.NEXT_DISABLE_STANDALONE === '1' ? undefined : 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../../'),
  poweredByHeader: false,
  reactStrictMode: true,
  // Lint roda fora do build (o ESLint não é dependência do app).
  eslint: { ignoreDuringBuilds: true },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default nextConfig;
