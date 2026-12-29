import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export function Spinner({ className }: { className?: string }) {
  return <Loader2 aria-hidden className={cn('h-5 w-5 animate-spin text-current', className)} />;
}

export function PageLoader({ label = 'Carregando...' }: { label?: string }) {
  return (
    <div className="flex min-h-[200px] items-center justify-center gap-2 text-sm text-muted-foreground">
      <Spinner /> {label}
    </div>
  );
}
