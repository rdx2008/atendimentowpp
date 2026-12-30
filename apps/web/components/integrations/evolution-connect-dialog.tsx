'use client';

import * as React from 'react';
import { CheckCircle2, Copy, KeyRound, QrCode, RefreshCw, Smartphone } from 'lucide-react';
import { formatPhone, REALTIME_EVENTS } from '@lead/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useRealtime } from '@/lib/auth';
import type { WhatsAppAccount } from '@/lib/types';
import { ConnectionBadge } from '@/components/status';
import { Alert, Button, Dialog, Field, Input, Segmented, Spinner } from '@/components/ui';
import { useToast } from '@/components/ui/toast';
import { qrSrc, UnofficialWarning } from './qr-connect-dialog';

type Mode = 'qr' | 'pairing';

interface ConnectResponse {
  account: WhatsAppAccount;
  qrCode: string | null;
  pairingCode: string | null;
  pairingCodeError?: string | null;
  error?: string | null;
}

interface PairingResponse extends ConnectResponse {
  expiresInSeconds: number;
}

const MODE_OPTIONS: { value: Mode; label: React.ReactNode }[] = [
  {
    value: 'qr',
    label: (
      <span className="inline-flex items-center gap-1.5">
        <QrCode className="h-3.5 w-3.5" /> QR Code
      </span>
    ),
  },
  {
    value: 'pairing',
    label: (
      <span className="inline-flex items-center gap-1.5">
        <KeyRound className="h-3.5 w-3.5" /> Código de pareamento
      </span>
    ),
  },
];

/** Código de 8 caracteres exibido como XXXX-XXXX (como no WhatsApp). */
export function formatPairingCode(code: string | null | undefined): string {
  const v = (code || '').replace(/[^0-9a-z]/gi, '').toUpperCase();
  return v.length === 8 ? `${v.slice(0, 4)}-${v.slice(4)}` : v;
}

/** Número salvo (55DDDNNNNNNNNN) → texto editável com DDD. */
function phoneForInput(phone: string | null | undefined): string {
  if (!phone) return '';
  return phone.startsWith('55') ? formatPhone(phone).replace(/^\+55\s*/, '') : `+${phone}`;
}

/**
 * Número usado no pareamento (espelha `pairingPhoneDigits` de @lead/integrations): só dígitos,
 * com 55 quando não há DDI, sem inserir o nono dígito — o código vale para o número exato da
 * conta no WhatsApp, e contas antigas podem estar registradas sem o 9.
 */
function pairingDigits(raw: string): string | null {
  const international = /^\s*(\+|00)/.test(raw || '');
  let d = (raw || '').replace(/\D/g, '');
  if (international) {
    d = d.replace(/^00/, '');
  } else {
    if (d.startsWith('0') && (d.length === 11 || d.length === 12)) d = d.slice(1);
    if (d.length === 10 || d.length === 11) d = '55' + d;
  }
  const valid = d.startsWith('55') ? d.length === 12 || d.length === 13 : d.length >= 10 && d.length <= 15;
  return valid ? d : null;
}

function validatePhone(raw: string): string | null {
  if (raw.replace(/\D/g, '').length < 10) return 'Informe o número com DDD, ex.: (11) 98765-4321';
  if (!pairingDigits(raw)) return 'Telefone inválido';
  return null;
}

/**
 * Conexão via Evolution API (WhatsApp Web) por QR Code ou por código de pareamento
 * ("Conectar com número de telefone").
 * - Sem `account`: pede o nome, cria a conta e segue no modo escolhido.
 * - Com `account`: reconexão de uma conta existente.
 * Atualiza em tempo real (whatsapp.qrcode / whatsapp.connection) e faz polling a cada 10s como fallback.
 */
