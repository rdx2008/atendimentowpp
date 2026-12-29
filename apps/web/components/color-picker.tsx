'use client';

import * as React from 'react';
import { Check } from 'lucide-react';
import { TAG_COLOR_PRESETS } from '@lead/shared';
import { normalizeHex, readableTextColor } from '@/lib/color';
import { cn } from '@/lib/utils';
import { Input } from '@/components/ui';

/** Seletor de cor: cores sugeridas + campo hexadecimal (#rrggbb) + seletor nativo. */
export function ColorPicker({
  value,
  onChange,
  presets = TAG_COLOR_PRESETS,
  disabled,
  id,
  invalid,
}: {
  value: string | null;
  onChange: (hex: string) => void;
  presets?: readonly string[];
  disabled?: boolean;
  id?: string;
  invalid?: boolean;
}) {
  const [text, setText] = React.useState(value ?? '');
  React.useEffect(() => setText(value ?? ''), [value]);
  const current = value?.toLowerCase() ?? null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Cores sugeridas">
        {presets.map((c) => {
          const active = current === c.toLowerCase();
          return (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={`Cor ${c}`}
              title={c}
              disabled={disabled}
              onClick={() => onChange(c.toLowerCase())}
              className={cn(
                'flex h-7 w-7 items-center justify-center rounded-full ring-offset-2 transition-shadow disabled:opacity-50',
                active ? 'ring-2 ring-foreground' : 'hover:ring-2 hover:ring-border',
              )}
              style={{ backgroundColor: c }}
            >
              {active && <Check className="h-4 w-4" style={{ color: readableTextColor(c) }} />}
            </button>
          );
        })}
      </div>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label="Escolher outra cor"
          className="h-9 w-11 shrink-0 cursor-pointer rounded-md border border-border bg-surface p-1 disabled:cursor-not-allowed"
          value={current ?? '#000000'}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value.toLowerCase())}
        />
        <Input
          id={id}
          className="w-32 font-mono"
          value={text}
          placeholder="#rrggbb"
          maxLength={7}
          disabled={disabled}
          invalid={invalid || (!!text && !normalizeHex(text))}
          onChange={(e) => {
            setText(e.target.value);
            const hex = normalizeHex(e.target.value);
            if (hex && e.target.value.replace('#', '').length === 6) onChange(hex);
          }}
          onBlur={() => {
            const hex = normalizeHex(text);
            if (hex) {
              setText(hex);
              if (hex !== current) onChange(hex);
            } else setText(value ?? '');
          }}
        />
      </div>
    </div>
  );
}
