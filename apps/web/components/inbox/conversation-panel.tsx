'use client';

import * as React from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { AlertTriangle, ArrowLeft, ArrowRightLeft, Check, CheckCheck, Clock, ExternalLink, Eye, UserCheck } from 'lucide-react';
import { formatPhone, REALTIME_EVENTS } from '@lead/shared';
import { api, errorMessage } from '@/lib/api';
import { useAuth, useRealtime } from '@/lib/auth';
import { formatDate, formatTime } from '@/lib/format';
import { CONVERSATION_STATUS_LABELS, PROVIDER_LABELS } from '@/lib/labels';
import type { Conversation, LeadDetail, Member, Message } from '@/lib/types';
import { cn } from '@/lib/utils';
import { AttributionBadge, LeadStatusBadge } from '@/components/status';
import { TagList } from '@/components/tags/tag-badge';
import { TagPicker } from '@/components/tags/tag-picker';
import { Badge, Button, Dialog, Field, PageLoader, Select, Spinner } from '@/components/ui';
import { useToast } from '@/components/ui/toast';
import { Composer } from './composer';
import { MessageMedia } from './message-media';

function DeliveryIcon({ status }: { status: Message['deliveryStatus'] }) {
  if (status === 'PENDING') return <Clock className="h-3.5 w-3.5" aria-label="Pendente" />;
  if (status === 'SENT') return <Check className="h-3.5 w-3.5" aria-label="Enviada" />;
  if (status === 'DELIVERED') return <CheckCheck className="h-3.5 w-3.5" aria-label="Entregue" />;
  if (status === 'READ') return <CheckCheck className="h-3.5 w-3.5 text-sky-500" aria-label="Lida" />;
  if (status === 'FAILED') return <AlertTriangle className="h-3.5 w-3.5 text-red-500" aria-label="Falhou" />;
  return null;
}

function Bubble({ m, members }: { m: Message; members: Map<string, string> }) {
  const out = m.direction === 'OUTBOUND';
  const hasMedia = ['IMAGE', 'AUDIO', 'VIDEO', 'DOCUMENT', 'STICKER'].includes(m.messageType);
  const time = m.sentAt || m.receivedAt || m.createdAt;
  return (
    <div className={cn('flex', out ? 'justify-end' : 'justify-start')}>
      <div className={cn('max-w-[80%] rounded-lg px-3 py-2 text-sm shadow-sm', out ? 'bg-teal-50 text-foreground ring-1 ring-teal-100' : 'bg-surface ring-1 ring-border')}>
        {out && m.sentByUserId && <p className="mb-0.5 text-[11px] font-medium text-primary">{members.get(m.sentByUserId) ?? 'Atendente'}</p>}
        {out && m.sentFromDevice && !m.sentByUserId && <p className="mb-0.5 text-[11px] font-medium text-muted-foreground">Enviada pelo celular</p>}
        {hasMedia && (
          <div className="mb-1">
            <MessageMedia message={m} />
          </div>
        )}
        {m.messageType === 'LOCATION' && !m.content && <p className="italic opacity-70">[localização]</p>}
        {m.messageType === 'CONTACT' && !m.content && <p className="italic opacity-70">[contato]</p>}
        {m.messageType === 'REACTION' && <p className="text-lg">{m.content}</p>}
        {m.content && m.messageType !== 'REACTION' && <p className="break-words whitespace-pre-wrap">{m.content}</p>}
        {m.messageType === 'UNKNOWN' && !m.content && <p className="italic opacity-70">[mensagem não suportada]</p>}
        <div className="mt-1 flex items-center justify-end gap-1 text-[11px] text-muted-foreground">
          <span>{formatTime(time)}</span>
          {out && <DeliveryIcon status={m.deliveryStatus} />}
        </div>
        {m.deliveryStatus === 'FAILED' && m.errorMessage && <p className="mt-1 text-[11px] text-red-600">{m.errorMessage}</p>}
      </div>
    </div>
  );
}

type ConversationDetail = Conversation & { contact: Conversation['contact'] & { email?: string | null } };

