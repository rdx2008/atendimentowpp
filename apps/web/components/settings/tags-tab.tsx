'use client';

import * as React from 'react';
import Link from 'next/link';
import { Pencil, Plus, Tags, Trash2 } from 'lucide-react';
import { leadTagSchema, TAG_COLOR_PRESETS } from '@lead/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatNumber } from '@/lib/format';
import type { LeadTag } from '@/lib/types';
import { ColorPicker } from '@/components/color-picker';
import { TagBadge } from '@/components/tags/tag-badge';
import { useLeadTags } from '@/components/tags/tag-picker';
import {
  Alert,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Field,
  Input,
  PageLoader,
  Textarea,
} from '@/components/ui';
import { useToast } from '@/components/ui/toast';

function TagDialog({ open, onClose, tag, count, onSaved }: { open: boolean; onClose: () => void; tag: LeadTag | null; count: number; onSaved: () => void }) {
  const [name, setName] = React.useState('');
  const [color, setColor] = React.useState<string>(TAG_COLOR_PRESETS[0]);
  const [description, setDescription] = React.useState('');
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setName(tag?.name ?? '');
      setColor(tag?.color ?? TAG_COLOR_PRESETS[count % TAG_COLOR_PRESETS.length]);
      setDescription(tag?.description ?? '');
      setErrors({});
      setError(null);
    }
  }, [open, tag, count]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = { name: name.trim(), color, description: description.trim() || null };
    const parsed = leadTagSchema.safeParse(body);
    if (!parsed.success) {
      const fe: Record<string, string> = {};
      for (const i of parsed.error.issues) {
        const k = String(i.path[0] ?? '');
        if (!fe[k]) fe[k] = k === 'name' ? 'Informe um nome de 1 a 40 caracteres' : k === 'description' ? 'Máximo de 200 caracteres' : i.message;
      }
      setErrors(fe);
      return;
    }
    setBusy(true);
    setError(null);
    setErrors({});
    try {
      if (tag) await api.patch(`/lead-tags/${tag.id}`, parsed.data);
      else await api.post('/lead-tags', parsed.data);
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setErrors({ name: err.message || 'Já existe uma etiqueta com este nome.' });
      else {
        setError(errorMessage(err));
        if (err instanceof ApiError) setErrors(err.fieldErrors());
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tag ? 'Editar etiqueta' : 'Nova etiqueta'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" form="tag-form" loading={busy}>
            Salvar
          </Button>
        </>
      }
    >
      <form id="tag-form" onSubmit={submit} className="flex flex-col gap-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Nome *" htmlFor="tag-name" error={errors.name}>
          <Input id="tag-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Ex.: Cliente VIP, Retornar ligação" invalid={!!errors.name} autoFocus />
        </Field>
        <Field label="Cor" error={errors.color}>
          <ColorPicker value={color} onChange={setColor} invalid={!!errors.color} />
        </Field>
        <Field label="Descrição" hint="Opcional. Ajuda a equipe a saber quando usar a etiqueta." error={errors.description}>
          <Textarea rows={2} maxLength={200} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <div className="flex items-center gap-2 rounded-md bg-muted/50 px-3 py-2 text-sm">
          <span className="text-muted-foreground">Pré-visualização:</span>
          <TagBadge tag={{ name: name.trim() || 'Etiqueta', color }} />
        </div>
      </form>
    </Dialog>
  );
}

export function TagsTab() {
  const { can } = useAuth();
  const toast = useToast();
  const { data, error, mutate } = useLeadTags();
  const [editing, setEditing] = React.useState<LeadTag | null>(null);
  const [open, setOpen] = React.useState(false);
  const [removing, setRemoving] = React.useState<LeadTag | null>(null);
  const [busy, setBusy] = React.useState(false);
  const manage = can('tags.manage');

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Etiquetas</CardTitle>
          <CardDescription>Organize os leads com etiquetas coloridas (ex.: “Cliente VIP”, “Retornar amanhã”) e filtre a lista de leads por elas.</CardDescription>
        </div>
        {manage && (
          <Button
            onClick={() => {
              setEditing(null);
              setOpen(true);
            }}
          >
            <Plus className="h-4 w-4" /> Nova etiqueta
          </Button>
        )}
      </CardHeader>
      {!manage && (
        <Alert tone="info" className="m-4">
          Somente proprietários, administradores e gestores podem criar ou editar etiquetas. Você pode aplicá-las aos leads.
        </Alert>
      )}
      {error && <Alert tone="danger" className="m-4">{errorMessage(error)}</Alert>}
      {!data && !error && <PageLoader />}
      {data?.length === 0 && (
        <EmptyState icon={Tags} title="Nenhuma etiqueta" description={manage ? 'Crie a primeira etiqueta para começar a organizar seus leads.' : 'Ainda não há etiquetas nesta empresa.'} />
      )}
      <ul className="divide-y divide-border">
        {data?.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div>
                <TagBadge tag={t} />
              </div>
              {t.description && <p className="text-sm text-muted-foreground">{t.description}</p>}
            </div>
            <Link href={`/leads?tagId=${t.id}`} className="text-xs text-muted-foreground hover:text-primary hover:underline">
              {formatNumber(t.leadCount)} lead(s)
            </Link>
            {manage && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setEditing(t);
                    setOpen(true);
                  }}
                >
                  <Pencil className="h-3.5 w-3.5" /> Editar
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setRemoving(t)} aria-label={`Excluir etiqueta ${t.name}`}>
                  <Trash2 className="h-4 w-4 text-danger" />
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>
      <TagDialog
        open={open}
        onClose={() => setOpen(false)}
        tag={editing}
        count={data?.length ?? 0}
        onSaved={() => {
          toast.success(editing ? 'Etiqueta atualizada' : 'Etiqueta criada');
          void mutate();
        }}
      />
      <ConfirmDialog
        open={!!removing}
        onClose={() => setRemoving(null)}
        loading={busy}
        danger
        title="Excluir etiqueta"
        confirmLabel="Excluir"
        description={
          removing && (
            <>
              A etiqueta <strong>“{removing.name}”</strong> será excluída
              {removing.leadCount > 0 ? (
                <>
                  {' '}
                  e removida de <strong>{formatNumber(removing.leadCount)} lead(s)</strong>
                </>
              ) : null}
              . Esta ação não pode ser desfeita.
            </>
          )
        }
        onConfirm={async () => {
          if (!removing) return;
          setBusy(true);
          try {
            await api.delete(`/lead-tags/${removing.id}`);
            toast.success('Etiqueta excluída');
            setRemoving(null);
            await mutate();
          } catch (err) {
            toast.error('Falha ao excluir', errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      />
    </Card>
  );
}
