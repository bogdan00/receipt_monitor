import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { encodeObfuscatedKey } from './src/utils/keyObfuscation.ts';

const VIRTUAL_PROXY_KEY_ID = 'virtual:proxy-key';
const RESOLVED_VIRTUAL_PROXY_KEY_ID = `\0${VIRTUAL_PROXY_KEY_ID}`;
const VIRTUAL_APP_VERSION_ID = 'virtual:app-version';
const RESOLVED_VIRTUAL_APP_VERSION_ID = `\0${VIRTUAL_APP_VERSION_ID}`;

function formatDefaultBuildVersion(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getUTCFullYear()}.${pad(now.getUTCMonth() + 1)}.${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}`;
}

function resolveGitShortSha(): string {
  const fromEnv = (process.env.VITE_GIT_SHA ?? process.env.GITHUB_SHA ?? '').trim();
  if (fromEnv) return fromEnv.slice(0, 7);
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .trim()
      .slice(0, 7);
  } catch {
    return 'local';
  }
}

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

/**
 * Provides build version metadata via `virtual:app-version`, emits `dist/version.json`
 * for live "Update Now" checks, and stamps `dist/sw.js` with the build version so
 * browsers detect Service Worker updates reliably on every deploy.
 */
function appVersionPlugin(): Plugin {
  const now = new Date();
  const appVersion = (process.env.VITE_APP_VERSION ?? '').trim() || formatDefaultBuildVersion(now);
  const commitSha = resolveGitShortSha();
  const builtAt = now.toISOString();
  let outDir = 'dist';

  return {
    name: 'receipt-monitor-app-version',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    resolveId(id) {
      if (id === VIRTUAL_APP_VERSION_ID) return RESOLVED_VIRTUAL_APP_VERSION_ID;
      return null;
    },
    load(id) {
      if (id !== RESOLVED_VIRTUAL_APP_VERSION_ID) return null;
      return [
        `export const APP_VERSION = ${JSON.stringify(appVersion)};`,
        `export const APP_COMMIT_SHA = ${JSON.stringify(commitSha)};`,
        `export const APP_BUILT_AT = ${JSON.stringify(builtAt)};`,
      ].join('\n');
    },
    closeBundle() {
      const targetDir = path.resolve(process.cwd(), outDir);
      if (!fs.existsSync(targetDir)) return;
      const versionJson = JSON.stringify(
        { version: appVersion, commitSha, builtAt },
        null,
        2,
      );
      fs.writeFileSync(path.join(targetDir, 'version.json'), versionJson, 'utf8');

      const swPath = path.join(targetDir, 'sw.js');
      if (fs.existsSync(swPath)) {
        const swContent = fs.readFileSync(swPath, 'utf8');
        const stamped = swContent.replace(/__BUILD_VERSION__/g, `${appVersion}-${commitSha}`);
        fs.writeFileSync(swPath, stamped, 'utf8');
      }
    },
  };
}

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/receipt_monitor/',
  plugins: [react(), obfuscateProxyKeyPlugin(), appVersionPlugin()],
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
