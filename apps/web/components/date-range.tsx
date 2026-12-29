'use client';

import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/tabs';
import { lastNDays } from '@/lib/format';

export interface DateRange {
  from: string;
  to: string;
}

const PRESETS = [
  { value: '7', label: '7 dias' },
  { value: '30', label: '30 dias' },
  { value: '90', label: '90 dias' },
];

export function DateRangePicker({ value, onChange }: { value: DateRange; onChange: (r: DateRange) => void }) {
  const preset = PRESETS.find((p) => {
    const r = lastNDays(Number(p.value));
    return r.from === value.from && r.to === value.to;
  })?.value;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Segmented
        options={[...PRESETS, ...(preset ? [] : [{ value: 'custom', label: 'Personalizado' }])]}
        value={preset ?? 'custom'}
        onChange={(v) => v !== 'custom' && onChange(lastNDays(Number(v)))}
      />
      <div className="flex items-center gap-1">
        <Input
          type="date"
          aria-label="Data inicial"
          className="h-8 w-[140px]"
          value={value.from}
          max={value.to}
          onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })}
        />
        <span className="text-xs text-muted-foreground">até</span>
        <Input
          type="date"
          aria-label="Data final"
          className="h-8 w-[140px]"
          value={value.to}
          min={value.from}
          onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })}
        />
      </div>
    </div>
  );
}
