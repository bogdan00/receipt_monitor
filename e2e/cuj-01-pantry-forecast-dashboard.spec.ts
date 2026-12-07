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
});
