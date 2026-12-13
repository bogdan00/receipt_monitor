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

    // Switch to Smart Shopping List and adjust shopping horizon
    await page.getByTestId('tab-shop').click();
    await expect(page.getByTestId('shopping-list-view')).toBeVisible();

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

  test('sorts overdue staples ascending, caps overdue at configurable limit (default 90d), persists across reload, and restores via Pin', async ({
    page,
  }) => {
    await page.goto('./');

    // Import 3 recurring staples:
    // - Freshly overdue milk (bought 12d & 7d ago -> 2d overdue -> FIRST)
    // - Older overdue bread (bought 45d & 40d ago -> 35d overdue -> SECOND)
    // - Seasonal strawberries (bought 140d & 133d ago -> 126d overdue > 90d -> INACTIVE)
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
    ]);

    await page.getByTestId('tab-sync').click();
    await page.getByTestId('advanced-sync-toggle').click();
    await page.getByTestId('import-json-textarea').fill(seasonalJson);
    await page.getByTestId('import-json-btn').click();
    await expect(page.getByTestId('import-feedback')).toContainText(/Imported 6 new receipt/i);

    // Default 90d cutoff: milk (2d overdue) appears BEFORE bread (35d overdue); strawberries (126d overdue) hidden!
    await page.getByTestId('tab-shop').click();
    await expect(page.getByTestId('inactive-cutoff-select')).toHaveValue('90');
    await expect(page.getByTestId('shopping-row-ean:20099901')).toHaveCount(0);
    await expect(page.getByTestId('shopping-inactive-note')).toContainText(/1 older or seasonal/i);

    const shopRowIds = await page
      .locator('[data-testid^="shopping-row-"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
    expect(shopRowIds).toEqual(['shopping-row-ean:20099903', 'shopping-row-ean:20099902']);

    // Live in-place switch to "No limit (0)" brings strawberries straight onto Shopping List at the bottom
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

    // Switch to 30 days: hides both 35d bread and 126d strawberries, leaving only 2d milk; persists across reload
    await page.getByTestId('inactive-cutoff-select').selectOption('30');
    await expect(page.getByTestId('shopping-row-ean:20099901')).toHaveCount(0);
    await expect(page.getByTestId('shopping-row-ean:20099902')).toHaveCount(0);
    await expect(page.getByTestId('shopping-row-ean:20099903')).toBeVisible();

    await page.reload();
    await page.getByTestId('tab-shop').click();
    await expect(page.getByTestId('inactive-cutoff-select')).toHaveValue('30');
    await expect(page.getByTestId('shopping-row-ean:20099901')).toHaveCount(0);

    // Pantry Inactive chip shows the hidden staples; pinning strawberries restores it to active alerts immediately
    await page.getByTestId('tab-pantry').click();
    await expect(page.getByTestId('product-card-ean:20099901')).toHaveCount(0);
    await page.getByTestId('filter-inactive').click();
    await expect(page.getByTestId('product-card-ean:20099901')).toBeVisible();
    await page.getByTestId('product-card-ean:20099901').click();
    await expect(page.getByTestId('detail-inactive-banner')).toBeVisible();
    await page.getByTestId('toggle-pin-btn').click();
    await page.getByTestId('close-product-detail-btn').click();

    await page.getByTestId('tab-shop').click();
    await expect(page.getByTestId('shopping-row-ean:20099901')).toBeVisible();
  });
});