function TransferDialog({ open, onClose, conversation, members, onDone }: { open: boolean; onClose: () => void; conversation: Conversation; members: Member[]; onDone: (c: Conversation) => void }) {
  const toast = useToast();
  const [userId, setUserId] = React.useState(conversation.assignedUserId ?? '');
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => setUserId(conversation.assignedUserId ?? ''), [conversation.assignedUserId, open]);
  async function submit() {
    setBusy(true);
    try {
      const c = await api.post<Conversation>(`/conversations/${conversation.id}/assign`, { userId: userId || null });
      onDone(c);
      toast.success(userId ? 'Conversa transferida' : 'Conversa devolvida à fila');
      onClose();
    } catch (err) {
      toast.error('Não foi possível transferir', errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Transferir conversa"
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={() => void submit()} loading={busy}>
            Transferir
          </Button>
        </>
      }
    >
      <Field label="Atendente responsável">
        <Select value={userId} onChange={(e) => setUserId(e.target.value)}>
          <option value="">Sem atendente (fila)</option>
          {members
            .filter((m) => m.status === 'ACTIVE' && m.role !== 'VIEWER')
            .map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name} ({m.email})
              </option>
            ))}
        </Select>
      </Field>
    </Dialog>
  );
}

const PAGE = 50;

/** Etiquetas do lead vinculado à conversa (usa o mesmo cache da página do lead). */
function ConversationLeadTags({ leadId }: { leadId: string }) {
  const { can } = useAuth();
  const { data: lead, mutate } = useSWR<LeadDetail>(can('leads.read') ? `/leads/${leadId}` : null);
  useRealtime<Partial<LeadDetail> & { id?: string }>(REALTIME_EVENTS.LEAD_UPDATED, (l) => {
    if (l?.id !== leadId) return;
    const partial = Object.keys(l).every((k) => k === 'id' || k === 'tags');
    if (partial) void mutate((prev) => (prev ? { ...prev, ...l } : prev), { revalidate: false });
    else void mutate();
  });
  if (!lead) return null;
  const tags = lead.tags ?? [];
  if (!tags.length && !can('leads.write')) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      <TagList tags={tags} max={6} />
      {can('leads.write') && (
        <TagPicker
          leadId={leadId}
          value={tags}
          className="h-6 px-2 text-[11px]"
          onSaved={(next) => void mutate((prev) => (prev ? { ...prev, tags: next } : prev), { revalidate: false })}
        />
      )}
    </div>
  );
}

