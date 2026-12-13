import { randomBytes } from 'node:crypto';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { encodeObfuscatedKey } from './src/utils/keyObfuscation.ts';

const VIRTUAL_PROXY_KEY_ID = 'virtual:proxy-key';
const RESOLVED_VIRTUAL_PROXY_KEY_ID = `\0${VIRTUAL_PROXY_KEY_ID}`;

/**
 * Encodes `process.env.PROXY_ACCESS_KEY` at build time into an XOR-masked byte
 * array so the cleartext key never appears in `dist/assets/*.js`.
 */
function obfuscateProxyKeyPlugin(): Plugin {
  return {
    name: 'receipt-monitor-obfuscate-proxy-key',
    resolveId(id) {
      if (id === VIRTUAL_PROXY_KEY_ID) return RESOLVED_VIRTUAL_PROXY_KEY_ID;
      return null;
    },
    load(id) {
      if (id !== RESOLVED_VIRTUAL_PROXY_KEY_ID) return null;
      const rawKey = (process.env.PROXY_ACCESS_KEY ?? '').trim();
      const salt = rawKey ? new Uint8Array(randomBytes(Math.max(24, rawKey.length))) : undefined;
      const payload = encodeObfuscatedKey(rawKey, salt);
      return `export const OBFUSCATED_PROXY_KEY = ${JSON.stringify(payload)};`;
    },
  };
}

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/receipt_monitor/',
  plugins: [react(), obfuscateProxyKeyPlugin()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'gcp-function/**/*.test.ts'],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/*.formal.test.ts',
      '**/*.eval.test.ts',
    ],
  },
});
