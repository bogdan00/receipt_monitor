/**
 * PWA Version Metadata & "Update Now" Helper (CUJ-02).
 *
 * Checks live `${BASE_URL}version.json` with `cache: 'no-store'` via our single
 * timeout-bounded `fetchWithTimeout` boundary, nudges any registered Service Worker
 * to check for updates, and flushes ONLY static asset caches (never IndexedDB or
 * `localStorage`) before reloading when a newer build is available or forced.
 */

import { APP_BUILT_AT, APP_COMMIT_SHA, APP_VERSION } from 'virtual:app-version';
import { fetchWithTimeout } from './fetchWithTimeout';

export interface AppVersionInfo {
  version: string;
  commitSha: string;
  builtAt: string;
  displayLabel: string;
}

export interface RemoteVersionPayload {
  version?: string;
  commitSha?: string;
  builtAt?: string;
}

export type AppUpdateStatus = 'up_to_date' | 'updating' | 'offline' | 'error';

export interface AppUpdateResult {
  status: AppUpdateStatus;
  message: string;
  remoteVersion?: string;
  reloaded: boolean;
}

export interface AppUpdateDeps {
  baseUrl?: string;
  currentVersion?: string;
  currentCommitSha?: string;
  forceReload?: boolean;
  nowMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  getRegistrations?: () => Promise<readonly ServiceWorkerRegistration[]>;
  clearAssetCaches?: () => Promise<void>;
  reloadPage?: () => void;
}

export function getCurrentAppVersion(): AppVersionInfo {
  const version = APP_VERSION || 'dev';
  const commitSha = APP_COMMIT_SHA || 'local';
  const builtAt = APP_BUILT_AT || '';
  const displayLabel = commitSha && commitSha !== 'local' ? `v${version} (${commitSha})` : `v${version}`;
  return { version, commitSha, builtAt, displayLabel };
}

function normalizeBaseUrl(raw: string): string {
  if (!raw) return './';
  return raw.endsWith('/') ? raw : `${raw}/`;
}

async function defaultGetRegistrations(): Promise<readonly ServiceWorkerRegistration[]> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return [];
  }
  try {
    return await navigator.serviceWorker.getRegistrations();
  } catch {
    return [];
  }
}

async function defaultClearAssetCaches(): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  try {
    const keys = await window.caches.keys();
    await Promise.all(keys.map((key) => window.caches.delete(key)));
  } catch {
    // Cache Storage may be restricted in private browsing modes
  }
}

function defaultReloadPage(): void {
  if (typeof window !== 'undefined') {
    window.location.reload();
  }
}

async function nudgeServiceWorkers(
  getRegistrations: () => Promise<readonly ServiceWorkerRegistration[]>,
): Promise<boolean> {
  const registrations = await getRegistrations();
  let hadWaitingWorker = false;
  for (const reg of registrations) {
    try {
      await reg.update();
    } catch {
      // Ignore individual SW update failures; version.json check will still determine freshness
    }
    if (reg.waiting) {
      hadWaitingWorker = true;
      try {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      } catch {
        // Ignore postMessage failures
      }
    }
  }
  return hadWaitingWorker;
}

export async function checkAndApplyAppUpdate(
  deps: AppUpdateDeps = {},
): Promise<AppUpdateResult> {
  const current = getCurrentAppVersion();
  const currentVersion = deps.currentVersion ?? current.version;
  const currentCommitSha = deps.currentCommitSha ?? current.commitSha;
  const baseUrl = normalizeBaseUrl(deps.baseUrl ?? import.meta.env.BASE_URL ?? './');
  const nowMs = deps.nowMs ?? Date.now();
  const timeoutMs = deps.timeoutMs ?? 8_000;
  const getRegistrations = deps.getRegistrations ?? defaultGetRegistrations;
  const clearAssetCaches = deps.clearAssetCaches ?? defaultClearAssetCaches;
  const reloadPage = deps.reloadPage ?? defaultReloadPage;

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      status: 'offline',
      message: 'You are offline. Reconnect to check for app updates.',
      reloaded: false,
    };
  }

  const hadWaitingWorker = await nudgeServiceWorkers(getRegistrations);
  const versionUrl = `${baseUrl}version.json?_t=${nowMs}`;

  const requestInit: RequestInit = {
    method: 'GET',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  };

  let response: Response;
  try {
    response = deps.fetchImpl
      ? await deps.fetchImpl(versionUrl, requestInit)
      : await fetchWithTimeout(versionUrl, requestInit, {
          timeoutMs,
          label: 'App update check',
        });
  } catch {
    if (deps.forceReload || hadWaitingWorker) {
      await clearAssetCaches();
      reloadPage();
      return {
        status: 'updating',
        message: 'Reloading app with latest cached files…',
        reloaded: true,
      };
    }
    return {
      status: 'offline',
      message: 'Could not reach update server. Check your connection and try again.',
      reloaded: false,
    };
  }

  if (!response.ok) {
    if (deps.forceReload || hadWaitingWorker) {
      await clearAssetCaches();
      reloadPage();
      return {
        status: 'updating',
        message: 'Refreshing app files…',
        reloaded: true,
      };
    }
    return {
      status: 'error',
      message: `Update check returned HTTP ${response.status}. Try again in a moment.`,
      reloaded: false,
    };
  }

  let remote: RemoteVersionPayload;
  try {
    remote = (await response.json()) as RemoteVersionPayload;
  } catch {
    return {
      status: 'error',
      message: 'Received invalid update metadata from server.',
      reloaded: false,
    };
  }

  const remoteVersion = typeof remote.version === 'string' ? remote.version.trim() : '';
  const remoteSha = typeof remote.commitSha === 'string' ? remote.commitSha.trim() : '';
  const versionChanged = Boolean(remoteVersion && remoteVersion !== currentVersion);
  const shaChanged = Boolean(
    remoteSha && currentCommitSha && remoteSha !== 'local' && remoteSha !== currentCommitSha,
  );
  const hasNewerVersion = versionChanged || shaChanged || hadWaitingWorker;

  if (hasNewerVersion || deps.forceReload) {
    await clearAssetCaches();
    reloadPage();
    const targetLabel = remoteVersion ? `v${remoteVersion}` : 'latest version';
    return {
      status: 'updating',
      remoteVersion: remoteVersion || undefined,
      message: hasNewerVersion
        ? `Update found (${targetLabel})! Reloading app now…`
        : `Refreshing app (${targetLabel})…`,
      reloaded: true,
    };
  }

  return {
    status: 'up_to_date',
    remoteVersion: remoteVersion || currentVersion,
    message: `You're already on the latest version (${current.displayLabel}).`,
    reloaded: false,
  };
}
