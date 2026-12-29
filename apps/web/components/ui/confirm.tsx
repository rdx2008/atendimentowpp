'use client';

import * as React from 'react';
import { Button } from './button';
import { Dialog } from './dialog';
import { Input, Field } from './input';

/** Diálogo de confirmação. Com `confirmText`, exige que o usuário digite o texto. */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel = 'Confirmar',
  danger,
  confirmText,
  loading,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => unknown;
  title: string;
  description?: React.ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  confirmText?: string;
  loading?: boolean;
}) {
  const [typed, setTyped] = React.useState('');
  React.useEffect(() => {
    if (!open) setTyped('');
  }, [open]);
  const blocked = !!confirmText && typed.trim() !== confirmText;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={loading}>
            Cancelar
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={() => void onConfirm()} loading={loading} disabled={blocked}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {description && <div className="text-sm text-muted-foreground">{description}</div>}
      {confirmText && (
        <Field className="mt-4" label={<>Digite <strong>{confirmText}</strong> para confirmar</>}>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
        </Field>
      )}
    </Dialog>
  );
}
