import { beforeEach, describe, expect, it } from 'vitest';
import { decodeObfuscatedKey, encodeObfuscatedKey } from '../keyObfuscation';
import { loadSavedProxyAccessKey, saveProxyAccessKey } from '../../storage/prefs';

describe('XOR key obfuscation & non-cleartext localStorage persistence', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('round-trips arbitrary UTF-8 secrets without containing cleartext or base64 in the payload', () => {
    const secret = 'household-lidl-gate-2026-!@#';
    const encoded = encodeObfuscatedKey(secret);
    const serialized = JSON.stringify(encoded);

    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain(btoa(secret));
    expect(decodeObfuscatedKey(encoded)).toBe(secret);
    expect(decodeObfuscatedKey(encodeObfuscatedKey(''))).toBe('');
  });

  it('persists optional proxy access key override in localStorage without cleartext', () => {
    const secret = 'my-secret-passphrase-99';
    saveProxyAccessKey(secret);

    const rawStored = window.localStorage.getItem('receipt_monitor.proxy_key_obf') ?? '';
    expect(rawStored.length).toBeGreaterThan(0);
    expect(rawStored).not.toContain(secret);
    expect(rawStored).not.toContain(btoa(secret));
    expect(loadSavedProxyAccessKey()).toBe(secret);

    saveProxyAccessKey('');
    expect(loadSavedProxyAccessKey()).toBe('');
  });
});
