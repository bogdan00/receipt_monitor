import { expect, test } from './fixtures';

const MOCK_PROXY = 'https://mock-proxy.receipt-monitor.test';

test.describe('CUJ-02: Lidl RO Receipt Sync (GCP Proxy), JSON Import & Quick-Log', () => {
  test('syncs multi-batch Lidl Plus receipts via GCP proxy with phase-split recovery and idempotent re-sync', async ({
    page,
  }) => {
    const dayMs = 86_400_000;
    const now = Date.now();
    let page2Attempts = 0;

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

    // Retry sync -> reads fresh knownIds from DB, fetches page 2 cleanly -> Up to date
    await page.getByTestId('tab-sync').click();
    await page.getByTestId('sync-now-btn').click();
    await expect(page.getByTestId('sync-status-badge')).toContainText(/Up to date/i);
    await expect(page.getByTestId('sync-success-banner')).toContainText(/imported 1 new/i);

    // Re-syncing identical receipts imports 0 duplicates (write-idempotent)
    await page.getByTestId('sync-now-btn').click();
    await expect(page.getByTestId('sync-success-banner')).toContainText(/imported 0 new/i);

    // Verify milk forecast is live in place on Pantry tab
    await page.getByTestId('tab-pantry').click();
    await expect(page.getByTestId('product-card-ean:20010011')).toContainText(/2 buys/i);

    // Verify Romania MLA cookie mode surfaces the NATIVE-only diagnostic banner cleanly
    await page.getByTestId('tab-sync').click();
    await page.getByTestId('sync-mode-select').selectOption('mla_cookie');
    await page.getByTestId('mla-cookie-input').fill('authToken=demo-cookie');
    await page.getByTestId('sync-now-btn').click();
    await expect(page.getByTestId('sync-diagnostics-banner')).toContainText(/NATIVE-only/i);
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

    await page.getByTestId('import-json-textarea').fill(jsonPayload);
    await page.getByTestId('import-json-btn').click();
    await expect(page.getByTestId('import-feedback')).toContainText(/Imported 1 new/i);

    // Log a manual quick-purchase
    await page.getByTestId('manual-name-input').fill('Bellarom Cafea 500g');
    await page.getByTestId('manual-qty-input').fill('1');
    await page.getByTestId('manual-price-input').fill('21.50');
    await page.getByTestId('manual-submit-btn').click();
    await expect(page.getByTestId('manual-feedback')).toContainText(/Bellarom Cafea 500g/i);

    // Reload and verify persistence
    await page.reload();
    await expect(page.getByTestId('product-card-ean:20099901')).toBeVisible();
  });
});
