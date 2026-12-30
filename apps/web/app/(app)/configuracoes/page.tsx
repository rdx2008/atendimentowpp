'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth';
import { MembersTab } from '@/components/settings/members-tab';
import { NotificationsTab } from '@/components/settings/notifications-tab';
import { AuditTab, PlanTab, QuickRepliesTab, TeamsTab } from '@/components/settings/other-tabs';
import { ProfileTab } from '@/components/settings/profile-tab';
import { BrandingTab } from '@/components/settings/branding-tab';
import { TagsTab } from '@/components/settings/tags-tab';
import { PageHeader, PageLoader, Tabs } from '@/components/ui';

function Settings() {
  const { me, can } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const hasTenant = !!me?.activeTenant;
  const items = [
    { value: 'perfil', label: 'Meu perfil' },
    { value: 'usuarios', label: 'Usuários', hidden: !hasTenant },
    { value: 'equipes', label: 'Equipes', hidden: !hasTenant },
    { value: 'respostas', label: 'Respostas rápidas', hidden: !hasTenant || !can('conversations.own') },
    { value: 'etiquetas', label: 'Etiquetas', hidden: !hasTenant || !can('leads.read') },
    { value: 'marca', label: 'Marca e domínio', hidden: !hasTenant },
    { value: 'notificacoes', label: 'Notificações', hidden: !hasTenant && !me?.user.isSuperAdmin },
    { value: 'plano', label: 'Plano e uso', hidden: !hasTenant },
    { value: 'auditoria', label: 'Auditoria', hidden: !hasTenant || !can('audit.read') },
  ];
  const visible = items.filter((i) => !i.hidden).map((i) => i.value);
  const requested = params.get('tab') || 'perfil';
  const tab = visible.includes(requested) ? requested : 'perfil';

  return (
    <div>
      <PageHeader title="Configurações" description={me?.activeTenant ? `Empresa: ${me.activeTenant.name}` : undefined} />
      <Tabs className="mb-6" items={items} value={tab} onChange={(v) => router.replace(`${pathname}?tab=${v}`, { scroll: false })} />
      {tab === 'perfil' && <ProfileTab autoStartMfa={params.get('mfa') === 'setup'} />}
      {tab === 'usuarios' && <MembersTab />}
      {tab === 'equipes' && <TeamsTab />}
      {tab === 'respostas' && <QuickRepliesTab />}
      {tab === 'etiquetas' && <TagsTab />}
      {tab === 'marca' && <BrandingTab />}
      {tab === 'notificacoes' && <NotificationsTab />}
      {tab === 'plano' && <PlanTab />}
      {tab === 'auditoria' && <AuditTab />}
    </div>
  );
}

export default function ConfiguracoesPage() {
  return (
    <Suspense fallback={<PageLoader />}>
      <Settings />
    </Suspense>
  );
}
