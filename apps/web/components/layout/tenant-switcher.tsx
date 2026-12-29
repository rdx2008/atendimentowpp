'use client';

import * as React from 'react';
import useSWR from 'swr';
import { Building2 } from 'lucide-react';
import { errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useToast } from '@/components/ui/toast';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

interface TenantRow {
  id: string;
  name: string;
  status: string;
}

export function useSwitchableTenants() {
  const { me } = useAuth();
  const domainTenant = me?.domainTenant ?? null;
  const isSuper = !!me?.user.isSuperAdmin && !me?.mfaSetupRequired && !domainTenant;
  const { data: allTenants } = useSWR<TenantRow[]>(isSuper ? '/tenants' : null);
  return React.useMemo((): { id: string; name: string; group: 'member' | 'admin' }[] => {
    // No domínio próprio de uma empresa só ela pode ser usada (a API recusa a troca).
    if (domainTenant) return [{ id: domainTenant.id, name: domainTenant.name, group: 'member' }];
    const map = new Map<string, { id: string; name: string; group: 'member' | 'admin' }>();
    for (const m of me?.memberships || []) map.set(m.tenantId, { id: m.tenantId, name: m.tenant.name, group: 'member' });
    for (const t of allTenants || []) if (!map.has(t.id) && t.status === 'ACTIVE') map.set(t.id, { id: t.id, name: t.name, group: 'admin' });
    return [...map.values()];
  }, [me?.memberships, allTenants, domainTenant]);
}

export function TenantSwitcher({ className }: { className?: string }) {
  const { me, switchTenant } = useAuth();
  const toast = useToast();
  const options = useSwitchableTenants();
  const [busy, setBusy] = React.useState(false);
  const current = me?.activeTenant?.id ?? '';

  if (!me) return null;
  // Domínio próprio: sem seletor, apenas o nome da empresa.
  if ((options.length <= 1 || me.domainTenant) && current) {
    return (
      <div className={cn('flex min-w-0 items-center gap-2 text-sm font-medium text-foreground', className)}>
        <Building2 className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{me.activeTenant?.name}</span>
      </div>
    );
  }

  const members = options.filter((o) => o.group === 'member');
  const admin = options.filter((o) => o.group === 'admin');

  async function onChange(id: string) {
    if (!id || id === current) return;
    setBusy(true);
    try {
      await switchTenant(id);
      toast.success('Empresa alterada', options.find((o) => o.id === id)?.name);
    } catch (err) {
      toast.error('Não foi possível trocar de empresa', errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={cn('flex min-w-0 items-center gap-2', className)}>
      {busy ? <Spinner className="h-4 w-4 text-muted-foreground" /> : <Building2 className="h-4 w-4 shrink-0 text-muted-foreground" />}
      <select
        aria-label="Empresa ativa"
        className="h-8 max-w-[240px] min-w-0 truncate rounded-md border border-border bg-surface px-2 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        value={current}
        disabled={busy}
        onChange={(e) => void onChange(e.target.value)}
      >
        {!current && <option value="">Selecione uma empresa</option>}
        {members.length > 0 && (
          <optgroup label="Minhas empresas">
            {members.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </optgroup>
        )}
        {admin.length > 0 && (
          <optgroup label="Todas as empresas (Super Admin)">
            {admin.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </div>
  );
}
