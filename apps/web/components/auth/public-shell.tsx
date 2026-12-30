'use client';

import * as React from 'react';
import { MessageSquare } from 'lucide-react';
import { API_PREFIX } from '@/lib/api';
import type { PublicBranding } from '@/lib/types';
import { useBrandColor } from '@/lib/use-brand-color';
import { Card } from '@/components/ui';

/** Chave do sessionStorage usada para preencher o e-mail no login (evita o e-mail na URL). */
export const LOGIN_EMAIL_KEY = 'lp_login_email';

/** Guarda o e-mail para o próximo acesso à tela de login nesta aba. */
export function rememberLoginEmail(email: string) {
  try {
    sessionStorage.setItem(LOGIN_EMAIL_KEY, email);
  } catch {
    /* armazenamento indisponível: o usuário digita o e-mail */
  }
}

/** Lê (e descarta) o e-mail guardado para o login. */
export function takeLoginEmail(): string {
  try {
    const v = sessionStorage.getItem(LOGIN_EMAIL_KEY) || '';
    sessionStorage.removeItem(LOGIN_EMAIL_KEY);
    return v;
  } catch {
    return '';
  }
}

/** Mapa campo => mensagem a partir de um resultado do zod. */
export function zodFieldErrors(issues: { path: PropertyKey[]; message: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of issues) {
    const k = String(i.path[0] ?? '');
    if (!out[k]) out[k] = i.message;
  }
  return out;
}

/** Marca da empresa dona do domínio em que o painel foi aberto (público, sem login). */
export function usePublicBranding() {
  const [branding, setBranding] = React.useState<PublicBranding | null>(null);
  React.useEffect(() => {
    let cancelled = false;
    fetch(`${API_PREFIX}/branding`, { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<PublicBranding>) : null))
      .then((b) => !cancelled && setBranding(b?.tenantId ? b : null))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  return branding;
}

export function BrandMark({ branding }: { branding: PublicBranding | null }) {
  const [logoFailed, setLogoFailed] = React.useState(false);
  if (branding?.logoUrl && !logoFailed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={branding.logoUrl}
        alt={branding.name ?? 'Logotipo'}
        referrerPolicy="no-referrer"
        className="mb-1 max-h-14 max-w-[220px] object-contain"
        onError={() => setLogoFailed(true)}
      />
    );
  }
  return (
    <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-primary text-primary-foreground">
      <MessageSquare className="h-6 w-6" />
    </div>
  );
}

/** Fundo das telas públicas (login, recuperação de senha, convite). */
export function PublicBackground({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-primary-soft/60 via-background to-slate-100 p-4">{children}</div>;
}

/** Cartão das telas públicas com a marca da empresa do domínio. */
export function PublicCard({ title, subtitle, children }: { title: string; subtitle?: React.ReactNode; children: React.ReactNode }) {
  const branding = usePublicBranding();
  useBrandColor(branding?.primaryColor);
  return (
    <Card className="w-full max-w-sm p-6">
      <div className="mb-6 flex flex-col items-center gap-2 text-center">
        <BrandMark branding={branding} />
        <h1 className="text-xl font-semibold">{title}</h1>
        <p className="text-sm text-muted-foreground">{subtitle ?? (branding?.name ? branding.name : 'Leads, WhatsApp e conversões em um só lugar')}</p>
      </div>
      {children}
    </Card>
  );
}
