'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth';
import { AdsTab } from '@/components/integrations/ads-tab';
import { DestinationsTab } from '@/components/integrations/destinations-tab';
import { WhatsAppTab } from '@/components/integrations/whatsapp-tab';
import { PageHeader, PageLoader, Tabs } from '@/components/ui';

const TAB_ALIASES: Record<string, string> = { anuncios: 'ads' };

function Integrations() {
  const { can } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const canWa = can('whatsapp.manage');
  const canInt = can('integrations.manage');
  const items = [
    { value: 'whatsapp', label: 'WhatsApp', hidden: !canWa },
    { value: 'ads', label: 'Anúncios', hidden: !canInt },
    { value: 'destinos', label: 'Destinos de conversão', hidden: !canInt },
  ];
  const visible = items.filter((i) => !i.hidden).map((i) => i.value);
  const raw = params.get('tab') || '';
  // "anuncios" é usado no retorno do login Google/Facebook (/integracoes?tab=anuncios&oauth=...).
  const requested = TAB_ALIASES[raw] ?? raw;
  const tab = visible.includes(requested) ? requested : visible[0];

  return (
    <div>
      <PageHeader title="Integrações" description="Conecte o WhatsApp, as contas de anúncio e os destinos de conversão." />
      <Tabs className="mb-6" items={items} value={tab ?? ''} onChange={(v) => router.replace(`${pathname}?tab=${v}`, { scroll: false })} />
      {tab === 'whatsapp' && <WhatsAppTab />}
      {tab === 'ads' && <AdsTab />}
      {tab === 'destinos' && <DestinationsTab canReports={can('reports.read')} />}
    </div>
  );
}

export default function IntegracoesPage() {
  return (
    <Suspense fallback={<PageLoader />}>
      <Integrations />
    </Suspense>
  );
}
