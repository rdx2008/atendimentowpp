import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Criptografia de credenciais em repouso (AES-256-GCM).
 * Formato: v1.<keyId>.<iv>.<tag>.<ciphertext> (base64url).
 * A chave é derivada (SHA-256) do segredo ENCRYPTION_KEY; rotação via keyId.
 */
function deriveKey(secret: string): Buffer {
  if (!secret || secret.length < 32) throw new Error('ENCRYPTION_KEY deve ter ao menos 32 caracteres');
  return createHash('sha256').update(secret, 'utf8').digest();
}

export class SecretBox {
  private readonly keys = new Map<string, Buffer>();

  /** keys: { "1": "segredo-atual", "0": "segredo-antigo" } — o primeiro é usado para cifrar. */
  constructor(private readonly currentKeyId: string, keys: Record<string, string>) {
    for (const [id, secret] of Object.entries(keys)) this.keys.set(id, deriveKey(secret));
    if (!this.keys.has(currentKeyId)) throw new Error('Chave de criptografia atual não configurada');
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): SecretBox {
    const current = env.ENCRYPTION_KEY;
    if (!current) throw new Error('ENCRYPTION_KEY ausente');
    const keys: Record<string, string> = { '1': current };
    if (env.ENCRYPTION_KEY_PREVIOUS) keys['0'] = env.ENCRYPTION_KEY_PREVIOUS;
    return new SecretBox('1', keys);
  }

  encrypt(plain: string): string {
    const key = this.keys.get(this.currentKeyId)!;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return ['v1', this.currentKeyId, iv.toString('base64url'), tag.toString('base64url'), enc.toString('base64url')].join('.');
  }

  decrypt(payload: string): string {
    const [version, keyId, iv, tag, data] = payload.split('.');
    if (version !== 'v1') throw new Error('Formato de segredo desconhecido');
    const key = this.keys.get(keyId);
    if (!key) throw new Error(`Chave de criptografia ${keyId} indisponível`);
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  }

  encryptJson(value: unknown): string {
    return this.encrypt(JSON.stringify(value));
  }

  decryptJson<T = Record<string, string>>(payload: string | null | undefined): T {
    if (!payload) return {} as T;
    return JSON.parse(this.decrypt(payload)) as T;
  }
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function hmacSha256Hex(secret: string, payload: Buffer | string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Normalização + hash exigidos por Meta CAPI e Google Enhanced Conversions. */
export function hashEmail(email?: string | null): string | undefined {
  const v = (email || '').trim().toLowerCase();
  return v ? sha256Hex(v) : undefined;
}

export function hashPhone(phoneE164Digits?: string | null): string | undefined {
  const v = (phoneE164Digits || '').replace(/\D+/g, '');
  return v ? sha256Hex(v) : undefined;
}

/** Google exige telefone em E.164 com "+" antes do hash. */
export function hashPhoneGoogle(phoneE164Digits?: string | null): string | undefined {
  const v = (phoneE164Digits || '').replace(/\D+/g, '');
  return v ? sha256Hex(`+${v}`) : undefined;
}
