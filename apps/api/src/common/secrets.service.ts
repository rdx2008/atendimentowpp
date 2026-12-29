import { Inject, Injectable } from '@nestjs/common';
import { SecretBox } from '@lead/integrations';
import { ENV, Env } from '../config/env';

@Injectable()
export class SecretsService {
  private readonly box: SecretBox;

  constructor(@Inject(ENV) env: Env) {
    const keys: Record<string, string> = { '1': env.ENCRYPTION_KEY };
    if (env.ENCRYPTION_KEY_PREVIOUS) keys['0'] = env.ENCRYPTION_KEY_PREVIOUS;
    this.box = new SecretBox('1', keys);
  }

  encrypt(value: string) {
    return this.box.encrypt(value);
  }
  decrypt(value: string) {
    return this.box.decrypt(value);
  }
  encryptJson(value: unknown) {
    return this.box.encryptJson(value);
  }
  decryptJson<T = Record<string, string>>(value: string | null | undefined): T {
    return this.box.decryptJson<T>(value);
  }
}
