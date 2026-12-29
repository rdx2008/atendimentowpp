'use client';

import * as React from 'react';
import { applyBrandColor } from './color';

/** Aplica a cor da marca enquanto o componente estiver montado; volta ao padrão ao desmontar ou sem cor. */
export function useBrandColor(color: string | null | undefined) {
  React.useEffect(() => {
    applyBrandColor(color);
    return () => applyBrandColor(null);
  }, [color]);
}
