'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Building2, LogOut, Menu, MessageSquare, ShieldAlert, X } from 'lucide-react';
import { REALTIME_EVENTS } from '@lead/shared';
import { useAuth, useRealtime } from '@/lib/auth';
import { useToast } from '@/components/ui/toast';
import { useBrandColor } from '@/lib/use-brand-color';
import { cn } from '@/lib/utils';
import { Alert, Button, Card, PageLoader } from '@/components/ui';
import { canSee, homeRoute, NAV_ITEMS, visibleNav } from './nav';
import { TenantSwitcher, useSwitchableTenants } from './tenant-switcher';

const ROLE_LABELS: Record<string, string> = {
  OWNER: 'Proprietário',
  ADMIN: 'Administrador',
  MANAGER: 'Gestor',
  AGENT: 'Atendente',
  VIEWER: 'Visualizador',
};

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { me } = useAuth();
  const pathname = usePathname();
  const items = visibleNav({ role: me?.role ?? null, isSuperAdmin: !!me?.user.isSuperAdmin, hasTenant: !!me?.activeTenant });
  return (
    <nav className="flex flex-col gap-0.5 px-3 py-3">
      {items.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            className={cn(
              'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors',
              active ? 'bg-primary-soft text-primary' : 'text-slate-600 hover:bg-muted hover:text-foreground',
            )}
          >
            <Icon className="h-4 w-4 shrink-0" />
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}

function Brand() {
  const { me } = useAuth();
  const tenant = me?.activeTenant;
  const logoUrl = tenant?.logoUrl || null;
  const [failed, setFailed] = React.useState<string | null>(null);
  const showLogo = !!logoUrl && failed !== logoUrl;
  return (
    <Link href="/" className="flex min-h-16 items-center gap-2 px-5 py-4" title={tenant?.name}>
      {showLogo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logoUrl} alt={tenant?.name ?? 'Logotipo'} className="max-h-9 max-w-[180px] object-contain" onError={() => setFailed(logoUrl)} />
      ) : (
        <>
          <span className="flex h-8 w-8 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <MessageSquare className="h-4 w-4" />
          </span>
          <span className="text-sm font-semibold tracking-tight">Lead Platform</span>
        </>
      )}
    </Link>
  );
}

function TenantPicker() {
  const { switchTenant, me } = useAuth();
  const options = useSwitchableTenants();
  const [busy, setBusy] = React.useState<string | null>(null);
  return (
    <div className="mx-auto max-w-lg py-10">
      <Card className="p-6">
        <div className="mb-4 flex items-center gap-3">
          <Building2 className="h-6 w-6 text-primary" />
          <div>
            <h2 className="text-lg font-semibold">Selecione uma empresa</h2>
            <p className="text-sm text-muted-foreground">Esta área exige uma empresa ativa na sessão.</p>
          </div>
        </div>
        {me?.mfaSetupRequired && (
          <Alert tone="warning" className="mb-4" title="Ative o MFA">
            Super Admins precisam ativar a autenticação em dois fatores para acessar empresas.{' '}
            <Link className="font-medium underline" href="/configuracoes?tab=perfil&mfa=setup">
              Configurar agora
            </Link>
          </Alert>
        )}
        <div className="flex flex-col gap-2">
          {options.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma empresa disponível.</p>}
          {options.map((o) => (
            <Button
              key={o.id}
              variant="outline"
              className="justify-start"
              loading={busy === o.id}
              disabled={!!busy}
              onClick={async () => {
                setBusy(o.id);
                try {
                  await switchTenant(o.id);
                } finally {
                  setBusy(null);
                }
              }}
            >
              {o.name}
            </Button>
          ))}
        </div>
      </Card>
    </div>
  );
}

