'use client';

import * as React from 'react';
import { LEAD_STATUS_LABELS, updateLeadSchema, type LeadStatus } from '@lead/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import type { Lead } from '@/lib/types';
import { Alert, Button, Dialog, Field, Input, Textarea } from '@/components/ui';

/**
 * Mudança de status do lead. Venda exige valor; Perdido exige motivo
 * (mesmas regras do `updateLeadSchema` validado pela API).
 */
export function StatusChangeDialog({
  lead,
  target,
  onClose,
  onDone,
}: {
  lead: Pick<Lead, 'id' | 'estimatedValue' | 'saleValue'> | null;
  target: LeadStatus | null;
  onClose: () => void;
  onDone: (lead: Lead) => void;
}) {
  const [saleValue, setSaleValue] = React.useState('');
  const [lostReason, setLostReason] = React.useState('');
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (lead && target) {
      setSaleValue(String(lead.saleValue ?? lead.estimatedValue ?? ''));
      setLostReason('');
      setErrors({});
      setError(null);
    }
  }, [lead, target]);

  async function submit() {
    if (!lead || !target) return;
    const body: Record<string, unknown> = { status: target };
    if (target === 'WON') body.saleValue = saleValue.trim() || null;
    if (target === 'LOST') body.lostReason = lostReason.trim() || null;
    const parsed = updateLeadSchema.safeParse(body);
    if (!parsed.success) {
      const fe: Record<string, string> = {};
      for (const i of parsed.error.issues) fe[String(i.path[0] ?? '')] = i.message;
      setErrors(fe);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await api.patch<Lead>(`/leads/${lead.id}`, body);
      onDone(updated);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof ApiError) setErrors(err.fieldErrors());
    } finally {
      setBusy(false);
    }
  }

  const needsInput = target === 'WON' || target === 'LOST';

  // Status simples: aplica sem perguntar (uma vez por lead/status).
  const autoKey = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!lead || !target) {
      autoKey.current = null;
      return;
    }
    const k = `${lead.id}:${target}`;
    if (!needsInput && autoKey.current !== k) {
      autoKey.current = k;
      void submit();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lead, target]);

  return (
    <Dialog
      open={!!lead && !!target && (needsInput || !!error)}
      onClose={onClose}
      title={target ? `Mover para "${LEAD_STATUS_LABELS[target]}"` : ''}
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button onClick={() => void submit()} loading={busy} variant={target === 'LOST' ? 'danger' : 'primary'}>
            Confirmar
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {error && <Alert tone="danger">{error}</Alert>}
        {target === 'WON' && (
          <Field label="Valor da venda (R$)" error={errors.saleValue} hint="Use ponto ou vírgula para centavos.">
            <Input inputMode="decimal" value={saleValue} onChange={(e) => setSaleValue(e.target.value)} placeholder="0,00" autoFocus invalid={!!errors.saleValue} />
          </Field>
        )}
        {target === 'LOST' && (
          <Field label="Motivo da perda" error={errors.lostReason}>
            <Textarea value={lostReason} onChange={(e) => setLostReason(e.target.value)} placeholder="Ex.: preço, concorrência, sem retorno..." autoFocus invalid={!!errors.lostReason} />
          </Field>
        )}
      </div>
    </Dialog>
  );
}
