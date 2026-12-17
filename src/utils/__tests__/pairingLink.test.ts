import { describe, expect, it } from 'vitest';
import {
  buildPairingFragment,
  buildPairingUrl,
  parsePairingFragment,
} from '../pairingLink';

describe('pairingLink (#pair= fragment handoff)', () => {
  it('round-trips refresh token and country without cleartext token in fragment', () => {
    const token = 'lidl-refresh-token-secret-42';
    const url = buildPairingUrl('https://bogdan00.github.io/receipt_monitor/', token, 'ro');

    expect(url).toContain('#pair=');
    expect(url).not.toContain('?');
    expect(url).not.toContain(token);

    const hash = url.slice(url.indexOf('#'));
    const parsed = parsePairingFragment(hash);
    expect(parsed).toMatchObject({
      refreshToken: token,
      country: 'RO',
    });
    expect(parsed?.autoSync).toBeUndefined();
    expect(parsed?.rawEncoded.length).toBeGreaterThan(10);

    // Also tolerates full URL with trailing copied text/whitespace
    expect(parsePairingFragment(`${url} — Open on your phone\n`)).toMatchObject({
      refreshToken: token,
      country: 'RO',
      rawEncoded: parsed?.rawEncoded,
    });
  });

  it('round-trips autoSync=true for PWA install session carry-over', () => {
    const token = 'lidl-pwa-install-token-77';
    const url = buildPairingUrl('https://bogdan00.github.io/receipt_monitor/', token, 'RO', {
      autoSync: true,
    });

    expect(url).toContain('#pair=');
    expect(url).not.toContain(token);

    const parsed = parsePairingFragment(url);
    expect(parsed).toMatchObject({
      refreshToken: token,
      country: 'RO',
      autoSync: true,
    });
    expect(parsed?.rawEncoded.length).toBeGreaterThan(10);
  });

  it('returns null for non-pairing or malformed hashes', () => {
    expect(parsePairingFragment('')).toBeNull();
    expect(parsePairingFragment('#other=123')).toBeNull();
    expect(parsePairingFragment('#pair=not-valid-base64!!!')).toBeNull();
    expect(buildPairingFragment('   ', 'RO')).toBe('');
  });
});
