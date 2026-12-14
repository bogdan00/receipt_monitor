import { expect, test } from './fixtures';
import { buildPairingFragment } from '../src/utils/pairingLink';

const MOCK_PROXY = 'https://mock-proxy.receipt-monitor.test';

test.describe('CUJ-02: Lidl RO Receipt Sync (GCP Proxy), JSON Import & Quick-Log', () => {
  test('syncs multi-batch Lidl Plus receipts via GCP proxy with phase-split recovery and idempotent re-sync', async ({
    page,
  }) => {
    const dayMs = 86_400_000;
    const now = Date.now();
    let page2Attempts = 0;
    let releasePage2: () => void = () => {};
    const page2Gate = new Promise<void>((resolve) => {
      releasePage2 = resolve;
    });

    await page.route(`${MOCK_PROXY}/**`, async (route) => {
      const providedKey = route.request().headers()['x-proxy-access-key'] ?? '';
      if (providedKey !== 'e2e-household-key') {
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'Unauthorized: invalid or missing X-Proxy-Access-Key header.',
          }),
        });
        return;
      }

      const reqBody = route.request().postDataJSON() as {
        page: number;
        knownIds: string[];
        mode: string;
      };

      if (reqBody.mode === 'mla_cookie') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            mlaItems: [
              {
                summary: {
                  id: 'RO-MLA-NATIVE-1',
                  date: new Date(now - dayMs).toISOString(),
                  totalAmount: 92.4,
                  articlesCount: 5,
                  store: 'Lidl RO Web',
                  isHtml: false,
                },
                detail: { type: 0, ticket: { id: null, htmlPrintedReceipt: null } },
              },
            ],
            nativeOnlyCount: 1,
            totalCount: 1,
            hasMore: false,
            nextPage: null,
            diagnostics: [
              'Lidl RO web portal (/mre/api/v1/tickets) marks 1 receipt(s) as NATIVE-only (isHtml=false) without line items. Switch to Lidl Plus Mobile Token mode for itemized pantry depletion forecasting.',
            ],
          }),
        });
        return;
      }

      if (reqBody.page === 1) {
        const alreadyKnown = reqBody.knownIds.includes('RO-SYNC-1');
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            tickets: alreadyKnown
              ? []
              : [
                  {
                    id: 'RO-SYNC-1',
                    date: new Date(now - 2 * dayMs).toISOString(),
                    storeCode: 'Lidl București Sync',
                    currency: { code: 'RON' },
                    totalAmount: 13.38,
                    itemsLine: [
                      {
                        name: 'PILOS LAPTE 3.5% 1L',
                        codeInput: '20010011',
                        quantity: 2,
                        currentUnitPrice: 6.69,
                        originalAmount: 13.38,
                      },
                    ],
                  },
                ],
            nativeOnlyCount: 0,
            totalCount: 2,
            hasMore: !reqBody.knownIds.includes('RO-SYNC-2'),
            nextPage: !reqBody.knownIds.includes('RO-SYNC-2') ? 2 : null,
            refreshToken: 'rotated-refresh-token',
            diagnostics: [],
          }),
        });
        return;
      }

      if (reqBody.page === 2) {
        page2Attempts += 1;
        // Phase-split fault injection: fail on first attempt AFTER page 1 persisted to IndexedDB
        if (page2Attempts === 1) {
          await route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'Transient upstream timeout on page 2' }),
          });
          return;
        }
        await page2Gate;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            tickets: [
              {
                id: 'RO-SYNC-2',
                date: new Date(now - 7 * dayMs).toISOString(),
                storeCode: 'Lidl București Sync',
                currency: { code: 'RON' },
                totalAmount: 13.38,
                itemsLine: [
                  {
                    name: 'PILOS LAPTE 3.5% 1L',
                    codeInput: '20010011',
                    quantity: 2,
                    currentUnitPrice: 6.69,
                    originalAmount: 13.38,
                  },
                ],
              },
            ],
            nativeOnlyCount: 0,
            totalCount: 2,
            hasMore: false,
            nextPage: null,
            refreshToken: 'rotated-refresh-token-2',
            diagnostics: [],
          }),
        });
        return;
      }

      await route.fulfill({ status: 404, body: '{}' });
    });

    await page.goto('./');
    await page.getByTestId('tab-sync').click();

    // Non-technical defaults: Advanced settings start collapsed
    await expect(page.getByTestId('advanced-sync-details')).toHaveAttribute('data-open', 'false');
    await page.getByTestId('advanced-sync-toggle').click();

    await page.getByTestId('proxy-url-input').fill(MOCK_PROXY);
    await page.getByTestId('proxy-access-key-input').fill('wrong-key');
    await page.getByTestId('refresh-token-input').fill('initial-refresh-token');

    // Wrong proxy access key -> immediate 401 error banner
    await page.getByTestId('sync-now-btn').click();
    await expect(page.getByTestId('sync-error-banner')).toContainText(/401|Unauthorized/i);

    // Enter valid proxy access key (stored obfuscated, never cleartext in localStorage)
    await page.getByTestId('proxy-access-key-input').fill('e2e-household-key');
    const storedRaw = await page.evaluate(
      () => window.localStorage.getItem('receipt_monitor.proxy_key_obf') ?? '',
    );
    expect(storedRaw).not.toContain('e2e-household-key');

    // Attempt 1 with valid key: page 1 persists, page 2 throws -> partial_error banner shown
    await page.getByTestId('sync-now-btn').click();
    await expect(page.getByTestId('sync-error-banner')).toBeVisible();
    await expect(page.getByTestId('sync-status-badge')).toContainText(/Partial sync/i);

    // Phase-1 receipt MUST already be visible live in place without reloading!
    await page.getByTestId('tab-receipts').click();
    await expect(page.getByTestId('receipt-row-lidl-RO-SYNC-1')).toBeVisible();

    // Retry sync -> reads fresh knownIds from DB, shows live progress bar while fetching page 2 -> Up to date
    await page.getByTestId('tab-sync').click();
    await page.getByTestId('sync-now-btn').click();
    await expect(page.getByTestId('sync-progress-panel')).toBeVisible();
    await expect(page.getByTestId('global-sync-progress')).toBeVisible();
    await expect(page.getByTestId('sync-progress-label')).toContainText(/Batch 2 of 2/i);
    await expect(page.getByTestId('sync-progress-percent')).toContainText('50%');
    await expect(page.getByTestId('sync-progress-bar')).toHaveAttribute('aria-valuenow', '50');
    releasePage2();
    await expect(page.getByTestId('sync-status-badge')).toContainText(/Up to date/i);
    await expect(page.getByTestId('sync-progress-panel')).toHaveCount(0);
    await expect(page.getByTestId('global-sync-progress')).toHaveCount(0);
    await expect(page.getByTestId('sync-success-banner')).toContainText(/imported 1 new/i);

    // Re-syncing identical receipts imports 0 duplicates (write-idempotent)
    await page.getByTestId('sync-now-btn').click();
    await expect(page.getByTestId('sync-success-banner')).toContainText(/imported 0 new/i);

    // Verify milk forecast is live in place on Pantry tab
    await page.getByTestId('tab-pantry').click();
    await expect(page.getByTestId('product-card-ean:20010011')).toContainText(/2 buys/i);

    // Verify Romania MLA cookie mode surfaces the NATIVE-only diagnostic banner cleanly
    await page.getByTestId('tab-sync').click();
    await page.getByTestId('advanced-sync-toggle').click();
    await page.getByTestId('sync-mode-select').selectOption('mla_cookie');
    await page.getByTestId('mla-cookie-input').fill('authToken=demo-cookie');
    await page.getByTestId('sync-now-btn').click();
    await expect(page.getByTestId('sync-diagnostics-banner')).toContainText(/NATIVE-only/i);

    // Regression guard: a stored 0-item summary receipt (RO-MLA-NATIVE-1) MUST NOT be sent in
    // knownIds during lidl_plus sync, so it automatically upgrades with full items on resync.
    let seenKnownIdsOnUpgrade: string[] = [];
    await page.unroute(`${MOCK_PROXY}/**`);
    await page.route(`${MOCK_PROXY}/**`, async (route) => {
      const body = route.request().postDataJSON() as { knownIds: string[] };
      seenKnownIdsOnUpgrade = body.knownIds;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          tickets: [
            {
              id: 'RO-MLA-NATIVE-1',
              date: new Date(now - dayMs).toISOString(),
              storeCode: 'Lidl RO Upgraded',
              currency: { code: 'RON' },
              totalAmount: 12.49,
              itemsLine: [
                {
                  name: 'OUA PROASPETE 10 BUC',
                  codeInput: '20010077',
                  quantity: 1,
                  currentUnitPrice: 12.49,
                  originalAmount: 12.49,
                },
              ],
            },
          ],
          nativeOnlyCount: 0,
          totalCount: 1,
          hasMore: false,
          nextPage: null,
          refreshToken: 'rotated-refresh-token-3',
          diagnostics: [],
        }),
      });
    });

    await page.getByTestId('sync-mode-select').selectOption('lidl_plus');
    await page.getByTestId('sync-now-btn').click();
    await expect(page.getByTestId('sync-success-banner')).toContainText(/imported 1 new/i);
    expect(seenKnownIdsOnUpgrade).not.toContain('RO-MLA-NATIVE-1');
    expect(seenKnownIdsOnUpgrade).not.toContain('lidl-RO-MLA-NATIVE-1');
    await page.getByTestId('tab-pantry').click();
    await expect(page.getByTestId('product-card-ean:20010077')).toBeVisible();
  });

  test('completes non-technical mobile Email/Password + 2FA login, remembers session, handles CAPTCHA fallback, and pairs via #pair= fragment', async ({
    page,
  }) => {
    const dayMs = 86_400_000;
    const now = Date.now();
    let triggerCaptchaBlock = false;

    await page.route(`${MOCK_PROXY}/**`, async (route) => {
      const url = route.request().url();
      const body = route.request().postDataJSON() as Record<string, unknown>;

      if (url.endsWith('/auth/login')) {
        if (triggerCaptchaBlock) {
          await route.fulfill({
            status: 422,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 'captcha_blocked',
              error: 'Lidl asked for a human security verification check.',
            }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'mfa_required',
            mfaSession: 'ephemeral-mfa-session-token',
            channel: 'phone',
            obfuscatedTarget: '+40***89',
            message: 'Enter the 6-digit verification code Lidl sent to +40***89.',
          }),
        });
        return;
      }

      if (url.endsWith('/auth/mfa')) {
        expect(body.verificationCode).toBe('654321');
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'authenticated',
            refreshToken: 'mobile-saved-refresh-token-77',
            expiresIn: 3600,
          }),
        });
        return;
      }

      if (url.endsWith('/sync')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            tickets: [
              {
                id: 'RO-MOBILE-1',
                date: new Date(now - dayMs).toISOString(),
                storeCode: 'Lidl București Mobile',
                currency: { code: 'RON' },
                totalAmount: 13.38,
                itemsLine: [
                  {
                    name: 'PILOS LAPTE 3.5% 1L',
                    codeInput: '20010011',
                    quantity: 2,
                    currentUnitPrice: 6.69,
                    originalAmount: 13.38,
                  },
                ],
              },
            ],
            nativeOnlyCount: 0,
            totalCount: 1,
            hasMore: false,
            nextPage: null,
            refreshToken: 'mobile-rotated-refresh-token-88',
            diagnostics: [],
          }),
        });
        return;
      }

      await route.fulfill({ status: 404, body: '{}' });
    });

    // Inject mock proxy URL as if pre-configured by production build (zero user config needed!)
    await page.addInitScript((proxyUrl: string) => {
      window.__RECEIPT_MONITOR_PROXY_URL__ = proxyUrl;
    }, MOCK_PROXY);

    await page.goto('./');
    await page.getByTestId('tab-sync').click();

    // Non-technical phone flow: Email + Password -> 2FA -> Auto-Sync (never opens Advanced!)
    await expect(page.getByTestId('advanced-sync-details')).toHaveAttribute('data-open', 'false');
    await page.getByTestId('lidl-email-input').fill('alex@example.com');
    await page.getByTestId('lidl-password-input').fill('my-password-123');
    await page.getByTestId('lidl-login-btn').click();

    // Step 2: 2FA verification step
    await expect(page.getByTestId('lidl-mfa-step')).toBeVisible();
    await expect(page.getByTestId('lidl-mfa-step')).toContainText('+40***89');
    await page.getByTestId('lidl-mfa-input').fill('654321');
    await page.getByTestId('lidl-mfa-submit-btn').click();

    // Connected + automatic sync completed live in place!
    await expect(page.getByTestId('lidl-connected-banner')).toBeVisible();
    await expect(page.getByTestId('sync-success-banner')).toContainText(/imported 1 new/i);

    // Saved refresh token is obfuscated in localStorage (never cleartext, never password)
    const savedSessionRaw = await page.evaluate(
      () => window.localStorage.getItem('receipt_monitor.lidl_session_obf') ?? '',
    );
    expect(savedSessionRaw.length).toBeGreaterThan(10);
    expect(savedSessionRaw).not.toContain('mobile-rotated-refresh-token-88');
    expect(savedSessionRaw).not.toContain('my-password-123');

    // Reloading keeps the phone signed in automatically
    await page.reload();
    await page.getByTestId('tab-sync').click();
    await expect(page.getByTestId('lidl-connected-banner')).toBeVisible();

    // Disconnect clears the saved session and returns to Sign In form
    await page.getByTestId('disconnect-lidl-btn').click();
    await expect(page.getByTestId('lidl-email-input')).toBeVisible();
    const afterDisconnect = await page.evaluate(
      () => window.localStorage.getItem('receipt_monitor.lidl_session_obf'),
    );
    expect(afterDisconnect).toBeNull();

    // CAPTCHA fail-closed fallback -> shows plain-English banner, expands & scrolls manual setup into view!
    triggerCaptchaBlock = true;
    await page.getByTestId('lidl-email-input').fill('alex@example.com');
    await page.getByTestId('lidl-password-input').fill('my-password-123');
    await page.getByTestId('lidl-login-btn').click();
    await expect(page.getByTestId('captcha-fallback-banner')).toBeVisible();
    await page.getByTestId('open-manual-fallback-btn').click();
    await expect(page.getByTestId('advanced-sync-details')).toHaveAttribute('data-open', 'true');
    await expect(page.getByTestId('generate-pkce-btn')).toBeInViewport();

    // Household #pair= fragment handoff connects device and strips URL hash immediately
    const pairFragment = buildPairingFragment('paired-phone-token-99', 'RO');
    expect(pairFragment).not.toContain('paired-phone-token-99');
    await page.goto(`./${pairFragment}`);
    await expect(page.getByTestId('pairing-notice-banner')).toBeVisible();
    await expect(page.getByTestId('lidl-connected-banner')).toBeVisible();
    const currentHash = await page.evaluate(() => window.location.hash);
    expect(currentHash).toBe('');
  });

  test('imports pasted Lidl JSON and logs manual quick-purchase with reload persistence', async ({
    page,
  }) => {
    await page.goto('./');
    await page.getByTestId('tab-sync').click();

    const jsonPayload = JSON.stringify([
      {
        id: 'JSON-IMPORT-1',
        date: new Date(Date.now() - 5 * 86_400_000).toISOString(),
        storeCode: 'Lidl Cluj',
        totalAmount: 19.99,
        itemsLine: [
          {
            name: 'BELLAROM CAFEA 500G',
            codeInput: '20099901',
            quantity: 1,
            currentUnitPrice: 19.99,
            originalAmount: 19.99,
          },
        ],
      },
    ]);

    // Raw JSON paste stays hidden inside collapsed Advanced settings for normal mobile users
    await expect(page.getByTestId('import-json-textarea')).toBeHidden();
    await page.getByTestId('advanced-sync-toggle').click();
    await page.getByTestId('import-json-textarea').fill(jsonPayload);
    await page.getByTestId('import-json-btn').click();
    await expect(page.getByTestId('import-feedback')).toContainText(/Imported 1 new/i);

    // Log a manual quick-purchase (collapsed by default to keep Settings clean)
    await expect(page.getByTestId('manual-name-input')).toBeHidden();
    await page.getByTestId('quick-log-toggle').click();
    await page.getByTestId('manual-name-input').fill('Bellarom Cafea 500g');
    await page.getByTestId('manual-qty-input').fill('1');
    await page.getByTestId('manual-price-input').fill('21.50');
    await page.getByTestId('manual-submit-btn').click();
    await expect(page.getByTestId('manual-feedback')).toContainText(/Bellarom Cafea 500g/i);

    // Reload and verify persistence
    await page.reload();
    await expect(page.getByTestId('product-card-ean:20099901')).toBeVisible();

    // Verify reorganized Settings screen: Forecast & Appearance, Version String, Changelog & Update Now
    await page.getByTestId('tab-sync').click();
    await expect(page.getByTestId('settings-preferences-card')).toBeVisible();
    await page.getByTestId('settings-horizon-select').selectOption('10');
    await page.getByTestId('settings-cadence-select').selectOption('30');
    await page.getByTestId('settings-cutoff-select').selectOption('60');
    await page.getByTestId('settings-theme-oled-btn').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'pitch-oled');

    // Confirm Preferences stay in sync with Shop tab live
    await page.getByTestId('tab-shop').click();
    await page.getByTestId('shop-filters-toggle').click();
    await expect(page.getByTestId('horizon-select')).toHaveValue('10');
    await expect(page.getByTestId('max-cadence-select')).toHaveValue('30');
    await expect(page.getByTestId('inactive-cutoff-select')).toHaveValue('60');

    // Return to Settings -> verify App Version, Changelog expansion, and Update Now against real dist/version.json
    await page.getByTestId('tab-sync').click();
    const versionEl = page.getByTestId('app-version-string');
    await versionEl.scrollIntoViewIfNeeded();
    await expect(versionEl).toBeVisible();
    await expect(versionEl).toContainText(/^v\d{4}\./);

    await page.getByTestId('changelog-toggle').click();
    await expect(page.getByTestId('changelog-list')).toBeVisible();
    await expect(page.getByTestId('changelog-list')).toBeInViewport();
    await expect(page.getByTestId('changelog-list')).toContainText(/Update Now/i);

    await page.getByTestId('update-now-btn').click();
    await expect(page.getByTestId('update-status-feedback')).toContainText(/already on the latest version/i);
    await expect(page.getByTestId('force-refresh-btn')).toBeVisible();

    // Developer Debug JSON export lives cleanly inside collapsed Advanced & Manual Setup
    await page.getByTestId('advanced-sync-toggle').click();
    await page.getByTestId('settings-export-debug-btn').click();
    await expect(page.getByTestId('settings-debug-feedback')).toContainText(/Debug report exported/i);
  });
});
