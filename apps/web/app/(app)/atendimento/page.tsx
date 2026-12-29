'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import useSWR from 'swr';
import { MessageSquare, Search } from 'lucide-react';
import { formatPhone, LEAD_STATUS_LABELS, REALTIME_EVENTS } from '@lead/shared';
import { errorMessage } from '@/lib/api';
import { useAuth, useRealtime } from '@/lib/auth';
import { formatDate, formatTime } from '@/lib/format';
import type { Conversation, Paged } from '@/lib/types';
import { cn, qs } from '@/lib/utils';
import { ConversationPanel } from '@/components/inbox/conversation-panel';
import { EmptyState, Input, PageLoader, Select, Tabs } from '@/components/ui';

type Scope = 'mine' | 'queue' | 'all';

function useDebounced<T>(value: T, ms = 350) {
  const [v, setV] = React.useState(value);
  React.useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function lastAt(c: Conversation) {
  if (!c.lastMessageAt) return '';
  const d = new Date(c.lastMessageAt);
  const today = new Date();
  return d.toDateString() === today.toDateString() ? formatTime(d) : formatDate(d);
}

function Inbox() {
  const { can } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const selected = params.get('c');
  const canAll = can('conversations.all');
  const [scope, setScope] = React.useState<Scope>(canAll ? 'all' : 'mine');
  const [status, setStatus] = React.useState<'' | 'OPEN' | 'PENDING' | 'CLOSED'>('');
  const [search, setSearch] = React.useState('');
  const q = useDebounced(search.trim());

  const key = `/conversations${qs({ scope, status, search: q, pageSize: 50 })}`;
  const { data, error, isLoading, mutate } = useSWR<Paged<Conversation>>(key, { keepPreviousData: true });
  const refresh = React.useCallback(() => void mutate(), [mutate]);

  useRealtime(REALTIME_EVENTS.MESSAGE_NEW, refresh);
  useRealtime(REALTIME_EVENTS.CONVERSATION_UPDATED, refresh);

  const select = (id: string | null) => {
    const sp = new URLSearchParams(params.toString());
    if (id) sp.set('c', id);
    else sp.delete('c');
    router.replace(`${pathname}${sp.toString() ? `?${sp}` : ''}`, { scroll: false });
  };

  return (
    <div className="-m-4 flex h-[calc(100vh-3.5rem)] min-h-[480px] overflow-hidden bg-surface lg:-m-6">
      {/* Lista */}
      <aside className={cn('flex w-full flex-col border-r border-border md:w-[340px] md:shrink-0', selected && 'hidden md:flex')}>
        <div className="flex flex-col gap-2 border-b border-border p-3">
          <Tabs
            value={scope}
            onChange={(v) => setScope(v as Scope)}
            items={[
              { value: 'mine', label: 'Minhas' },
              { value: 'queue', label: 'Fila' },
              { value: 'all', label: 'Todas', hidden: !canAll },
            ]}
          />
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar nome ou telefone" className="h-8 pl-8" />
            </div>
            <Select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="h-8 w-[118px] text-xs" aria-label="Status">
              <option value="">Ativas</option>
              <option value="OPEN">Abertas</option>
              <option value="PENDING">Pendentes</option>
              <option value="CLOSED">Encerradas</option>
            </Select>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {error && <p className="p-4 text-sm text-red-600">{errorMessage(error)}</p>}
          {isLoading && !data && <PageLoader />}
          {data && data.items.length === 0 && (
            <EmptyState
              icon={MessageSquare}
              title={scope === 'queue' ? 'Fila vazia' : 'Nenhuma conversa'}
              description={scope === 'mine' ? 'Assuma conversas da fila para atendê-las.' : 'As novas conversas do WhatsApp aparecerão aqui.'}
            />
          )}
          <ul className="divide-y divide-border">
            {data?.items.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => select(c.id)}
                  className={cn('flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors hover:bg-muted/60', selected === c.id && 'bg-primary-soft/60')}
                >
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{c.contact?.name || formatPhone(c.contact?.phone) || 'Contato'}</span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">{lastAt(c)}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{c.lastMessagePreview || '—'}</span>
                    {c.unreadCount > 0 && (
                      <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground">
                        {c.unreadCount}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                    {c.whatsappAccount && <span className="truncate">{c.whatsappAccount.name}</span>}
                    {!c.assignedUserId && <span className="rounded bg-amber-100 px-1.5 text-amber-800">Fila</span>}
                    {c.lead && <span className="rounded bg-slate-100 px-1.5 text-slate-700">{LEAD_STATUS_LABELS[c.lead.status]}</span>}
                    {c.status === 'PENDING' && <span className="rounded bg-amber-50 px-1.5 text-amber-700">Pendente</span>}
                    {c.status === 'CLOSED' && <span className="rounded bg-slate-100 px-1.5">Encerrada</span>}
                  </div>
                </button>
              </li>
            ))}
          </ul>
          {data && data.total > data.items.length && (
            <p className="px-4 py-3 text-center text-xs text-muted-foreground">
              Mostrando {data.items.length} de {data.total}. Refine a busca para encontrar outras conversas.
            </p>
          )}
        </div>
      </aside>

      {/* Painel */}
      <section className={cn('min-w-0 flex-1', !selected && 'hidden md:block')}>
        {selected ? (
          <ConversationPanel key={selected} conversationId={selected} onBack={() => select(null)} onChanged={refresh} />
        ) : (
          <div className="flex h-full items-center justify-center">
            <EmptyState icon={MessageSquare} title="Selecione uma conversa" description="Escolha uma conversa na lista para ver as mensagens e responder." />
          </div>
        )}
      </section>
    </div>
  );
}

export default function AtendimentoPage() {
  return (
    <Suspense fallback={<PageLoader />}>
      <Inbox />
    </Suspense>
  );
}
