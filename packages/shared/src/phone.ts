/**
 * Normalização de telefones para E.164 sem o "+".
 *
 * Particularidade brasileira: o WhatsApp ainda devolve wa_id/JID de vários
 * celulares BR sem o nono dígito (ex.: 55 11 8765-4321 => "551187654321").
 * Para não duplicar contatos, o telefone canônico sempre inclui o 9.
 */
export function onlyDigits(value: string): string {
  return (value || '').replace(/\D+/g, '');
}

export function normalizePhone(raw: string, defaultCountry = '55'): string | null {
  let digits = onlyDigits(raw);
  if (!digits) return null;
  digits = digits.replace(/^00/, '');

  // Número nacional brasileiro sem DDI (10 ou 11 dígitos, com ou sem 0 de tronco)
  if (defaultCountry === '55') {
    if (digits.startsWith('0') && (digits.length === 11 || digits.length === 12)) digits = digits.slice(1);
    if (digits.length === 10 || digits.length === 11) digits = '55' + digits;
  }

  if (digits.startsWith('55')) {
    // 55 + DDD (2) + 8 dígitos começando por 6-9 => celular sem o nono dígito
    if (digits.length === 12 && /^[6-9]$/.test(digits[4])) {
      digits = digits.slice(0, 4) + '9' + digits.slice(4);
    }
    if (digits.length !== 12 && digits.length !== 13) return null;
    return digits;
  }

  if (digits.length < 8 || digits.length > 15) return null;
  return digits;
}

export interface ParsedJid {
  kind: 'user' | 'lid' | 'group' | 'broadcast' | 'newsletter' | 'unknown';
  id: string;
  phone: string | null;
}

/** Interpreta JIDs do WhatsApp Web (Baileys/Evolution). */
export function parseJid(jid: string | undefined | null): ParsedJid {
  const value = (jid || '').trim();
  const [user = '', server = ''] = value.split('@');
  const id = user.split(':')[0];
  if (server === 's.whatsapp.net' || server === 'c.us') return { kind: 'user', id, phone: normalizePhone(id) };
  if (server === 'lid') return { kind: 'lid', id, phone: null };
  if (server === 'g.us') return { kind: 'group', id, phone: null };
  if (server === 'broadcast') return { kind: 'broadcast', id, phone: null };
  if (server === 'newsletter') return { kind: 'newsletter', id, phone: null };
  return { kind: 'unknown', id, phone: null };
}

/** Formata para exibição: +55 (11) 98765-4321 */
export function formatPhone(e164: string | null | undefined): string {
  const d = onlyDigits(e164 || '');
  if (d.startsWith('55') && d.length === 13) return `+55 (${d.slice(2, 4)}) ${d.slice(4, 9)}-${d.slice(9)}`;
  if (d.startsWith('55') && d.length === 12) return `+55 (${d.slice(2, 4)}) ${d.slice(4, 8)}-${d.slice(8)}`;
  return d ? `+${d}` : '';
}
