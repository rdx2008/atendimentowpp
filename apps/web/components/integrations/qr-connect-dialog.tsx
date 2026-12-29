'use client';

import * as React from 'react';
import { CheckCircle2, QrCode, RefreshCw, Smartphone } from 'lucide-react';
import { formatPhone, REALTIME_EVENTS } from '@lead/shared';
import { api, errorMessage } from '@/lib/api';
import { useRealtime } from '@/lib/auth';
import type { WhatsAppAccount } from '@/lib/types';
import { ConnectionBadge } from '@/components/status';
import { Alert, Button, Dialog, Field, Input, Spinner } from '@/components/ui';

interface QrResponse {
  account: WhatsAppAccount;
  qrCode: string | null;
  pairingCode: string | null;
  error?: string | null;
}

/** A Evolution pode devolver o base64 com ou sem o prefixo data URL. */
export function qrSrc(qr: string | null | undefined): string | null {
  if (!qr) return null;
  const v = qr.trim();
  if (v.startsWith('data:')) return v;
  return `data:image/png;base64,${v}`;
}

export function UnofficialWarning() {
  return (
    <Alert tone="warning" title="Conexão não oficial">
      A conexão por QR Code usa o WhatsApp Web (Evolution API), que não é oficial da Meta. Há risco de bloqueio ou banimento do número, principalmente com alto volume
      ou envios em massa. Para operações de alto volume, prefira a <strong>WhatsApp Cloud API oficial</strong>.
    </Alert>
  );
}

/**
 * Fluxo de conexão por QR Code (Evolution API).
 * - mode "create": pede um nome e cria a conta.
 * - mode "reconnect": gera um novo QR para uma conta existente.
 * Atualiza em tempo real (whatsapp.qrcode / whatsapp.connection) e faz polling a cada 10s como fallback.
 */
