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

  test('hides seasonal/inactive staples by configurable cutoff, updates live in place, persists across reload, and restores via Pin', async ({
    page,
  }) => {
    await page.goto('./');

    // Import two older seasonal strawberry receipts (140d & 133d ago) via Advanced JSON import
    const dayMs = 86_400_000;
    const now = Date.now();
    const seasonalJson = JSON.stringify([
      {
        id: 'SEASONAL-1',
        date: new Date(now - 140 * dayMs).toISOString(),
        storeCode: 'Lidl RO',
        totalAmount: 14.99,
        itemsLine: [
          {
            name: 'CAPSUNI PROASPETE 500G',
            codeInput: '20099901',
            quantity: '1',
            isWeight: false,
            currentUnitPrice: '14,99',
            originalAmount: '14,99',
          },
        ],
      },
      {
        id: 'SEASONAL-2',
        date: new Date(now - 133 * dayMs).toISOString(),
        storeCode: 'Lidl RO',
        totalAmount: 14.99,
        itemsLine: [
          {
            name: 'CAPSUNI PROASPETE 500G',
            codeInput: '20099901',
            quantity: '1',
            isWeight: false,
            currentUnitPrice: '14,99',
            originalAmount: '14,99',
          },
        ],
      },
    ]);

    await page.getByTestId('tab-sync').click();
    await page.getByTestId('advanced-sync-toggle').click();
    await page.getByTestId('import-json-textarea').fill(seasonalJson);
    await page.getByTestId('import-json-btn').click();
    await expect(page.getByTestId('import-feedback')).toContainText(/Imported 2 new receipt/i);

    // Default 90d cutoff: seasonal strawberries are hidden from Shopping List and Pantry All
    await page.getByTestId('tab-shop').click();
    await expect(page.getByTestId('inactive-cutoff-select')).toHaveValue('90');
    await expect(page.getByTestId('shopping-row-ean:20099901')).toHaveCount(0);
    await expect(page.getByTestId('shopping-inactive-note')).toContainText(/1 older or seasonal/i);

    // Live in-place switch to "Never hide (0)" brings strawberries straight onto Shopping List
    await page.getByTestId('inactive-cutoff-select').selectOption('0');
    await expect(page.getByTestId('shopping-row-ean:20099901')).toBeVisible();

    // Switch to 60 days, verify live hide AND persistence across reload
    await page.getByTestId('inactive-cutoff-select').selectOption('60');
    await expect(page.getByTestId('shopping-row-ean:20099901')).toHaveCount(0);

    await page.reload();
    await page.getByTestId('tab-shop').click();
    await expect(page.getByTestId('inactive-cutoff-select')).toHaveValue('60');
    await expect(page.getByTestId('shopping-row-ean:20099901')).toHaveCount(0);

    // Pantry Inactive chip shows the seasonal staple; pinning restores it to active alerts immediately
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
