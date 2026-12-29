/** Utilitários de cor para etiquetas e marca da empresa (#rrggbb). */

export const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function isHexColor(v: string | null | undefined): v is string {
  return !!v && HEX_RE.test(v);
}

/** Aceita "abc123", "#abc", "#ABC123" e devolve "#abc123" (ou null se inválido). */
export function normalizeHex(v: string): string | null {
  let s = v.trim().toLowerCase();
  if (!s.startsWith('#')) s = `#${s}`;
  if (/^#[0-9a-f]{3}$/.test(s)) s = `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return HEX_RE.test(s) ? s : null;
}

function toRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0')).join('')}`;
}

/** Luminância relativa (WCAG). */
export function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Texto legível (preto ou branco) sobre a cor informada. */
export function readableTextColor(hex: string): '#000000' | '#ffffff' {
  if (!isHexColor(hex)) return '#ffffff';
  const l = luminance(hex);
  // Contraste com branco: 1.05 / (l + 0.05); com preto: (l + 0.05) / 0.05.
  return 1.05 / (l + 0.05) >= (l + 0.05) / 0.05 ? '#ffffff' : '#000000';
}

/** Mistura a cor com outra (0 = original, 1 = alvo). */
export function mix(hex: string, target: string, amount: number): string {
  const a = toRgb(hex);
  const b = toRgb(target);
  return toHex([a[0] + (b[0] - a[0]) * amount, a[1] + (b[1] - a[1]) * amount, a[2] + (b[2] - a[2]) * amount]);
}

/** Variáveis do tema (app/globals.css) derivadas da cor principal da marca. */
const BRAND_VARS = ['--color-primary', '--color-primary-hover', '--color-primary-foreground', '--color-primary-soft', '--color-ring'] as const;

export function brandCssVars(hex: string): Record<(typeof BRAND_VARS)[number], string> {
  const fg = readableTextColor(hex);
  return {
    '--color-primary': hex,
    // Escurece no hover; em cores muito escuras clareia para o hover ser perceptível.
    '--color-primary-hover': luminance(hex) < 0.03 ? mix(hex, '#ffffff', 0.18) : mix(hex, '#000000', 0.15),
    '--color-primary-foreground': fg,
    '--color-primary-soft': mix(hex, '#ffffff', 0.85),
    '--color-ring': mix(hex, '#ffffff', 0.25),
  };
}

/**
 * Aplica (ou remove, com null) a cor da marca sobrescrevendo as variáveis do tema
 * no elemento raiz. Sem cor válida, volta ao visual padrão.
 */
export function applyBrandColor(hex: string | null | undefined) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (!isHexColor(hex)) {
    for (const v of BRAND_VARS) root.style.removeProperty(v);
    return;
  }
  for (const [k, v] of Object.entries(brandCssVars(hex.toLowerCase()))) root.style.setProperty(k, v);
}
