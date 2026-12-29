import * as React from 'react';
import { isHexColor, readableTextColor } from '@/lib/color';
import type { LeadTagRef } from '@/lib/types';
import { cn } from '@/lib/utils';

/** Etiqueta colorida com texto legível (preto/branco conforme a luminância). */
export function TagBadge({ tag, className, size = 'sm', ...props }: { tag: Pick<LeadTagRef, 'name' | 'color'>; size?: 'xs' | 'sm' } & React.HTMLAttributes<HTMLSpanElement>) {
  const bg = isHexColor(tag.color) ? tag.color : '#4b5563';
  return (
    <span
      className={cn(
        'inline-flex max-w-[160px] items-center rounded-full font-medium whitespace-nowrap',
        size === 'xs' ? 'px-1.5 py-px text-[10px] leading-4' : 'px-2 py-0.5 text-xs',
        className,
      )}
      style={{ backgroundColor: bg, color: readableTextColor(bg) }}
      title={tag.name}
      {...props}
    >
      <span className="truncate">{tag.name}</span>
    </span>
  );
}

/** Lista de etiquetas; com `max`, mostra "+N" para o restante. */
export function TagList({ tags, max, size = 'sm', className, empty }: { tags?: LeadTagRef[] | null; max?: number; size?: 'xs' | 'sm'; className?: string; empty?: React.ReactNode }) {
  if (!tags?.length) return empty ? <>{empty}</> : null;
  const shown = max ? tags.slice(0, max) : tags;
  const rest = tags.length - shown.length;
  return (
    <div className={cn('flex flex-wrap items-center gap-1', className)}>
      {shown.map((t) => (
        <TagBadge key={t.id} tag={t} size={size} />
      ))}
      {rest > 0 && (
        <span
          className={cn('rounded-full bg-muted font-medium text-muted-foreground', size === 'xs' ? 'px-1.5 text-[10px] leading-4' : 'px-2 py-0.5 text-xs')}
          title={tags.slice(shown.length).map((t) => t.name).join(', ')}
        >
          +{rest}
        </span>
      )}
    </div>
  );
}
