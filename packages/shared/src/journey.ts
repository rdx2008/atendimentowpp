/**
 * Código de jornada: identificador curto, aleatório e sem dados pessoais,
 * inserido no texto pré-preenchido do link do WhatsApp. Permite correlacionar
 * clique -> mensagem sem expor visitor_id/session_id na URL.
 */
export const JOURNEY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const JOURNEY_CODE_LENGTH = 6;
export const JOURNEY_TTL_DAYS = 7;

const CODE_RE = new RegExp(`(?:ref|c[oó]d(?:igo)?)[^A-Z0-9]{0,6}([${JOURNEY_ALPHABET}]{${JOURNEY_CODE_LENGTH}})\\b`, 'i');

export function extractJourneyCode(text: string | null | undefined): string | null {
  if (!text) return null;
  const m = text.match(CODE_RE);
  return m ? m[1].toUpperCase() : null;
}

export function isValidJourneyCode(code: string | null | undefined): boolean {
  return !!code && new RegExp(`^[${JOURNEY_ALPHABET}]{${JOURNEY_CODE_LENGTH}}$`).test(code);
}

export const DEFAULT_WA_REF_TEMPLATE = '(ref: {code})';
