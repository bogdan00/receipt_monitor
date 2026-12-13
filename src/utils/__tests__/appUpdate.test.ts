import { describe, expect, it, vi } from 'vitest';
import { checkAndApplyAppUpdate, getCurrentAppVersion } from '../appUpdate';

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('appUpdate (Update Now & version metadata)', () => {
  it('exposes a formatted build version string from virtual:app-version', () => {
    const info = getCurrentAppVersion();
    expect(info.version.length).toBeGreaterThan(0);
    expect(info.displayLabel).toContain(`v${info.version}`);
  });

  it('reports up_to_date without clearing caches or reloading when remote version matches', async () => {
    const clearAssetCaches = vi.fn(async () => {});
    const reloadPage = vi.fn();

    const result = await checkAndApplyAppUpdate({
      baseUrl: '/receipt_monitor/',
      currentVersion: '2026.12.13-1800',
      currentCommitSha: 'abc1234',
      fetchImpl: async () =>
        jsonRes({ version: '2026.12.13-1800', commitSha: 'abc1234' }),
      getRegistrations: async () => [],
      clearAssetCaches,
      reloadPage,
    });

    expect(result.status).toBe('up_to_date');
    expect(result.reloaded).toBe(false);
    expect(clearAssetCaches).not.toHaveBeenCalled();
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it('nudges waiting SW, clears static asset caches, and reloads when a newer version is live', async () => {
    const clearAssetCaches = vi.fn(async () => {});
    const reloadPage = vi.fn();
    const postMessage = vi.fn();
    const swUpdate = vi.fn(async () => {});

    const fakeReg = {
      update: swUpdate,
      waiting: { postMessage },
    } as unknown as ServiceWorkerRegistration;

    const result = await checkAndApplyAppUpdate({
      baseUrl: '/receipt_monitor/',
      currentVersion: '2026.12.13-1700',
      currentCommitSha: 'old0000',
      fetchImpl: async () =>
        jsonRes({ version: '2026.12.13-1805', commitSha: 'new9999' }),
      getRegistrations: async () => [fakeReg],
      clearAssetCaches,
      reloadPage,
    });

    expect(result.status).toBe('updating');
    expect(result.remoteVersion).toBe('2026.12.13-1805');
    expect(result.reloaded).toBe(true);
    expect(swUpdate).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(clearAssetCaches).toHaveBeenCalledTimes(1);
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it('reports offline gracefully without clearing caches when network fails', async () => {
    const clearAssetCaches = vi.fn(async () => {});
    const reloadPage = vi.fn();

    const result = await checkAndApplyAppUpdate({
      baseUrl: '/receipt_monitor/',
      currentVersion: '2026.12.13-1800',
      currentCommitSha: 'abc1234',
      fetchImpl: async () => {
        throw new Error('Failed to fetch');
      },
      getRegistrations: async () => [],
      clearAssetCaches,
      reloadPage,
    });

    expect(result.status).toBe('offline');
    expect(result.reloaded).toBe(false);
    expect(clearAssetCaches).not.toHaveBeenCalled();
    expect(reloadPage).not.toHaveBeenCalled();
  });
});
