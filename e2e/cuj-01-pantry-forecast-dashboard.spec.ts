import { expect, test } from './fixtures';

test.describe('CUJ-01: Pantry Depletion Forecast Dashboard & Smart Shopping List', () => {
  test('loads sample Romanian pantry in place, filters/searches staples, updates shopping list, and persists theme', async ({
    page,
  }) => {
    await page.goto('./');

    // Empty onboarding state
    await expect(page.getByTestId('empty-pantry-state')).toBeVisible();
    await page.getByTestId('load-sample-btn').click();

    // Live in-place forecast render (no reload)
    await expect(page.getByTestId('pantry-dashboard')).toBeVisible();
    await expect(page.getByTestId('product-card-ean:20010011')).toContainText(/Lapte 3\.5%/i);

    // Search for milk ("Lapte")
    await page.getByTestId('pantry-search-input').fill('Lapte');
    await expect(page.getByTestId('product-card-ean:20010011')).toBeVisible();
    await expect(page.getByTestId('product-card-ean:20010055')).toBeHidden();

    // Clear search and test urgency filters
    await page.getByTestId('pantry-search-input').fill('');
    await page.getByTestId('filter-learning').click();
    await expect(page.getByTestId('product-card-ean:20010088')).toBeVisible();
    await page.getByTestId('filter-all').click();

    // Switch to Smart Shopping List and adjust shopping horizon via collapsible Filters
    await page.getByTestId('tab-shop').click();
    await expect(page.getByTestId('shopping-list-view')).toBeVisible();
    await expect(page.getByTestId('shop-filters-panel')).toBeHidden();
    await page.getByTestId('shop-filters-toggle').click();

    await page.getByTestId('horizon-select').selectOption('14');
    await expect(page.getByTestId('shopping-row-ean:20010011')).toBeVisible();

    // Check off milk on the shopping list
    const milkCheckbox = page
      .getByTestId('shopping-row-ean:20010011')
      .locator('input[type="checkbox"]');
    await milkCheckbox.check();
    await expect(milkCheckbox).toBeChecked();

    // Toggle theme to Pitch OLED and confirm zero-flash persistence across reload
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.getByTestId('theme-toggle-btn').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'pitch-oled');

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'pitch-oled');
    await expect(page.getByTestId('pantry-dashboard')).toBeVisible();
  });

  test('sorts overdue staples ascending, caps overdue & max frequency (default 90d / 60d), persists across reload, and restores via Pin', async ({
    page,
  }) => {
    await page.goto('./');

    // Import 4 recurring staples:
    // - Freshly overdue milk (bought 12d & 7d ago -> avg 5d, 2d overdue -> FIRST)
    // - Older overdue bread (bought 45d & 40d ago -> avg 5d, 35d overdue -> SECOND)
    // - Seasonal strawberries (bought 140d & 133d ago -> avg 7d, 126d overdue > 90d -> INACTIVE)
    // - Infrequent spice (bought 105d & 5d ago -> avg 100d > 60d max cadence, recently bought -> INACTIVE!)
    const dayMs = 86_400_000;
    const now = Date.now();
    const makeTicket = (id: string, daysAgo: number, name: string, ean: string) => ({
      id,
      date: new Date(now - daysAgo * dayMs).toISOString(),
      storeCode: 'Lidl RO',
      totalAmount: 14.99,
      itemsLine: [
        {
          name,
          codeInput: ean,
          quantity: '1',
          isWeight: false,
          currentUnitPrice: '14,99',
          originalAmount: '14,99',
        },
      ],
    });
    const seasonalJson = JSON.stringify([
      makeTicket('SEASONAL-1', 140, 'CAPSUNI PROASPETE 500G', '20099901'),
      makeTicket('SEASONAL-2', 133, 'CAPSUNI PROASPETE 500G', '20099901'),
      makeTicket('BREAD-1', 45, 'PAINE RUSTICA 500G', '20099902'),
      makeTicket('BREAD-2', 40, 'PAINE RUSTICA 500G', '20099902'),
      makeTicket('MILK-1', 12, 'LAPTE PROASPAT 1L', '20099903'),
      makeTicket('MILK-2', 7, 'LAPTE PROASPAT 1L', '20099903'),
      makeTicket('SPICE-1', 105, 'CONDIMENT RAR 50G', '20099904'),
      makeTicket('SPICE-2', 5, 'CONDIMENT RAR 50G', '20099904'),
    ]);

    await page.getByTestId('tab-sync').click();
    await page.getByTestId('advanced-sync-toggle').click();
    await page.getByTestId('import-json-textarea').fill(seasonalJson);
    await page.getByTestId('import-json-btn').click();
    await expect(page.getByTestId('import-feedback')).toContainText(/Imported 8 new receipt/i);

    // Default 90d overdue & 60d max cadence:
    // - Milk (2d overdue) appears BEFORE bread (35d overdue)
    // - Strawberries (126d overdue) and Spice (100d cadence) are both hidden in Inactive
    await page.getByTestId('tab-shop').click();
    await expect(page.getByTestId('shopping-inactive-note')).toContainText(/2 hidden/i);
    await page.getByTestId('shop-filters-toggle').click();
    await expect(page.getByTestId('inactive-cutoff-select')).toHaveValue('90');
    await expect(page.getByTestId('max-cadence-select')).toHaveValue('60');
    await expect(page.getByTestId('shopping-row-ean:20099901')).toHaveCount(0);

    const shopRowIds = await page
      .locator('[data-testid^="shopping-row-"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
    expect(shopRowIds).toEqual(['shopping-row-ean:20099903', 'shopping-row-ean:20099902']);

    // Verify infrequent 100d spice is hidden in Pantry All under default 60d cadence, visible in Inactive
    await page.getByTestId('tab-pantry').click();
    await expect(page.getByTestId('product-card-ean:20099904')).toHaveCount(0);
    await page.getByTestId('filter-inactive').click();
    await expect(page.getByTestId('product-card-ean:20099904')).toBeVisible();

    // Switching max cadence to 180d live in Settings immediately restores 100d spice to Pantry All!
    await page.getByTestId('tab-sync').click();
    await page.getByTestId('settings-cadence-select').selectOption('180');
    await page.getByTestId('tab-pantry').click();
    await page.getByTestId('filter-all').click();
    await expect(page.getByTestId('product-card-ean:20099904')).toBeVisible();

    // Switching max cadence back to 30d in Shop hides 100d spice again and persists across reload
    await page.getByTestId('tab-shop').click();
    await page.getByTestId('shop-filters-toggle').click();
    await expect(page.getByTestId('max-cadence-select')).toHaveValue('180');
    await page.getByTestId('max-cadence-select').selectOption('30');

    // Live in-place switch of overdue cutoff to "No limit (0)" brings strawberries straight onto Shopping List at the bottom
    await page.getByTestId('inactive-cutoff-select').selectOption('0');
    await expect(page.getByTestId('shopping-row-ean:20099901')).toBeVisible();
    const shopRowIdsAll = await page
      .locator('[data-testid^="shopping-row-"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
    expect(shopRowIdsAll).toEqual([
      'shopping-row-ean:20099903',
      'shopping-row-ean:20099902',
      'shopping-row-ean:20099901',
    ]);

    // Switch overdue cutoff to 30 days: hides both 35d bread and 126d strawberries, leaving only 2d milk; persists across reload
    await page.getByTestId('inactive-cutoff-select').selectOption('30');
    await expect(page.getByTestId('shopping-row-ean:20099901')).toHaveCount(0);
    await expect(page.getByTestId('shopping-row-ean:20099902')).toHaveCount(0);
    await expect(page.getByTestId('shopping-row-ean:20099903')).toBeVisible();

    await page.reload();
    await page.getByTestId('tab-shop').click();
    await page.getByTestId('shop-filters-toggle').click();
    await expect(page.getByTestId('inactive-cutoff-select')).toHaveValue('30');
    await expect(page.getByTestId('max-cadence-select')).toHaveValue('30');
    await expect(page.getByTestId('shopping-row-ean:20099901')).toHaveCount(0);

    // Pantry Inactive chip shows hidden staples; pinning strawberries restores it to active alerts immediately
    await page.getByTestId('tab-pantry').click();
    await expect(page.getByTestId('product-card-ean:20099901')).toHaveCount(0);
    await expect(page.getByTestId('product-card-ean:20099904')).toHaveCount(0);
    await page.getByTestId('filter-inactive').click();
    await expect(page.getByTestId('product-card-ean:20099901')).toBeVisible();
    await expect(page.getByTestId('product-card-ean:20099904')).toBeVisible();
    await page.getByTestId('product-card-ean:20099901').click();
    await expect(page.getByTestId('detail-inactive-banner')).toBeVisible();
    await page.getByTestId('toggle-pin-btn').click();
    await page.getByTestId('close-product-detail-btn').click();

    await page.getByTestId('tab-shop').click();
    await expect(page.getByTestId('shopping-row-ean:20099901')).toBeVisible();
  });

  test('auto-checks active Lidl weekly offers & personal coupons, highlights staples across Pantry, Shopping List, and Product Detail, and serves fresh cache across reload', async ({
    page,
  }) => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const endIso = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    let offersCallCount = 0;

    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>).__RECEIPT_MONITOR_PROXY_URL__ =
        'https://mock-lidl-proxy.test';
      (window as unknown as Record<string, unknown>).__RECEIPT_MONITOR_PROXY_KEY__ = 'test-key';
    });

    await page.route('https://mock-lidl-proxy.test/offers', async (route) => {
      offersCallCount += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          storeKey: 'RO0088',
          weeklyOfferCount: 1,
          couponCount: 2,
          diagnostics: [],
          fetchedAt: Date.now(),
          offers: [
            {
              id: 'offer:milk-1',
              source: 'weekly_offer',
              title: 'Lapte integral de vacă 3.5%',
              brand: 'PILOS',
              discountLabel: '-20%',
              discountPercent: 20,
              price: 5.49,
              oldPrice: 6.89,
              currency: 'lei',
              packaging: '1 L',
              productIds: ['20010011'],
              startDate: todayIso,
              endDate: endIso,
              imageUrl: null,
              isActivated: null,
              isCartWide: false,
            },
            {
              id: 'coupon:coffee-1',
              source: 'lidl_plus_coupon',
              title: 'Cafea boabe espresso 500g',
              brand: 'BELLAROM',
              discountLabel: '-15%',
              discountPercent: 15,
              price: null,
              oldPrice: null,
              currency: 'lei',
              packaging: null,
              productIds: ['20010055'],
              startDate: todayIso,
              endDate: endIso,
              imageUrl: null,
              isActivated: false,
              isCartWide: false,
            },
            {
              id: 'coupon:cart-20',
              source: 'lidl_plus_coupon',
              title: 'Reducere la un bon de cumpărături',
              brand: null,
              discountLabel: '20 LEI',
              discountPercent: null,
              price: null,
              oldPrice: null,
              currency: 'lei',
              packaging: null,
              productIds: [],
              startDate: todayIso,
              endDate: endIso,
              imageUrl: null,
              isActivated: true,
              isCartWide: true,
            },
          ],
        }),
      });
    });

    await page.goto('./');
    await page.getByTestId('load-sample-btn').click();
    await expect(page.getByTestId('pantry-dashboard')).toBeVisible();

    // Auto-check triggers automatically without clicking Refresh Deals
    await expect(page.getByTestId('pantry-deals-bar')).toBeVisible();
    await expect(page.getByTestId('filter-deals')).toBeVisible();
    expect(offersCallCount).toBe(1);

    const milkCard = page.getByTestId('product-card-ean:20010011');
    await expect(milkCard).toHaveClass(/card-has-deal/);
    await expect(milkCard.getByTestId('card-offer-badge')).toContainText(/-20% · 5\.49 lei/);

    // Filter Pantry by On Deal -> only matched staples remain visible
    await page.getByTestId('filter-deals').click();
    await expect(page.getByTestId('product-card-ean:20010011')).toBeVisible();
    await expect(page.getByTestId('product-card-ean:20010055')).toBeVisible();
    await expect(page.getByTestId('product-card-ean:20010044')).toBeHidden();

    // Open Coffee Product Detail -> shows Active Lidl Offers & Coupons panel + coupon activation notice
    await page.getByTestId('product-card-ean:20010055').click();
    await expect(page.getByTestId('product-active-offers')).toBeVisible();
    await expect(page.getByTestId('product-active-offers')).toContainText(/Lidl Plus Coupon · -15%/);
    await expect(page.getByTestId('product-active-offers')).toContainText(/Not activated yet/i);
    await page.getByTestId('close-product-detail-btn').click();

    // Switch to Shopping List -> due milk has deal badge, cart-wide voucher strip is shown inline,
    // and stocked coffee appears in "Stock Up — On Sale Now"
    await page.getByTestId('tab-shop').click();
    await expect(page.getByTestId('shopping-header-card')).toBeVisible();
    await expect(page.getByTestId('cart-vouchers-strip')).toContainText(/20 LEI/);
    await expect(page.getByTestId('shopping-row-ean:20010011')).toHaveClass(/card-has-deal/);
    await expect(
      page.getByTestId('shopping-row-ean:20010011').getByTestId('shop-offer-badge'),
    ).toContainText(/-20%/);
    await expect(page.getByTestId('stock-up-deals-section')).toBeVisible();
    await expect(page.getByTestId('stock-up-deal-ean:20010055')).toContainText(/Coupon -15%/);

    // Reload app -> fresh cached offers persist offline with ZERO redundant /offers fetches
    await page.reload();
    await expect(page.getByTestId('pantry-dashboard')).toBeVisible();
    await expect(page.getByTestId('filter-deals')).toBeVisible();
    await expect(page.getByTestId('product-card-ean:20010011')).toHaveClass(/card-has-deal/);
    expect(offersCallCount).toBe(1);

    // Manual Refresh Deals still force-refreshes on demand
    await page.getByTestId('pantry-refresh-deals-btn').click();
    await expect.poll(() => offersCallCount).toBe(2);
  });
});

