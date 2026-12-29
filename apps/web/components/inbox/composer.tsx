'use client';

import * as React from 'react';
import useSWR from 'swr';
import { FileText, Paperclip, Send, X } from 'lucide-react';
import { api, apiFetch, ApiError, errorMessage, parseError } from '@/lib/api';
import type { Message, QuickReply } from '@/lib/types';
import { Alert, Button, Dialog, Field, Select, Textarea } from '@/components/ui';
import { useToast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';

const MAX_FILE = 16 * 1024 * 1024;

function mediaType(mime: string): 'image' | 'video' | 'audio' | 'document' {
  if (/^image\/(jpeg|png|webp)$/.test(mime)) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'document';
}

interface Template {
  id: string;
  name: string;
  language: string;
  category: string | null;
}

function TemplateDialog({
  open,
  onClose,
  conversationId,
  accountId,
  onSent,
}: {
  open: boolean;
  onClose: () => void;
  conversationId: string;
  accountId: string;
  onSent: (m: Message) => void;
}) {
  const toast = useToast();
  const { data: templates, isLoading } = useSWR<Template[]>(open ? `/whatsapp/templates?accountId=${accountId}` : null);
  const [selected, setSelected] = React.useState('');
  const [params, setParams] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const tpl = templates?.find((t) => t.id === selected);

  async function send() {
    if (!tpl) return;
    setBusy(true);
    try {
      const m = await api.post<Message>('/messages', {
        conversationId,
        type: 'template',
        templateName: tpl.name,
        templateLanguage: tpl.language,
        templateParams: params
          .split('\n')
          .map((p) => p.trim())
          .filter(Boolean),
      });
      onSent(m);
      onClose();
    } catch (err) {
      toast.error('Falha ao enviar template', errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Enviar template aprovado"
      description="Fora da janela de 24h, a Cloud API só permite mensagens de template aprovadas pela Meta."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={() => void send()} loading={busy} disabled={!tpl}>
            Enviar template
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Template">
          <Select value={selected} onChange={(e) => setSelected(e.target.value)} disabled={isLoading}>
            <option value="">{isLoading ? 'Carregando...' : templates?.length ? 'Selecione' : 'Nenhum template aprovado'}</option>
            {templates?.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.language})
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Parâmetros (um por linha)" hint="Valores para {{1}}, {{2}}... do corpo do template.">
          <Textarea value={params} onChange={(e) => setParams(e.target.value)} rows={3} />
        </Field>
      </div>
    </Dialog>
  );
}

export function Composer({
  conversationId,
  accountId,
  disabled,
  disabledReason,
  windowExpired,
  onSent,
}: {
  conversationId: string;
  accountId: string;
  disabled?: boolean;
  disabledReason?: string;
  /** Cloud API com janela de 24h vencida. */
  windowExpired?: boolean;
  onSent: (m: Message) => void;
}) {
  const toast = useToast();
  const [text, setText] = React.useState('');
  const [file, setFile] = React.useState<File | null>(null);
  const [sending, setSending] = React.useState(false);
  const [windowClosed, setWindowClosed] = React.useState(false);
  const [templateOpen, setTemplateOpen] = React.useState(false);
  const [qrIndex, setQrIndex] = React.useState(0);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const textRef = React.useRef<HTMLTextAreaElement>(null);
  const { data: quickReplies } = useSWR<QuickReply[]>('/quick-replies');

  React.useEffect(() => {
    setText('');
    setFile(null);
    setWindowClosed(!!windowExpired);
  }, [conversationId, windowExpired]);

  const slash = text.startsWith('/') && !text.includes('\n') ? text.slice(1).toLowerCase() : null;
  const suggestions = React.useMemo(
    () => (slash === null ? [] : (quickReplies || []).filter((q) => q.shortcut.toLowerCase().includes(slash)).slice(0, 8)),
    [slash, quickReplies],
  );
  React.useEffect(() => setQrIndex(0), [slash]);

  function applyQuickReply(q: QuickReply) {
    setText(q.content);
    requestAnimationFrame(() => textRef.current?.focus());
  }

  async function send() {
    const body = text.trim();
    if (!body && !file) return;
    setSending(true);
    try {
      let payload: Record<string, unknown>;
      if (file) {
        if (file.size > MAX_FILE) throw new Error('Arquivo maior que 16 MB');
        const fd = new FormData();
        fd.append('file', file);
        const res = await apiFetch('/messages/media', { method: 'POST', body: fd });
        if (!res.ok) throw await parseError(res);
        const up = (await res.json()) as { mediaId: string; mimeType: string; fileName: string };
        payload = { conversationId, type: mediaType(up.mimeType || file.type), mediaId: up.mediaId, fileName: up.fileName, ...(body ? { text: body } : {}) };
      } else {
        payload = { conversationId, type: 'text', text: body };
      }
      const m = await api.post<Message>('/messages', payload);
      onSent(m);
      setText('');
      setFile(null);
      setWindowClosed(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'WINDOW_CLOSED') {
        setWindowClosed(true);
      } else {
        toast.error('Mensagem não enviada', errorMessage(err));
      }
    } finally {
      setSending(false);
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (suggestions.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setQrIndex((i) => (i + 1) % suggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setQrIndex((i) => (i - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        applyQuickReply(suggestions[qrIndex]);
        return;
      }
      if (e.key === 'Escape') {
        setText('');
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  }

  if (disabled) {
    return <div className="border-t border-border bg-muted/40 px-4 py-3 text-center text-sm text-muted-foreground">{disabledReason}</div>;
  }

  return (
    <div className="relative border-t border-border bg-surface p-3">
      {windowClosed && (
        <Alert tone="warning" className="mb-2" title="Janela de 24h encerrada">
          O cliente não envia mensagens há mais de 24h. Envie um template aprovado para reabrir a conversa.{' '}
          <button type="button" className="font-medium underline" onClick={() => setTemplateOpen(true)}>
            Escolher template
          </button>
        </Alert>
      )}
      {suggestions.length > 0 && (
        <div className="absolute right-3 bottom-full left-3 mb-1 max-h-64 overflow-y-auto rounded-md border border-border bg-surface shadow-lg">
          <p className="border-b border-border px-3 py-1.5 text-xs text-muted-foreground">Respostas rápidas · ↑↓ para navegar, Enter para usar</p>
          {suggestions.map((q, i) => (
            <button
              key={q.id}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                applyQuickReply(q);
              }}
              className={cn('block w-full px-3 py-2 text-left text-sm hover:bg-muted', i === qrIndex && 'bg-muted')}
            >
              <span className="font-medium text-primary">/{q.shortcut}</span>
              <span className="ml-2 line-clamp-1 text-muted-foreground">{q.content}</span>
            </button>
          ))}
        </div>
      )}
      {file && (
        <div className="mb-2 flex items-center gap-2 rounded-md bg-muted px-3 py-2 text-sm">
          <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{file.name}</span>
          <span className="text-xs text-muted-foreground">{(file.size / 1024 / 1024).toFixed(1)} MB</span>
          <button type="button" onClick={() => setFile(null)} aria-label="Remover anexo" className="text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      <div className="flex items-end gap-2">
        <input
          ref={fileRef}
          type="file"
          className="hidden"
          accept="image/jpeg,image/png,image/webp,video/mp4,video/3gpp,audio/ogg,audio/mpeg,audio/mp4,audio/aac,audio/amr,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.ms-excel,application/vnd.ms-powerpoint,text/plain"
          onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            if (f && f.size > MAX_FILE) toast.error('Arquivo muito grande', 'O limite é 16 MB.');
            else setFile(f);
            e.target.value = '';
          }}
        />
        <Button variant="ghost" size="icon" onClick={() => fileRef.current?.click()} aria-label="Anexar arquivo" title="Anexar arquivo">
          <Paperclip className="h-4 w-4" />
        </Button>
        <Textarea
          ref={textRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={file ? 'Legenda (opcional)' : 'Digite uma mensagem · "/" para respostas rápidas'}
          rows={1}
          className="max-h-40 min-h-[38px] resize-none"
        />
        <Button onClick={() => void send()} loading={sending} disabled={!text.trim() && !file} size="icon" aria-label="Enviar">
          {!sending && <Send className="h-4 w-4" />}
        </Button>
      </div>
      <TemplateDialog open={templateOpen} onClose={() => setTemplateOpen(false)} conversationId={conversationId} accountId={accountId} onSent={onSent} />
    </div>
  );
}
