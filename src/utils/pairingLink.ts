/**
 * Household Device Pairing Fragment Helper (ADR-01).
 *
 * Encodes a Lidl Plus refresh token (+ country) strictly inside a URL `#pair=`
 * fragment (never `?` query params) so the payload never reaches GitHub Pages
 * or server logs, and obfuscates it using XOR masking so the raw token is not
 * exposed in cleartext.
 */

import {
  decodeObfuscatedKey,
  encodeObfuscatedKey,
  type ObfuscatedKeyPayload,
} from './keyObfuscation';

export interface PairingPayload {
  refreshToken: string;
  country: string;
  /** When true (PWA install carry-over), automatically starts syncing on first launch */
  autoSync?: boolean;
  /** Raw encoded payload after `#pair=`, used to avoid re-applying a stale bookmark fragment after token rotation */
  rawEncoded: string;
}

const PAIR_PREFIX = '#pair=';

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function buildPairingFragment(
  refreshToken: string,
  country: string = 'RO',
  options?: { autoSync?: boolean },
): string {
  const cleanToken = refreshToken.trim();
  if (!cleanToken) return '';
  const obf = encodeObfuscatedKey(cleanToken);
  const envelopeObj: {
    v: number;
    c: string;
    t: ObfuscatedKeyPayload;
    a?: 1;
  } = {
    v: 1,
    c: /^[A-Za-z]{2}$/.test(country.trim()) ? country.trim().toUpperCase() : 'RO',
    t: obf,
  };
  if (options?.autoSync) {
    envelopeObj.a = 1;
  }
  return `${PAIR_PREFIX}${toBase64Url(JSON.stringify(envelopeObj))}`;
}

export function buildPairingUrl(
  baseUrl: string,
  refreshToken: string,
  country: string = 'RO',
  options?: { autoSync?: boolean },
): string {
  const fragment = buildPairingFragment(refreshToken, country, options);
  if (!fragment) return '';
  const cleanBase = baseUrl.split('#')[0];
  return `${cleanBase}${fragment}`;
}

export function parsePairingFragment(hash: string): PairingPayload | null {
  if (!hash) return null;
  const match = hash.match(/#pair=([A-Za-z0-9_-]+)/);
  if (!match) return null;
  const encoded = match[1];
  if (!encoded) return null;
  try {
    const raw = fromBase64Url(encoded);
    const parsed = JSON.parse(raw) as {
      v?: number;
      c?: string;
      t?: ObfuscatedKeyPayload;
      a?: number;
    };
    if (parsed.v !== 1 || !parsed.t) return null;
    const refreshToken = decodeObfuscatedKey(parsed.t).trim();
    if (!refreshToken) return null;
    const country =
      typeof parsed.c === 'string' && /^[A-Za-z]{2}$/.test(parsed.c)
        ? parsed.c.toUpperCase()
        : 'RO';
    return {
      refreshToken,
      country,
      autoSync: parsed.a === 1 ? true : undefined,
      rawEncoded: encoded,
    };
  } catch {
    return null;
  }
}