export function ConversationPanel({ conversationId, onBack, onChanged }: { conversationId: string; onBack: () => void; onChanged: () => void }) {
  const { me, can } = useAuth();
  const toast = useToast();
  const { data: conv, mutate: mutateConv, error: convError } = useSWR<ConversationDetail>(`/conversations/${conversationId}`);
  const { data: members = [] } = useSWR<Member[]>('/members');
  const memberNames = React.useMemo(() => new Map(members.map((m) => [m.userId, m.name])), [members]);

  const [messages, setMessages] = React.useState<Message[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadingOlder, setLoadingOlder] = React.useState(false);
  const [hasMore, setHasMore] = React.useState(true);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [transferOpen, setTransferOpen] = React.useState(false);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const stickBottom = React.useRef(true);

  const scrollToBottom = React.useCallback(() => {
    requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }, []);

  // Carrega as últimas mensagens.
  React.useEffect(() => {
    let cancelled = false;
    setMessages([]);
    setLoading(true);
    setHasMore(true);
    api
      .get<Message[]>(`/conversations/${conversationId}/messages?limit=${PAGE}`)
      .then((rows) => {
        if (cancelled) return;
        setMessages(rows);
        setHasMore(rows.length >= PAGE);
        stickBottom.current = true;
        scrollToBottom();
      })
      .catch((err) => !cancelled && toast.error('Erro ao carregar mensagens', errorMessage(err)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [conversationId, scrollToBottom, toast]);

  // Marca como lida ao abrir.
  React.useEffect(() => {
    if (conv && conv.unreadCount > 0 && conv.id === conversationId) {
      api
        .post(`/conversations/${conversationId}/read`)
        .then(() => {
          void mutateConv();
          onChanged();
        })
        .catch(() => undefined);
    }
  }, [conv, conversationId, mutateConv, onChanged]);

  async function loadOlder() {
    const oldest = messages[0];
    if (!oldest) return;
    const el = scrollRef.current;
    const prevHeight = el?.scrollHeight ?? 0;
    setLoadingOlder(true);
    try {
      const rows = await api.get<Message[]>(`/conversations/${conversationId}/messages?limit=${PAGE}&before=${encodeURIComponent(oldest.createdAt)}`);
      setHasMore(rows.length >= PAGE);
      setMessages((all) => {
        const ids = new Set(all.map((m) => m.id));
        return [...rows.filter((r) => !ids.has(r.id)), ...all];
      });
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - prevHeight;
      });
    } catch (err) {
      toast.error('Erro ao carregar mensagens antigas', errorMessage(err));
    } finally {
      setLoadingOlder(false);
    }
  }

  const upsertMessage = React.useCallback(
    (m: Message) => {
      setMessages((all) => {
        const i = all.findIndex((x) => x.id === m.id);
        if (i >= 0) {
          const copy = all.slice();
          copy[i] = { ...copy[i], ...m };
          return copy;
        }
        return [...all, m];
      });
      if (stickBottom.current) scrollToBottom();
    },
    [scrollToBottom],
  );

  useRealtime<{ conversationId: string; message: Message }>(REALTIME_EVENTS.MESSAGE_NEW, (p) => {
    if (p?.conversationId === conversationId && p.message) {
      upsertMessage(p.message);
      if (p.message.direction === 'INBOUND') void mutateConv();
    }
  });
  useRealtime<any>(REALTIME_EVENTS.MESSAGE_STATUS, (p) => {
    const id = p?.messageId ?? p?.id ?? p?.message?.id;
    const status = p?.deliveryStatus ?? p?.status ?? p?.message?.deliveryStatus;
    if (!id || !status) return;
    if (p?.conversationId && p.conversationId !== conversationId) return;
    setMessages((all) => all.map((m) => (m.id === id ? { ...m, deliveryStatus: status, errorMessage: p?.errorMessage ?? p?.error ?? m.errorMessage } : m)));
  });
  useRealtime<Conversation>(REALTIME_EVENTS.CONVERSATION_UPDATED, (c) => {
    if (c?.id === conversationId) void mutateConv();
  });

  async function action(name: string, fn: () => Promise<unknown>, success?: string) {
    setBusy(name);
    try {
      await fn();
      await mutateConv();
      onChanged();
      if (success) toast.success(success);
    } catch (err) {
      toast.error('Ação não concluída', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  if (convError) return <div className="p-6 text-sm text-red-600">{errorMessage(convError)}</div>;
  if (!conv) return <PageLoader />;

  const userId = me?.user.id;
  const assignedName = conv.assignedUserId ? memberNames.get(conv.assignedUserId) ?? 'Atendente' : null;
  const canAssign = can('conversations.assign');
  const mineOrManager = !conv.assignedUserId || conv.assignedUserId === userId || can('conversations.all');
  const accountOk = conv.whatsappAccount?.connectionStatus === 'CONNECTED';
  const windowExpired =
    conv.whatsappAccount?.provider === 'CLOUD_API' && (!conv.windowExpiresAt || new Date(conv.windowExpiresAt).getTime() < Date.now());
  const st = CONVERSATION_STATUS_LABELS[conv.status];

  let lastDay = '';

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
        <button type="button" onClick={onBack} className="rounded p-1 hover:bg-muted md:hidden" aria-label="Voltar">
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate font-semibold">{conv.contact?.name || formatPhone(conv.contact?.phone) || 'Contato'}</p>
            <Badge tone={st.tone}>{st.label}</Badge>
            {conv.lead && <LeadStatusBadge status={conv.lead.status} />}
            {conv.lead && <AttributionBadge status={conv.lead.attributionStatus} />}
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {formatPhone(conv.contact?.phone)} · {conv.whatsappAccount?.name}
            {conv.whatsappAccount && ` (${PROVIDER_LABELS[conv.whatsappAccount.provider] ?? conv.whatsappAccount.provider})`}
            {' · '}
            {assignedName ? `Atendente: ${assignedName}` : 'Na fila'}
          </p>
          {conv.lead && <ConversationLeadTags leadId={conv.lead.id} />}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {conv.lead && (
            <Link href={`/leads/${conv.lead.id}`} className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-3 text-xs font-medium hover:bg-muted">
              Ver lead <ExternalLink className="h-3 w-3" />
            </Link>
          )}
          {!conv.assignedUserId && (
            <Button size="sm" loading={busy === 'claim'} onClick={() => void action('claim', () => api.post(`/conversations/${conv.id}/claim`), 'Conversa assumida')}>
              <UserCheck className="h-4 w-4" /> Assumir
            </Button>
          )}
          {canAssign && (
            <Button size="sm" variant="outline" onClick={() => setTransferOpen(true)}>
              <ArrowRightLeft className="h-4 w-4" /> Transferir
            </Button>
          )}
          {conv.unreadCount > 0 && (
            <Button size="sm" variant="ghost" loading={busy === 'read'} onClick={() => void action('read', () => api.post(`/conversations/${conv.id}/read`))} title="Marcar como lida">
              <Eye className="h-4 w-4" />
            </Button>
          )}
          {mineOrManager && (
            <select
              aria-label="Status da conversa"
              className="h-8 rounded-md border border-border bg-surface px-2 text-xs font-medium"
              value={conv.status}
              disabled={busy === 'status'}
              onChange={(e) => {
                const status = e.target.value;
                void action('status', () => api.patch(`/conversations/${conv.id}/status`, { status }), 'Status atualizado');
              }}
            >
              <option value="OPEN">Aberta</option>
              <option value="PENDING">Pendente</option>
              <option value="CLOSED">Encerrada</option>
            </select>
          )}
        </div>
      </div>

      {/* Mensagens */}
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto bg-slate-50 px-4 py-4"
        onScroll={(e) => {
          const el = e.currentTarget;
          stickBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {loading ? (
          <PageLoader label="Carregando mensagens..." />
        ) : (
          <div className="flex flex-col gap-2">
            {hasMore && messages.length > 0 && (
              <div className="flex justify-center">
                <Button variant="outline" size="sm" loading={loadingOlder} onClick={() => void loadOlder()}>
                  Carregar mensagens anteriores
                </Button>
              </div>
            )}
            {messages.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">Nenhuma mensagem nesta conversa.</p>}
            {messages.map((m) => {
              const day = formatDate(m.sentAt || m.receivedAt || m.createdAt);
              const showDay = day !== lastDay;
              lastDay = day;
              return (
                <React.Fragment key={m.id}>
                  {showDay && (
                    <div className="my-2 flex justify-center">
                      <span className="rounded-full bg-white px-3 py-0.5 text-[11px] text-muted-foreground shadow-sm ring-1 ring-border">{day}</span>
                    </div>
                  )}
                  <Bubble m={m} members={memberNames} />
                </React.Fragment>
              );
            })}
            {busy === 'sending' && <Spinner className="mx-auto h-4 w-4" />}
          </div>
        )}
      </div>

      <Composer
        conversationId={conv.id}
        accountId={conv.whatsappAccountId}
        windowExpired={windowExpired}
        disabled={conv.status === 'CLOSED' || !accountOk || !mineOrManager}
        disabledReason={
          conv.status === 'CLOSED'
            ? 'Conversa encerrada. Reabra-a alterando o status para enviar mensagens.'
            : !accountOk
              ? 'O número de WhatsApp desta conversa está desconectado.'
              : 'Conversa atribuída a outro atendente.'
        }
        onSent={(m) => {
          stickBottom.current = true;
          upsertMessage(m);
          void mutateConv();
          onChanged();
        }}
      />

      {canAssign && (
        <TransferDialog
          open={transferOpen}
          onClose={() => setTransferOpen(false)}
          conversation={conv}
          members={members}
          onDone={() => {
            void mutateConv();
            onChanged();
          }}
        />
      )}
    </div>
  );
}