/** Alertas em tempo real do worker (integrações rejeitando conversões, tags com erro...). */
function RealtimeAlerts() {
  const toast = useToast();
  useRealtime<{ level?: 'error' | 'warning' | 'info'; message?: string }>(REALTIME_EVENTS.ALERT, (a) => {
    if (!a?.message) return;
    toast.toast({ tone: a.level === 'error' ? 'error' : a.level === 'warning' ? 'warning' : 'info', title: 'Alerta', description: a.message, duration: 10000 });
  });
  return null;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const { status, me, logout } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = React.useState(false);
  useBrandColor(me?.activeTenant?.brandPrimaryColor);

  React.useEffect(() => {
    if (status === 'unauthenticated') router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [status, pathname, router]);

  React.useEffect(() => setMobileOpen(false), [pathname]);

  // Perfis sem acesso ao dashboard (ex.: atendente) vão para a primeira área permitida.
  React.useEffect(() => {
    if (status !== 'authenticated' || !me || pathname !== '/dashboard') return;
    const c = { role: me.role, isSuperAdmin: me.user.isSuperAdmin, hasTenant: !!me.activeTenant };
    const dash = NAV_ITEMS.find((i) => i.href === '/dashboard')!;
    if (me.activeTenant && !canSee(dash, c)) router.replace(homeRoute(c));
  }, [status, me, pathname, router]);

  if (status !== 'authenticated' || !me) return <PageLoader label="Carregando sessão..." />;

  const ctx = { role: me.role, isSuperAdmin: me.user.isSuperAdmin, hasTenant: !!me.activeTenant };
  const current = NAV_ITEMS.find((i) => pathname === i.href || pathname.startsWith(`${i.href}/`));
  const needsTenant = !me.activeTenant && !(current?.noTenant ?? false);
  const forbidden = !!current && !!me.activeTenant && !canSee(current, ctx);

  return (
    <div className="flex min-h-screen">
      <RealtimeAlerts />
      {/* Sidebar desktop */}
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-border bg-surface lg:flex">
        <Brand />
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
          <Sidebar />
        </div>
      </aside>

      {/* Sidebar mobile */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-slate-900/40" onClick={() => setMobileOpen(false)} aria-hidden />
          <aside className="relative flex h-full w-64 flex-col bg-surface shadow-xl">
            <div className="flex items-center justify-between pr-3">
              <Brand />
              <button type="button" className="rounded p-1 hover:bg-muted" onClick={() => setMobileOpen(false)} aria-label="Fechar menu">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <Sidebar onNavigate={() => setMobileOpen(false)} />
            </div>
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-border bg-surface/95 px-4 backdrop-blur lg:px-6">
          <button type="button" className="rounded p-1.5 hover:bg-muted lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Abrir menu">
            <Menu className="h-5 w-5" />
          </button>
          <TenantSwitcher className="min-w-0 flex-1" />
          <div className="flex items-center gap-3">
            <div className="hidden text-right sm:block">
              <p className="text-sm leading-tight font-medium">{me.user.name}</p>
              <p className="text-xs leading-tight text-muted-foreground">
                {me.user.isSuperAdmin ? 'Super Admin' : ''}
                {me.user.isSuperAdmin && me.role ? ' · ' : ''}
                {me.role ? ROLE_LABELS[me.role] : ''}
              </p>
            </div>
            <Button variant="ghost" size="icon" onClick={() => void logout()} aria-label="Sair" title="Sair">
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </header>

        {me.mfaSetupRequired && !pathname.startsWith('/configuracoes') && (
          <div className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900 lg:px-6">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              Ative a autenticação em dois fatores (MFA) para usar as funções de Super Admin.{' '}
              <Link href="/configuracoes?tab=perfil&mfa=setup" className="font-medium underline">
                Configurar MFA
              </Link>
            </span>
          </div>
        )}

        <main className="min-w-0 flex-1 p-4 lg:p-6">
          {needsTenant ? (
            <TenantPicker />
          ) : forbidden ? (
            <div className="mx-auto max-w-lg py-10">
              <Alert tone="warning" title="Acesso restrito">
                Seu perfil não tem permissão para acessar esta área.
              </Alert>
            </div>
          ) : (
            children
          )}
        </main>
      </div>
    </div>
  );
}
