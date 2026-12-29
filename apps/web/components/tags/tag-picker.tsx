'use client';

import * as React from 'react';
import Link from 'next/link';
import useSWR, { useSWRConfig } from 'swr';
import { Plus, Search, Tag, Tags } from 'lucide-react';
import { TAG_COLOR_PRESETS } from '@lead/shared';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { LeadTag, LeadTagRef } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Alert, Button, Dialog, EmptyState, Input, Spinner } from '@/components/ui';
import { useToast } from '@/components/ui/toast';
import { TagBadge } from './tag-badge';

export const MAX_TAGS_PER_LEAD = 20;

/** Lista de etiquetas da empresa (compartilhada via cache do SWR). */
export function useLeadTags(enabled = true) {
  return useSWR<LeadTag[]>(enabled ? '/lead-tags' : null);
}

/**
 * Botão + diálogo para escolher as etiquetas de um lead (PUT /leads/:id/tags).
 * Quem tem `tags.manage` pode criar uma etiqueta nova direto pela busca.
 */
export function TagPicker({
  leadId,
  value,
  onSaved,
  className,
  size = 'sm',
}: {
  leadId: string;
  value: LeadTagRef[];
  onSaved?: (tags: LeadTagRef[]) => void;
  className?: string;
  size?: 'sm' | 'md';
}) {
  const { can } = useAuth();
  const toast = useToast();
  const { mutate: globalMutate } = useSWRConfig();
  const [open, setOpen] = React.useState(false);
  const { data: tags, error, mutate: mutateTags } = useLeadTags(open);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [search, setSearch] = React.useState('');
  const [busy, setBusy] = React.useState<'save' | 'create' | null>(null);
  const canManage = can('tags.manage');

  React.useEffect(() => {
    if (open) {
      setSelected(new Set(value.map((t) => t.id)));
      setSearch('');
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Descarta etiquetas que foram excluídas depois de o lead ser carregado (a API recusaria o envio).
  React.useEffect(() => {
    if (!tags) return;
    const existing = new Set(tags.map((t) => t.id));
    setSelected((s) => ([...s].every((id) => existing.has(id)) ? s : new Set([...s].filter((id) => existing.has(id)))));
  }, [tags]);

  const term = search.trim().toLowerCase();
  const filtered = React.useMemo(() => (tags || []).filter((t) => !term || t.name.toLowerCase().includes(term)), [tags, term]);
  const exact = (tags || []).some((t) => t.name.toLowerCase() === term);
  const full = selected.size >= MAX_TAGS_PER_LEAD;

  function toggle(id: string) {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else if (next.size < MAX_TAGS_PER_LEAD) next.add(id);
      return next;
    });
  }

  async function create() {
    const name = search.trim().slice(0, 40);
    if (!name) return;
    setBusy('create');
    try {
      const color = TAG_COLOR_PRESETS[(tags?.length ?? 0) % TAG_COLOR_PRESETS.length];
      const tag = await api.post<LeadTag>('/lead-tags', { name, color });
      await mutateTags((all) => [...(all || []), { ...tag, leadCount: tag.leadCount ?? 0 }].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')), { revalidate: false });
      setSelected((s) => (s.size < MAX_TAGS_PER_LEAD ? new Set(s).add(tag.id) : s));
      setSearch('');
    } catch (err) {
      toast.error('Não foi possível criar a etiqueta', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    setBusy('save');
    try {
      const existing = new Set((tags || []).map((t) => t.id));
      const tagIds = [...selected].filter((id) => existing.has(id));
      const result = await api.put<LeadTagRef[]>(`/leads/${leadId}/tags`, { tagIds });
      onSaved?.(result);
      setOpen(false);
      toast.success('Etiquetas atualizadas');
      // Contagens da tela de etiquetas e listas filtradas.
      void globalMutate((k) => typeof k === 'string' && (k === '/lead-tags' || k.startsWith('/leads?')));
    } catch (err) {
      toast.error('Não foi possível salvar as etiquetas', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <Button variant="outline" size={size} className={className} onClick={() => setOpen(true)}>
        <Tag className={size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4'} /> {value.length ? 'Editar etiquetas' : 'Adicionar etiqueta'}
      </Button>
      <Dialog
        open={open}
        onClose={() => busy !== 'save' && setOpen(false)}
        size="sm"
        title="Etiquetas do lead"
        description={`Marque até ${MAX_TAGS_PER_LEAD} etiquetas.`}
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={busy === 'save'}>
              Cancelar
            </Button>
            <Button onClick={() => void save()} loading={busy === 'save'} disabled={!tags || busy === 'create'}>
              Salvar
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={canManage ? 'Buscar ou criar etiqueta' : 'Buscar etiqueta'}
              className="pl-8"
              maxLength={40}
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (filtered.length === 1) toggle(filtered[0].id);
                  else if (canManage && term && !exact) void create();
                }
              }}
            />
          </div>
          {error && <Alert tone="danger">{errorMessage(error)}</Alert>}
          {!tags && !error && (
            <div className="flex justify-center py-6">
              <Spinner className="h-4 w-4 text-muted-foreground" />
            </div>
          )}
          {tags && tags.length === 0 && !term && (
            <EmptyState
              className="py-6"
              icon={Tags}
              title="Nenhuma etiqueta criada"
              description={
                canManage ? (
                  'Digite um nome acima para criar a primeira.'
                ) : (
                  'Peça a um gestor para criar etiquetas em Configurações.'
                )
              }
            />
          )}
          {tags && filtered.length > 0 && (
            <ul className="-mx-1 flex max-h-72 flex-col overflow-y-auto">
              {filtered.map((t) => {
                const checked = selected.has(t.id);
                return (
                  <li key={t.id}>
                    <label
                      className={cn(
                        'flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 hover:bg-muted',
                        !checked && full && 'cursor-not-allowed opacity-50',
                      )}
                    >
                      <input
                        type="checkbox"
                        className="h-4 w-4 rounded border-border accent-[var(--color-primary)]"
                        checked={checked}
                        disabled={!checked && full}
                        onChange={() => toggle(t.id)}
                      />
                      <TagBadge tag={t} />
                      {t.description && <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{t.description}</span>}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {tags && term && filtered.length === 0 && !canManage && <p className="py-2 text-center text-sm text-muted-foreground">Nenhuma etiqueta encontrada.</p>}
          {tags && canManage && term && !exact && (
            <Button variant="ghost" size="sm" className="justify-start" loading={busy === 'create'} onClick={() => void create()}>
              <Plus className="h-4 w-4" /> Criar etiqueta “{search.trim().slice(0, 40)}”
            </Button>
          )}
          {full && <p className="text-xs text-muted-foreground">Limite de {MAX_TAGS_PER_LEAD} etiquetas por lead atingido.</p>}
          {canManage && (
            <Link href="/configuracoes?tab=etiquetas" className="text-xs text-primary hover:underline">
              Gerenciar etiquetas
            </Link>
          )}
        </div>
      </Dialog>
    </>
  );
}
