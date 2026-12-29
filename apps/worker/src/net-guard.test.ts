import { describe, expect, it } from 'vitest';
import { assertPublicHost, isPrivateAddress } from './net-guard';

describe('proteção SSRF do health check', () => {
  it('bloqueia faixas privadas e metadata de nuvem', () => {
    for (const ip of ['10.0.0.5', '127.0.0.1', '172.20.1.1', '192.168.0.10', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', '::ffff:10.0.0.1']) {
      expect(isPrivateAddress(ip)).toBe(true);
    }
  });
  it('permite endereços públicos', () => {
    expect(isPrivateAddress('8.8.8.8')).toBe(false);
    expect(isPrivateAddress('2606:4700::1111')).toBe(false);
  });
  it('rejeita nomes de serviços internos do Docker', async () => {
    await expect(assertPublicHost('postgres')).rejects.toThrow();
    await expect(assertPublicHost('evolution.internal')).rejects.toThrow();
  });
});
