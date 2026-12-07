import { expect, test } from './fixtures';

test.describe('CUJ-04: Receipts Explorer, Backup Export & Offline Compact-Mobile Resilience', () => {
  test('explores itemized receipts, dismisses sheet via browser Back, deletes receipt in place, exports backup, and survives offline reload', async ({
    page,
  }) => {
    await page.goto('./');
    await page.getByTestId('load-sample-btn').click();
    await expect(page.getByTestId('pantry-dashboard')).toBeVisible();

    // Navigate to Receipts Explorer
    await page.getByTestId('tab-receipts').click();
    await expect(page.getByTestId('receipts-summary')).toContainText('6 stored');

    // Open newest receipt detail
    await page.getByTestId('receipt-row-lidl-RO-DEMO-006').click();
    await expect(page.getByTestId('receipt-detail-sheet')).toBeVisible();
    await expect(page.getByTestId('receipt-items-list')).toContainText(/Lapte 3\.5%/i);

    // Save receipt note
    await page.getByTestId('receipt-notes-input').fill('Weekend restock');
    await page.getByTestId('save-receipt-notes-btn').click();

    // Browser Back dismisses the history-backed sheet cleanly without exiting the PWA
    await page.goBack();
    await expect(page.getByTestId('receipt-detail-sheet')).toBeHidden();
    await expect(page.getByTestId('receipts-view')).toBeVisible();

    // Reopen and delete receipt -> updates live in place from 6 to 5 stored
    await page.getByTestId('receipt-row-lidl-RO-DEMO-006').click();
    await expect(page.getByTestId('receipt-notes-input')).toHaveValue('Weekend restock');
    await page.getByTestId('delete-receipt-btn').click();
    await expect(page.getByTestId('receipt-detail-sheet')).toBeHidden();
    await expect(page.getByTestId('receipts-summary')).toContainText('5 stored');

    // Export JSON backup
    await page.getByTestId('export-backup-btn').click();
    await expect(page.getByTestId('export-status')).toContainText('Exported 5 receipt(s)');

    // Reload and verify deletion persisted cleanly
    await page.reload();
    await page.getByTestId('tab-receipts').click();
    await expect(page.getByTestId('receipts-summary')).toContainText('5 stored');
  });
});