export function QrConnectDialog({
  open,
  onClose,
  account: existing,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  /** Conta existente (reconexão). Ausente = criar nova. */
  account?: WhatsAppAccount | null;
  onChanged: () => void;
}) {
  const [name, setName] = React.useState('');
  const [nameError, setNameError] = React.useState<string | null>(null);
  const [account, setAccount] = React.useState<WhatsAppAccount | null>(null);
  const [qr, setQr] = React.useState<string | null>(null);
  const [pairingCode, setPairingCode] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [connectedPhone, setConnectedPhone] = React.useState<string | null | undefined>(undefined);
  const [qrAt, setQrAt] = React.useState<number>(0);
  const accountId = account?.id ?? null;
  const connected = connectedPhone !== undefined;
  const onChangedRef = React.useRef(onChanged);
  onChangedRef.current = onChanged;
  const onCloseRef = React.useRef(onClose);
  onCloseRef.current = onClose;

  const apply = React.useCallback((r: QrResponse) => {
    setAccount(r.account);
    setStatus(r.account.connectionStatus);
    setQr(r.qrCode ?? null);
    setPairingCode(r.pairingCode ?? null);
    setQrAt(Date.now());
    setError(r.error ?? null);
    if (r.account.connectionStatus === 'CONNECTED') setConnectedPhone(r.account.phoneNumber ?? null);
  }, []);

  const requestQr = React.useCallback(
    async (id: string) => {
      setLoading(true);
      setError(null);
      try {
        apply(await api.post<QrResponse>(`/whatsapp/accounts/${id}/qrcode`));
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [apply],
  );

  // Reset ao abrir/fechar.
  React.useEffect(() => {
    if (!open) return;
    setName('');
    setNameError(null);
    setQr(null);
    setPairingCode(null);
    setError(null);
    setConnectedPhone(undefined);
    if (existing) {
      setAccount(existing);
      setStatus(existing.connectionStatus);
      void requestQr(existing.id);
    } else {
      setAccount(null);
      setStatus(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, existing?.id]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (n.length < 2 || n.length > 80) {
      setNameError('Informe um nome entre 2 e 80 caracteres');
      return;
    }
    setNameError(null);
    setLoading(true);
    setError(null);
    try {
      apply(await api.post<QrResponse>('/whatsapp/accounts', { provider: 'EVOLUTION', name: n }));
      onChangedRef.current();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  // Tempo real.
  useRealtime<{ accountId: string; qrCode: string | null; pairingCode: string | null }>(REALTIME_EVENTS.WHATSAPP_QRCODE, (p) => {
    if (!open || !accountId || p?.accountId !== accountId) return;
    if (p.qrCode) setQr(p.qrCode);
    if (p.pairingCode !== undefined) setPairingCode(p.pairingCode ?? null);
    setQrAt(Date.now());
    setStatus('QR_REQUIRED');
  });
  useRealtime<{ accountId: string; status: string; phoneNumber: string | null; reason: string | null }>(REALTIME_EVENTS.WHATSAPP_CONNECTION, (p) => {
    if (!open || !accountId || p?.accountId !== accountId) return;
    setStatus(p.status);
    if (p.status === 'CONNECTED') setConnectedPhone(p.phoneNumber ?? null);
    else if (p.status === 'ERROR' && p.reason) setError(p.reason);
  });

  // Polling de fallback a cada 10s enquanto o diálogo estiver aberto.
  React.useEffect(() => {
    if (!open || !accountId || connected) return;
    const t = setInterval(async () => {
      try {
        const a = await api.post<WhatsAppAccount>(`/whatsapp/accounts/${accountId}/refresh-status`);
        setStatus(a.connectionStatus);
        if (a.connectionStatus === 'CONNECTED') setConnectedPhone(a.phoneNumber ?? null);
      } catch {
        /* ignora falhas pontuais */
      }
    }, 10000);
    return () => clearInterval(t);
  }, [open, accountId, connected]);

  // Conectado: atualiza a lista e fecha automaticamente.
  React.useEffect(() => {
    if (!connected) return;
    onChangedRef.current();
    const t = setTimeout(() => onCloseRef.current(), 3500);
    return () => clearTimeout(t);
  }, [connected]);

  // Aviso de QR possivelmente expirado (~40s).
  const [now, setNow] = React.useState(Date.now());
  React.useEffect(() => {
    if (!open || !qr || connected) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [open, qr, connected]);
  const qrAge = qrAt ? Math.floor((now - qrAt) / 1000) : 0;
  const maybeExpired = qrAge > 45;

  const src = qrSrc(qr);
  const showNameStep = !existing && !account;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title={existing ? `Reconectar "${existing.name}"` : 'Conectar WhatsApp via QR Code'}
      description="Conexão via Evolution API (WhatsApp Web)."
      footer={
        connected ? (
          <Button onClick={onClose}>Concluir</Button>
        ) : showNameStep ? (
          <>
            <Button variant="outline" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" form="qr-name" loading={loading}>
              <QrCode className="h-4 w-4" /> Gerar QR Code
            </Button>
          </>
        ) : (
          <>
            <Button variant="outline" onClick={onClose}>
              Fechar
            </Button>
            <Button variant="secondary" loading={loading} disabled={!accountId} onClick={() => accountId && void requestQr(accountId)}>
              <RefreshCw className="h-4 w-4" /> Gerar novo QR Code
            </Button>
          </>
        )
      }
    >
      {connected ? (
        <div className="flex flex-col items-center gap-3 py-8 text-center">
          <CheckCircle2 className="h-14 w-14 text-emerald-500" />
          <p className="text-lg font-semibold">WhatsApp conectado!</p>
          {connectedPhone && <p className="text-sm text-muted-foreground">Número {formatPhone(connectedPhone)}</p>}
          <p className="text-xs text-muted-foreground">As novas mensagens já aparecerão no Atendimento.</p>
        </div>
      ) : showNameStep ? (
        <form id="qr-name" onSubmit={create} className="flex flex-col gap-4">
          <UnofficialWarning />
          {error && <Alert tone="danger">{error}</Alert>}
          <Field label="Nome da conexão" error={nameError ?? undefined} hint="Ex.: Comercial, Suporte, Loja Centro.">
            <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={80} invalid={!!nameError} />
          </Field>
        </form>
      ) : (
        <div className="grid gap-6 md:grid-cols-[auto_1fr]">
          <div className="flex flex-col items-center gap-2">
            <div className="flex h-[264px] w-[264px] items-center justify-center rounded-lg border border-border bg-white p-2">
              {src ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={src} alt="QR Code para conectar o WhatsApp" className={`h-full w-full object-contain ${maybeExpired ? 'opacity-40' : ''}`} />
              ) : loading ? (
                <Spinner className="h-8 w-8 text-muted-foreground" />
              ) : (
                <div className="flex flex-col items-center gap-2 px-4 text-center text-sm text-muted-foreground">
                  <QrCode className="h-10 w-10" />
                  Aguardando QR Code...
                </div>
              )}
            </div>
            {status && <ConnectionBadge status={status} />}
            {maybeExpired && <p className="text-xs text-amber-700">O QR Code pode ter expirado. Gere um novo.</p>}
          </div>
          <div className="flex flex-col gap-4 text-sm">
            {error && <Alert tone="danger" title="Não foi possível gerar o QR Code">{error}</Alert>}
            <div>
              <p className="mb-2 font-semibold">Como conectar</p>
              <ol className="list-decimal space-y-1.5 pl-5 text-muted-foreground">
                <li>Abra o WhatsApp no celular do número que será conectado.</li>
                <li>
                  Toque em <strong>Configurações</strong> (ou nos três pontos) e depois em <strong>Aparelhos conectados</strong>.
                </li>
                <li>
                  Toque em <strong>Conectar aparelho</strong> e aponte a câmera para o QR Code ao lado.
                </li>
                <li>Aguarde a confirmação — esta janela será atualizada automaticamente.</li>
              </ol>
            </div>
            {pairingCode && (
              <div className="rounded-md bg-muted px-4 py-3">
                <p className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Smartphone className="h-4 w-4" /> Ou conecte com o código de pareamento (opção “Conectar com número de telefone”):
                </p>
                <p className="mt-1 font-mono text-2xl font-semibold tracking-[0.3em]">{pairingCode}</p>
              </div>
            )}
            <p className="text-xs text-muted-foreground">O QR Code expira em cerca de 40 segundos e é renovado automaticamente enquanto esta janela estiver aberta.</p>
            <UnofficialWarning />
          </div>
        </div>
      )}
    </Dialog>
  );
}
