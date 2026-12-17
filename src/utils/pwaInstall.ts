/**
 * Cross-Browser PWA Install & Safari Session Carry-Over Utility (CUJ-02).
 *
 * iOS Safari and macOS Safari isolate installed Home Screen / Dock Web App storage
 * from regular Safari tabs. When the user taps "Install App (Keep Login)" in Settings,
 * this helper embeds the obfuscated `#pair=` token (with `autoSync: true`) into BOTH:
 *   1. A dynamic `data:application/manifest+json` `<link rel="manifest">` (`start_url`)
 *      with a stable `"id"` and absolute icon URLs, AND
 *   2. The current Safari URL via `window.history.replaceState` (without firing `hashchange`).
 *
 * That way, whether Safari reads `manifest.start_url` or bookmarks `window.location.href`,
 * the newly installed PWA launches already signed in and auto-syncs receipts immediately —
 * while never transmitting the `#pair=` fragment to GitHub Pages or any server.
 */

import { buildPairingUrl } from './pairingLink';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt: () => Promise<void>;
}

export type PwaInstallPlatform = 'ios_safari' | 'macos_safari' | 'chromium_or_other';

/**
 * Returns true when the app is currently running inside an installed standalone PWA window.
 */
export function isRunningAsInstalledPwa(win: Window = window): boolean {
  try {
    const standaloneMedia =
      typeof win.matchMedia === 'function' &&
      win.matchMedia('(display-mode: standalone)').matches;
    const iosStandalone =
      (win.navigator as Navigator & { standalone?: boolean }).standalone === true;
    return standaloneMedia || iosStandalone;
  } catch {
    return false;
  }
}

/**
 * Detects whether the user is on iOS/iPadOS Safari, macOS Safari, or another browser.
 */
export function detectInstallPlatform(
  userAgent: string = typeof navigator !== 'undefined' ? navigator.userAgent : '',
  maxTouchPoints: number = typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0,
): PwaInstallPlatform {
  const ua = userAgent || '';
  const isIosDevice =
    /iPad|iPhone|iPod/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1);
  if (isIosDevice) {
    return 'ios_safari';
  }
  const isSafariEngine =
    /Safari/i.test(ua) && !/Chrome|CriOS|Edg|EdgiOS|OPR|Firefox|FxiOS|Android/i.test(ua);
  if (isSafariEngine && /Macintosh/i.test(ua)) {
    return 'macos_safari';
  }
  return 'chromium_or_other';
}

function getBaseDirectoryUrl(pageUrl: string): string {
  const url = new URL(pageUrl);
  url.hash = '';
  url.search = '';
  if (!url.pathname.endsWith('/')) {
    const lastSlash = url.pathname.lastIndexOf('/');
    url.pathname = lastSlash >= 0 ? url.pathname.slice(0, lastSlash + 1) : '/';
  }
  return url.toString();
}

/**
 * Builds an inline `data:application/manifest+json` URL with explicit stable `id`,
 * absolute icon URLs, and a custom `start_url` (e.g. carrying `#pair=...`).
 */
export function buildDynamicManifestDataUrl(opts: {
  pageUrl: string;
  startUrl: string;
  themeColor?: string;
}): string {
  const baseDir = getBaseDirectoryUrl(opts.pageUrl);
  const manifest = {
    id: baseDir,
    name: 'Receipt Monitor — Lidl Pantry Forecast',
    short_name: 'ReceiptMonitor',
    description: 'Offline-first Lidl receipt tracker and household staple depletion forecaster.',
    start_url: opts.startUrl,
    scope: baseDir,
    display: 'standalone',
    background_color: '#f6f8fa',
    theme_color: opts.themeColor || '#0050aa',
    icons: [
      {
        src: new URL('apple-touch-icon.png', baseDir).toString(),
        sizes: '180x180',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: new URL('icon.svg', baseDir).toString(),
        sizes: 'any',
        type: 'image/svg+xml',
        purpose: 'any maskable',
      },
    ],
  };
  return `data:application/manifest+json;charset=utf-8,${encodeURIComponent(JSON.stringify(manifest))}`;
}

export interface ArmPwaInstallResult {
  armedUrl: string;
  hasToken: boolean;
}

/**
 * Arms the current document's `<link rel="manifest">` and URL hash with an obfuscated
 * `#pair=` bootstrap fragment (`autoSync: true`) so Safari "Add to Home Screen" / "Add to Dock"
 * or Chromium install carries the user's Lidl Plus login straight into the installed PWA.
 */
export function armPwaInstallWithSession(opts: {
  refreshToken?: string;
  country: string;
  themeColor?: string;
  doc?: Document;
  win?: Window;
}): ArmPwaInstallResult {
  const win = opts.win ?? window;
  const doc = opts.doc ?? document;
  const cleanBase = `${win.location.origin}${win.location.pathname}${win.location.search}`;
  const cleanToken = (opts.refreshToken ?? '').trim();

  if (!cleanToken) {
    return { armedUrl: cleanBase, hasToken: false };
  }

  const armedUrl = buildPairingUrl(cleanBase, cleanToken, opts.country, { autoSync: true });
  const manifestDataUrl = buildDynamicManifestDataUrl({
    pageUrl: cleanBase,
    startUrl: armedUrl,
    themeColor: opts.themeColor,
  });

  let linkEl = doc.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (!linkEl) {
    linkEl = doc.createElement('link');
    linkEl.rel = 'manifest';
    linkEl.setAttribute('data-original-href', './manifest.webmanifest');
    doc.head.appendChild(linkEl);
  } else if (!linkEl.getAttribute('data-original-href')) {
    linkEl.setAttribute('data-original-href', linkEl.getAttribute('href') || './manifest.webmanifest');
  }
  linkEl.setAttribute('href', manifestDataUrl);

  try {
    const hashStart = armedUrl.indexOf('#');
    const hashPart = hashStart >= 0 ? armedUrl.slice(hashStart) : '';
    win.history.replaceState(
      null,
      '',
      `${win.location.pathname}${win.location.search}${hashPart}`,
    );
  } catch {
    // Ignore history API restrictions in sandboxed environments
  }

  return { armedUrl, hasToken: true };
}

/**
 * Restores the static `./manifest.webmanifest` link and removes any `#pair=` fragment
 * from the browser address bar after the user finishes installing (or cancels).
 */
export function disarmPwaInstallSession(
  doc: Document = document,
  win: Window = window,
): void {
  const linkEl = doc.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (linkEl) {
    const originalHref = linkEl.getAttribute('data-original-href');
    if (originalHref) {
      linkEl.setAttribute('href', originalHref);
      linkEl.removeAttribute('data-original-href');
    }
  }
  if (win.location.hash && win.location.hash.includes('#pair=')) {
    try {
      win.history.replaceState(null, '', `${win.location.pathname}${win.location.search}`);
    } catch {
      // Ignore history API restrictions
    }
  }
}
