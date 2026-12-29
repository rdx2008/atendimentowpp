'use client';

import * as React from 'react';
import { Download, FileText } from 'lucide-react';
import { apiFetch, parseError, errorMessage } from '@/lib/api';
import type { Message } from '@/lib/types';
import { Spinner } from '@/components/ui/spinner';

/** Busca a mídia autenticada e devolve uma blob URL (revogada ao desmontar). */
function useMediaBlob(messageId: string, enabled: boolean) {
  const [state, setState] = React.useState<{ url: string | null; type: string | null; error: string | null; loading: boolean }>({
    url: null,
    type: null,
    error: null,
    loading: enabled,
  });
  React.useEffect(() => {
    if (!enabled) return;
    let revoked = false;
    let objectUrl: string | null = null;
    setState((s) => ({ ...s, loading: true, error: null }));
    (async () => {
      try {
        const res = await apiFetch(`/messages/${messageId}/media`);
        if (!res.ok) throw await parseError(res);
        const blob = await res.blob();
        if (revoked) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ url: objectUrl, type: blob.type, error: null, loading: false });
      } catch (err) {
        if (!revoked) setState({ url: null, type: null, error: errorMessage(err), loading: false });
      }
    })();
    return () => {
      revoked = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [messageId, enabled]);
  return state;
}

export function MessageMedia({ message }: { message: Message }) {
  const kind = message.messageType;
  const inline = kind === 'IMAGE' || kind === 'STICKER' || kind === 'AUDIO' || kind === 'VIDEO';
  const [requested, setRequested] = React.useState(inline);
  const media = useMediaBlob(message.id, !!message.mediaStorageKey && requested);

  if (!message.mediaStorageKey) {
    return <p className="text-xs italic opacity-70">[{kind.toLowerCase()} indisponível]</p>;
  }

  if (!inline) {
    // Documento: baixa sob demanda.
    if (media.url) {
      return (
        <a href={media.url} download={message.mediaFileName || 'arquivo'} target="_blank" rel="noreferrer" className="flex items-center gap-2 rounded-md bg-black/5 px-3 py-2 text-sm hover:bg-black/10">
          <FileText className="h-4 w-4 shrink-0" />
          <span className="truncate">{message.mediaFileName || 'Documento'}</span>
          <Download className="h-4 w-4 shrink-0" />
        </a>
      );
    }
    return (
      <button type="button" onClick={() => setRequested(true)} className="flex w-full items-center gap-2 rounded-md bg-black/5 px-3 py-2 text-left text-sm hover:bg-black/10">
        {media.loading ? <Spinner className="h-4 w-4" /> : <FileText className="h-4 w-4 shrink-0" />}
        <span className="truncate">{message.mediaFileName || 'Documento'}</span>
        {media.error && <span className="text-xs text-red-600">{media.error}</span>}
      </button>
    );
  }

  if (media.loading) {
    return (
      <div className="flex h-24 w-48 items-center justify-center rounded-md bg-black/5">
        <Spinner className="h-5 w-5 opacity-60" />
      </div>
    );
  }
  if (media.error || !media.url) return <p className="text-xs text-red-600">Não foi possível carregar a mídia{media.error ? `: ${media.error}` : ''}</p>;

  if (kind === 'AUDIO') return <audio controls src={media.url} className="max-w-[260px]" />;
  if (kind === 'VIDEO') return <video controls src={media.url} className="max-h-72 max-w-full rounded-md" />;
  return (
    <a href={media.url} target="_blank" rel="noreferrer">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={media.url} alt={message.mediaFileName || 'Imagem'} className={kind === 'STICKER' ? 'h-32 w-32 object-contain' : 'max-h-72 max-w-full rounded-md'} />
    </a>
  );
}
