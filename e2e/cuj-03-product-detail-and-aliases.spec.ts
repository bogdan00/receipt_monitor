import { expect, test } from './fixtures';

test.describe('CUJ-03: Product Detail, Stock Overrides & Alias Merging', () => {
  test('marks staple out now, merges two milk SKUs into one forecast, ignores staples, and persists across reload', async ({
    page,
  }) => {
    await page.goto('./');
    await page.getByTestId('load-sample-btn').click();
    await expect(page.getByTestId('product-card-ean:20010011')).toBeVisible();

    // Open Milk detail sheet
    await page.getByTestId('product-card-ean:20010011').click();
    await expect(page.getByTestId('product-detail-sheet')).toBeVisible();
    await expect(page.getByTestId('product-detail-title')).toContainText(/Lapte 3\.5%/i);

    // Merge "Lapte Bio 3.5% 1L" (ean:20010099) into "Pilos Lapte 3.5% 1L" (ean:20010011)
    await page.getByTestId('merge-alias-select').selectOption('ean:20010099');
    await page.getByTestId('merge-alias-btn').click();
    await expect(page.getByTestId('merged-aliases-list')).toContainText('ean:20010099');

    // Mark Out Now -> remaining becomes 0 L and urgency becomes Likely Out / Overdue immediately
    await page.getByTestId('mark-out-now-btn').click();
    await expect(page.getByTestId('detail-remaining')).toContainText('0 L');
    await expect(page.getByTestId('detail-urgency-pill')).toContainText(/Likely Out/i);

    // Close detail sheet via button
    await page.getByTestId('close-product-detail-btn').click();
    await expect(page.getByTestId('product-detail-sheet')).toBeHidden();

    // Lapte Bio card is now merged (no longer separate) and milk shows 6 buys total (5 + 1)
    await expect(page.getByTestId('product-card-ean:20010099')).toHaveCount(0);
    await expect(page.getByTestId('product-card-ean:20010011')).toContainText(/6 buys/i);

    // Ignore Bananas from alerts
    await page.getByTestId('product-card-ean:20010066').click();
    await page.getByTestId('toggle-ignore-btn').click();
    await page.getByTestId('close-product-detail-btn').click();
    await expect(page.getByTestId('product-card-ean:20010066')).toHaveCount(0);

    // Show ignored reveals it again
    await page.getByTestId('toggle-show-ignored').click();
    await expect(page.getByTestId('product-card-ean:20010066')).toBeVisible();

    // Reload and verify alias merge + Mark Out Now persisted
    await page.reload();
    await expect(page.getByTestId('product-card-ean:20010099')).toHaveCount(0);
    await expect(page.getByTestId('product-card-ean:20010011')).toContainText(/6 buys/i);
    await expect(page.getByTestId('product-card-ean:20010011')).toContainText(/Out today/i);
  });
});
