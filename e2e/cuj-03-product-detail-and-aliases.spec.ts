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

  test('auto-clusters similar items (Ardei Rosu + Ardei Capia -> Ardei), supports variant search, Keep Separate, and Settings toggle', async ({
    page,
  }) => {
    await page.goto('./');

    const dayMs = 86_400_000;
    const now = Date.now();
    const makeTicket = (id: string, daysAgo: number, name: string, ean: string) => ({
      id,
      date: new Date(now - daysAgo * dayMs).toISOString(),
      storeCode: 'Lidl RO',
      totalAmount: 9.99,
      itemsLine: [
        {
          name,
          codeInput: ean,
          quantity: '0,8',
          isWeight: true,
          currentUnitPrice: '12,49',
          originalAmount: '9,99',
        },
      ],
    });
    const payload = JSON.stringify([
      makeTicket('ARDEI-1', 14, 'ARDEI ROSU', '20077701'),
      makeTicket('ARDEI-2', 8, 'ARDEI CAPIA', '20077702'),
      makeTicket('ARDEI-3', 2, 'ARDEI ROSU', '20077701'),
      makeTicket('ARDEI-HOT', 3, 'ARDEI IUTE', '20077703'),
    ]);

    await page.getByTestId('tab-sync').click();
    await page.getByTestId('advanced-sync-toggle').click();
    await page.getByTestId('import-json-textarea').fill(payload);
    await page.getByTestId('import-json-btn').click();
    await expect(page.getByTestId('import-feedback')).toContainText(/Imported 4 new receipt/i);

    // Ardei Rosu + Ardei Capia auto-cluster into "Ardei" (3 buys, 2 variants); Ardei Iute stays separate!
    await page.getByTestId('tab-pantry').click();
    await expect(page.getByTestId('product-card-ean:20077701')).toContainText(/Ardei/i);
    await expect(page.getByTestId('product-card-ean:20077701')).toContainText(/3 buys/i);
    await expect(page.getByTestId('product-card-ean:20077701')).toContainText(/2 variants/i);
    await expect(page.getByTestId('product-card-ean:20077702')).toHaveCount(0);
    await expect(page.getByTestId('product-card-ean:20077703')).toBeVisible();

    // Searching by variant name ("capia") surfaces the merged Ardei card!
    await page.getByTestId('pantry-search-input').fill('capia');
    await expect(page.getByTestId('product-card-ean:20077701')).toBeVisible();
    await expect(page.getByTestId('product-card-ean:20077703')).toBeHidden();
    await page.getByTestId('pantry-search-input').fill('');

    // Open Ardei detail -> verify Auto-Grouped Similar Items list -> click Keep Separate on Ardei Capia
    await page.getByTestId('product-card-ean:20077701').click();
    await expect(page.getByTestId('auto-cluster-section')).toBeVisible();
    await expect(page.getByTestId('auto-cluster-variants-list')).toContainText(/Ardei Capia/i);
    await page.getByTestId('split-variant-ean:20077702').click();
    await expect(page.getByTestId('auto-cluster-section')).toHaveCount(0);
    await page.getByTestId('close-product-detail-btn').click();

    // Ardei Capia is now its own card and persists across reload!
    await expect(page.getByTestId('product-card-ean:20077702')).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('product-card-ean:20077702')).toBeVisible();
    await expect(page.getByTestId('product-card-ean:20077701')).toContainText(/2 buys/i);

    // Re-enable Auto-Grouping on Ardei Capia merges it back into Ardei immediately
    await page.getByTestId('product-card-ean:20077702').click();
    await expect(page.getByTestId('cluster-excluded-banner')).toBeVisible();
    await page.getByTestId('reenable-clustering-btn').click();
    await expect(page.getByTestId('product-card-ean:20077701')).toContainText(/3 buys/i);
    await expect(page.getByTestId('product-card-ean:20077702')).toHaveCount(0);

    // Disabling Smart Similar-Item Grouping in Settings separates them globally
    await page.getByTestId('tab-sync').click();
    await expect(page.getByTestId('settings-clustering-select')).toHaveValue('on');
    await page.getByTestId('settings-clustering-select').selectOption('off');
    await page.getByTestId('tab-pantry').click();
    await expect(page.getByTestId('product-card-ean:20077702')).toBeVisible();
  });
});

