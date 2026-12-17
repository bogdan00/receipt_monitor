import { afterEach, describe, expect, it } from 'vitest';
import {
  armPwaInstallWithSession,
  buildDynamicManifestDataUrl,
  detectInstallPlatform,
  disarmPwaInstallSession,
  isRunningAsInstalledPwa,
} from '../pwaInstall';
import { parsePairingFragment } from '../pairingLink';

function decodeManifestDataUrl(dataUrl: string): Record<string, unknown> {
  const prefix = 'data:application/manifest+json;charset=utf-8,';
  expect(dataUrl.startsWith(prefix)).toBe(true);
  return JSON.parse(decodeURIComponent(dataUrl.slice(prefix.length))) as Record<string, unknown>;
}

describe('pwaInstall (CUJ-02 Install App with session carry-over)', () => {
  afterEach(() => {
    disarmPwaInstallSession();
    const existingLink = document.querySelector('link[rel="manifest"]');
    existingLink?.remove();
    window.history.replaceState(null, '', '/');
  });

  it('detects iOS Safari, iPadOS Safari, macOS Safari, and Chromium platforms accurately', () => {
    expect(
      detectInstallPlatform(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
        5,
      ),
    ).toBe('ios_safari');

    // Modern iPadOS reports Macintosh in UA with maxTouchPoints > 1
    expect(
      detectInstallPlatform(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
        5,
      ),
    ).toBe('ios_safari');

    expect(
      detectInstallPlatform(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
        0,
      ),
    ).toBe('macos_safari');

    expect(
      detectInstallPlatform(
        'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
        5,
      ),
    ).toBe('chromium_or_other');
  });

  it('builds a valid dynamic manifest data URL with stable id, absolute icons, and #pair start_url', () => {
    const startUrl = 'https://bogdan00.github.io/receipt_monitor/#pair=abc123';
    const dataUrl = buildDynamicManifestDataUrl({
      pageUrl: 'https://bogdan00.github.io/receipt_monitor/index.html',
      startUrl,
      themeColor: '#000000',
    });

    const manifest = decodeManifestDataUrl(dataUrl);
    expect(manifest.id).toBe('https://bogdan00.github.io/receipt_monitor/');
    expect(manifest.scope).toBe('https://bogdan00.github.io/receipt_monitor/');
    expect(manifest.start_url).toBe(startUrl);
    expect(manifest.display).toBe('standalone');
    expect(manifest.theme_color).toBe('#000000');

    const icons = manifest.icons as Array<{ src: string; sizes: string; type: string }>;
    expect(icons.length).toBeGreaterThanOrEqual(2);
    expect(icons[0].src).toBe('https://bogdan00.github.io/receipt_monitor/apple-touch-icon.png');
    expect(icons[1].src).toBe('https://bogdan00.github.io/receipt_monitor/icon.svg');
  });

  it('arms both <link rel="manifest"> and window.location.hash with obfuscated autoSync token and disarms cleanly', () => {
    const link = document.createElement('link');
    link.rel = 'manifest';
    link.setAttribute('href', './manifest.webmanifest');
    document.head.appendChild(link);

    const secretToken = 'safari-carryover-refresh-token-987';
    const result = armPwaInstallWithSession({
      refreshToken: secretToken,
      country: 'RO',
    });

    expect(result.hasToken).toBe(true);
    expect(result.armedUrl).toContain('#pair=');
    expect(result.armedUrl).not.toContain(secretToken);

    // URL hash is armed without cleartext token
    expect(window.location.hash).toContain('#pair=');
    expect(window.location.hash).not.toContain(secretToken);

    // Manifest <link> is rewritten to inline data URL carrying the exact same start_url
    const manifestHref = link.getAttribute('href') ?? '';
    const manifest = decodeManifestDataUrl(manifestHref);
    expect(manifest.start_url).toBe(result.armedUrl);

    const parsed = parsePairingFragment(String(manifest.start_url));
    expect(parsed).toMatchObject({
      refreshToken: secretToken,
      country: 'RO',
      autoSync: true,
    });

    // Disarm restores original static manifest href and strips #pair= from URL bar
    disarmPwaInstallSession();
    expect(link.getAttribute('href')).toBe('./manifest.webmanifest');
    expect(link.getAttribute('data-original-href')).toBeNull();
    expect(window.location.hash).toBe('');
  });

  it('returns hasToken=false without mutating manifest when signed out', () => {
    const link = document.createElement('link');
    link.rel = 'manifest';
    link.setAttribute('href', './manifest.webmanifest');
    document.head.appendChild(link);

    const result = armPwaInstallWithSession({
      refreshToken: '   ',
      country: 'RO',
    });

    expect(result.hasToken).toBe(false);
    expect(link.getAttribute('href')).toBe('./manifest.webmanifest');
    expect(window.location.hash).toBe('');
  });

  it('detects standalone display mode cleanly in jsdom', () => {
    expect(isRunningAsInstalledPwa()).toBe(false);
  });
});