export function EvolutionConnectDialog({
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
  const toast = useToast();
  const [mode, setMode] = React.useState<Mode>('qr');
  const [name, setName] = React.useState('');
  const [nameError, setNameError] = React.useState<string | null>(null);
  const [phone, setPhone] = React.useState('');
  const [phoneError, setPhoneError] = React.useState<string | null>(null);
  const [account, setAccount] = React.useState<WhatsAppAccount | null>(null);
  const [qr, setQr] = React.useState<string | null>(null);
  const [qrAt, setQrAt] = React.useState(0);
  const [pairingCode, setPairingCode] = React.useState<string | null>(null);
  const [pairingError, setPairingError] = React.useState<string | null>(null);
  /** Telefone para o qual o código atual foi gerado (null = ainda no formulário). */
  const [pairingPhone, setPairingPhone] = React.useState<string | null>(null);
  const [expiresAt, setExpiresAt] = React.useState(0);
  const [status, setStatus] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [connectedPhone, setConnectedPhone] = React.useState<string | null | undefined>(undefined);
  const accountId = account?.id ?? null;
  const connected = connectedPhone !== undefined;
  const onChangedRef = React.useRef(onChanged);
  onChangedRef.current = onChanged;
  const onCloseRef = React.useRef(onClose);
  onCloseRef.current = onClose;
  const modeRef = React.useRef(mode);
  modeRef.current = mode;
  const pairingCodeRef = React.useRef(pairingCode);
  pairingCodeRef.current = pairingCode;

  const applyAccount = React.useCallback((a: WhatsAppAccount) => {
    setAccount(a);
    setStatus(a.connectionStatus);
    if (a.connectionStatus === 'CONNECTED') setConnectedPhone(a.phoneNumber ?? null);
  }, []);

  const requestQr = React.useCallback(
    async (id: string) => {
      setLoading(true);
      setError(null);
      try {
        const r = await api.post<ConnectResponse>(`/whatsapp/accounts/${id}/qrcode`);
        applyAccount(r.account);
        setQr(r.qrCode ?? null);
        setQrAt(Date.now());
        setError(r.error ?? null);
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [applyAccount],
  );

  const requestPairing = React.useCallback(
    async (id: string, phoneNumber: string) => {
      setLoading(true);
      setError(null);
      setPairingError(null);
      try {
        const r = await api.post<PairingResponse>(`/whatsapp/accounts/${id}/pairing-code`, { phoneNumber });
        applyAccount(r.account);
        setQr(r.qrCode ?? null);
        setQrAt(Date.now());
        setPairingPhone(phoneNumber);
        setPairingCode(r.pairingCode ?? null);
        setPairingError(r.pairingCodeError ?? null);
        setExpiresAt(Date.now() + (r.expiresInSeconds || 60) * 1000);
        setError(r.error ?? null);
      } catch (err) {
        setError(errorMessage(err));
        if (err instanceof ApiError && err.fieldErrors().phoneNumber) setPhoneError(err.fieldErrors().phoneNumber);
      } finally {
        setLoading(false);
      }
    },
    [applyAccount],
  );

  // Reset ao abrir/fechar.
  React.useEffect(() => {
    if (!open) return;
    setMode('qr');
    setName('');
    setNameError(null);
    setPhone(phoneForInput(existing?.phoneNumber));
    setPhoneError(null);
    setQr(null);
    setPairingCode(null);
    setPairingError(null);
    setPairingPhone(null);
    setExpiresAt(0);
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

  function changeMode(m: Mode) {
    if (m === mode) return;
    setMode(m);
    setError(null);
    // Voltando ao QR com a conta já criada: gera um QR novo se não houver um na tela.
    if (m === 'qr' && accountId && !qr && !loading) void requestQr(accountId);
  }

  function checkPhone(): string | null {
    const msg = validatePhone(phone);
    setPhoneError(msg);
    return msg ? null : phone.trim();
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim();
    const nErr = n.length < 2 || n.length > 80 ? 'Informe um nome entre 2 e 80 caracteres' : null;
    setNameError(nErr);
    const phoneNumber = mode === 'pairing' ? checkPhone() : null;
    if (nErr || (mode === 'pairing' && !phoneNumber)) return;
    setLoading(true);
    setError(null);
    try {
      const r = await api.post<ConnectResponse>('/whatsapp/accounts', { provider: 'EVOLUTION', name: n });
      onChangedRef.current();
      applyAccount(r.account);
      setQr(r.qrCode ?? null);
      setQrAt(Date.now());
      setError(r.error ?? null);
      if (phoneNumber && !r.error && r.account.connectionStatus !== 'CONNECTED') {
        await requestPairing(r.account.id, phoneNumber);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  function submitPhone(e: React.FormEvent) {
    e.preventDefault();
    const phoneNumber = checkPhone();
    if (phoneNumber && accountId) void requestPairing(accountId, phoneNumber);
  }

  // Tempo real.
  useRealtime<{ accountId: string; qrCode: string | null; pairingCode?: string | null }>(REALTIME_EVENTS.WHATSAPP_QRCODE, (p) => {
    if (!open || !accountId || p?.accountId !== accountId) return;
    if (p.qrCode) {
      setQr(p.qrCode);
      setQrAt(Date.now());
    }
    // Novo código (a Evolution pode renovar a cada QR): reinicia a contagem.
    if (modeRef.current === 'pairing' && p.pairingCode) {
      if (p.pairingCode !== pairingCodeRef.current) setExpiresAt(Date.now() + 60000);
      setPairingCode(p.pairingCode);
      setPairingError(null);
    }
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

  // Relógio para a validade do QR (~40s) e a contagem do código (~60s).
  const [now, setNow] = React.useState(Date.now());
  const ticking = open && !connected && ((mode === 'qr' && !!qr) || (mode === 'pairing' && !!pairingCode));
  React.useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking]);
  const qrExpired = qrAt ? now - qrAt > 45000 : false;
  const secondsLeft = expiresAt ? Math.max(0, Math.ceil((expiresAt - now) / 1000)) : 0;
  const codeExpired = !!pairingCode && secondsLeft === 0;

  async function copyCode() {
    if (!pairingCode) return;
    try {
      await navigator.clipboard.writeText(pairingCode.replace(/[^0-9a-z]/gi, '').toUpperCase());
      toast.success('Código copiado');
    } catch {
      toast.error('Não foi possível copiar', 'Digite o código manualmente no celular.');
    }
  }

  const src = qrSrc(qr);
  const showNameStep = !existing && !account;
  const showPhoneForm = mode === 'pairing' && !showNameStep && !pairingPhone;

  let footer: React.ReactNode;
  if (connected) {
    footer = <Button onClick={onClose}>Concluir</Button>;
  } else if (showNameStep) {
    footer = (
      <>
        <Button variant="outline" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" form="evo-name" loading={loading}>
          {mode === 'pairing' ? (
            <>
              <KeyRound className="h-4 w-4" /> Gerar código
            </>
          ) : (
            <>
              <QrCode className="h-4 w-4" /> Gerar QR Code
            </>
          )}
        </Button>
      </>
    );
  } else if (showPhoneForm) {
    footer = (
      <>
        <Button variant="outline" onClick={onClose}>
          Fechar
        </Button>
        <Button type="submit" form="evo-phone" loading={loading} disabled={!accountId}>
          <KeyRound className="h-4 w-4" /> Gerar código
        </Button>
      </>
    );
  } else {
    footer = (
      <>
        <Button variant="outline" onClick={onClose}>
          Fechar
        </Button>
        {mode === 'pairing' ? (
          <Button variant="secondary" loading={loading} disabled={!accountId || !pairingPhone} onClick={() => accountId && pairingPhone && void requestPairing(accountId, pairingPhone)}>
            <RefreshCw className="h-4 w-4" /> Gerar novo código
          </Button>
        ) : (
          <Button variant="secondary" loading={loading} disabled={!accountId} onClick={() => accountId && void requestQr(accountId)}>
            <RefreshCw className="h-4 w-4" /> Gerar novo QR Code
          </Button>
        )}
      </>
    );
  }

  const phoneField = (
    <Field
      label="Número do WhatsApp que será conectado"
      error={phoneError ?? undefined}
      hint="Com DDD, ex.: (11) 98765-4321, exatamente como está no WhatsApp (com ou sem o 9). De outro país: inclua o DDI (ex.: +351 912 345 678). O código só funciona nesse número."
    >
      <Input
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        inputMode="tel"
        autoComplete="tel"
        placeholder="(11) 98765-4321"
        maxLength={20}
        invalid={!!phoneError}
        autoFocus={!showNameStep}
      />
    </Field>
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title={existing ? `Reconectar "${existing.name}"` : 'Conectar WhatsApp (Evolution API)'}
      description="Conexão via Evolution API (WhatsApp Web), por QR Code ou código de pareamento."
      footer={footer}
    >
      {connected ? (
        <div className="flex flex-col items-center gap-3 py-8 text-center">
          <CheckCircle2 className="h-14 w-14 text-emerald-500" />
          <p className="text-lg font-semibold">WhatsApp conectado!</p>
          {connectedPhone && <p className="text-sm text-muted-foreground">Número {formatPhone(connectedPhone)}</p>}
          <p className="text-xs text-muted-foreground">As novas mensagens já aparecerão no Atendimento.</p>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Segmented options={MODE_OPTIONS} value={mode} onChange={changeMode} />
            {status && !showNameStep && <ConnectionBadge status={status} />}
          </div>

          {showNameStep ? (
            <form id="evo-name" onSubmit={create} className="flex flex-col gap-4">
              <UnofficialWarning />
              {error && <Alert tone="danger">{error}</Alert>}
              <Field label="Nome da conexão" error={nameError ?? undefined} hint="Ex.: Comercial, Suporte, Loja Centro.">
                <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={80} invalid={!!nameError} />
              </Field>
              {mode === 'pairing' && phoneField}
            </form>
          ) : showPhoneForm ? (
            <form id="evo-phone" onSubmit={submitPhone} className="flex flex-col gap-4 text-sm">
              {error && <Alert tone="danger" title="Não foi possível gerar o código">{error}</Alert>}
              <p className="text-muted-foreground">
                Use esta opção quando não for possível ler o QR Code (por exemplo, quando o painel está aberto no próprio celular). Informe o número e digite no WhatsApp o
                código que aparecerá aqui.
              </p>
              {phoneField}
              <UnofficialWarning />
            </form>
          ) : mode === 'pairing' ? (
            <div className="grid gap-6 md:grid-cols-[minmax(0,280px)_1fr]">
              <div className="flex flex-col items-center gap-3 rounded-lg border border-border bg-muted/40 p-5 text-center">
                <p className="text-xs text-muted-foreground">Código para {pairingPhone ? formatPhone(pairingDigits(pairingPhone) ?? pairingPhone) : 'o número'}</p>
                {pairingCode ? (
                  <>
                    <p
                      className={`select-all font-mono text-4xl font-bold tracking-[0.18em] ${codeExpired ? 'text-muted-foreground line-through opacity-50' : ''}`}
                      aria-label="Código de pareamento"
                    >
                      {formatPairingCode(pairingCode)}
                    </p>
                    <Button size="sm" variant="outline" onClick={() => void copyCode()} disabled={codeExpired}>
                      <Copy className="h-4 w-4" /> Copiar código
                    </Button>
                    {codeExpired ? (
                      <p className="text-xs text-amber-700">O código expirou. Gere um novo.</p>
                    ) : (
                      <p className="text-xs text-muted-foreground" aria-live="polite">
                        Expira em <strong className="tabular-nums">{secondsLeft}s</strong>
                      </p>
                    )}
                  </>
                ) : loading ? (
                  <Spinner className="my-4 h-8 w-8 text-muted-foreground" />
                ) : (
                  <div className="flex flex-col items-center gap-2 py-2 text-sm text-muted-foreground">
                    <Spinner className="h-6 w-6" />
                    Aguardando o código do WhatsApp...
                  </div>
                )}
                <button
                  type="button"
                  className="text-xs font-medium text-primary hover:underline"
                  onClick={() => {
                    setPairingPhone(null);
                    setPairingCode(null);
                    setPairingError(null);
                    setError(null);
                  }}
                >
                  Alterar número
                </button>
              </div>
              <div className="flex flex-col gap-4 text-sm">
                {error && <Alert tone="danger" title="Não foi possível gerar o código">{error}</Alert>}
                {pairingError && !pairingCode && (
                  <Alert tone="warning" title="O código não foi gerado">
                    {pairingError} Confira se o número é exatamente o do celular (tente com e sem o 9 depois do DDD) ou conecte pelo QR Code.
                  </Alert>
                )}
                <div>
                  <p className="mb-2 font-semibold">Como conectar com o código</p>
                  <ol className="list-decimal space-y-1.5 pl-5 text-muted-foreground">
                    <li>
                      No celular do número informado, abra o <strong>WhatsApp</strong> → <strong>Configurações</strong> (ou os três pontos).
                    </li>
                    <li>
                      Toque em <strong>Aparelhos conectados</strong> → <strong>Conectar aparelho</strong>.
                    </li>
                    <li>
                      Toque em <strong>Conectar com número de telefone</strong> e digite o código ao lado.
                    </li>
                    <li>Aguarde a confirmação — esta janela será atualizada automaticamente.</li>
                  </ol>
                </div>
                <p className="flex items-start gap-2 text-xs text-muted-foreground">
                  <Smartphone className="mt-0.5 h-4 w-4 shrink-0" /> O código vale por cerca de 1 minuto. Se expirar, toque em “Gerar novo código”.
                </p>
                <p className="text-xs text-muted-foreground">
                  O WhatsApp recusou o código? Algumas contas antigas estão registradas sem o 9 depois do DDD: toque em “Alterar número” e tente de novo sem o 9 (ou
                  com ele, se digitou sem).
                </p>
                <UnofficialWarning />
              </div>
            </div>
          ) : (
            <div className="grid gap-6 md:grid-cols-[auto_1fr]">
              <div className="flex flex-col items-center gap-2">
                <div className="flex h-[264px] w-[264px] items-center justify-center rounded-lg border border-border bg-white p-2">
                  {src ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={src} alt="QR Code para conectar o WhatsApp" className={`h-full w-full object-contain ${qrExpired ? 'opacity-40' : ''}`} />
                  ) : loading ? (
                    <Spinner className="h-8 w-8 text-muted-foreground" />
                  ) : (
                    <div className="flex flex-col items-center gap-2 px-4 text-center text-sm text-muted-foreground">
                      <QrCode className="h-10 w-10" />
                      Aguardando QR Code...
                    </div>
                  )}
                </div>
                {qrExpired && <p className="text-xs text-amber-700">O QR Code pode ter expirado. Gere um novo.</p>}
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
                <p className="text-xs text-muted-foreground">
                  O QR Code expira em cerca de 40 segundos e é renovado automaticamente enquanto esta janela estiver aberta. Sem câmera? Use a opção{' '}
                  <button type="button" className="font-medium text-primary hover:underline" onClick={() => changeMode('pairing')}>
                    Código de pareamento
                  </button>
                  .
                </p>
                <UnofficialWarning />
              </div>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
