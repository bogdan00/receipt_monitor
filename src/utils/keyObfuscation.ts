/**
 * Lightweight XOR-mask obfuscation for non-cleartext storage/bundling of the
 * shared household proxy access key.
 *
 * Security note: client-side obfuscation prevents cleartext secret strings from
 * appearing in compiled JS bundles or localStorage and blocks automated bot scans,
 * but cannot defend against a human inspecting live browser Network headers.
 */

export interface ObfuscatedKeyPayload {
  /** Random byte mask */
  readonly s: readonly number[];
  /** XOR-masked UTF-8 bytes */
  readonly m: readonly number[];
}

function getRandomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(out);
    return out;
  }
  for (let i = 0; i < length; i += 1) {
    out[i] = Math.floor(Math.random() * 256);
  }
  return out;
}

export function encodeObfuscatedKey(
  plain: string,
  saltOverride?: Uint8Array,
): ObfuscatedKeyPayload {
  if (!plain) return { s: [], m: [] };
  const bytes = new TextEncoder().encode(plain);
  const salt =
    saltOverride && saltOverride.length >= bytes.length
      ? saltOverride
      : getRandomBytes(Math.max(16, bytes.length));
  const masked: number[] = [];
  for (let i = 0; i < bytes.length; i += 1) {
    // Non-trivial index-mixed XOR so repeating bytes produce distinct cipher bytes
    masked.push(bytes[i] ^ salt[i % salt.length] ^ ((i * 31 + 17) & 0xff));
  }
  return {
    s: Array.from(salt),
    m: masked,
  };
}

export function decodeObfuscatedKey(payload: ObfuscatedKeyPayload | null | undefined): string {
  if (!payload || !Array.isArray(payload.s) || !Array.isArray(payload.m) || payload.m.length === 0 || payload.s.length === 0) {
    return '';
  }
  const bytes = new Uint8Array(payload.m.length);
  for (let i = 0; i < payload.m.length; i += 1) {
    bytes[i] = payload.m[i] ^ payload.s[i % payload.s.length] ^ ((i * 31 + 17) & 0xff);
  }
  return new TextDecoder().decode(bytes);
}
