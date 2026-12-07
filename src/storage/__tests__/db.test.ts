import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearAllData,
  deleteReceiptById,
  loadAllData,
  PRIMARY_SYNC_CHECKPOINT_ID,
  recoverInterruptedSyncs,
  saveSyncCheckpoint,
  upsertReceipts,
} from '../db';
import { parseLidlMlaTicket, parseLidlPlusTicket } from '../../domain/receiptParser';

describe('IndexedDB storage layer: write-idempotency, upgrade & crash recovery', () => {
  beforeEach(async () => {
    await clearAllData();
  });

  it('deduplicates re-imported receipts (0 duplicate writes) and upgrades NATIVE summaries with itemized lines', async () => {
    const now = 1_700_000_000_000;
    const nativeSummary = parseLidlMlaTicket(
      {
        id: 'RO-999',
        date: '2026-12-07T10:00:00Z',
        totalAmount: 13.38,
        articlesCount: 2,
        store: 'Lidl RO',
        isHtml: false,
      },
      { type: 0, ticket: { id: null, htmlPrintedReceipt: null } },
      now,
    );

    const first = await upsertReceipts([nativeSummary], now);
    expect(first).toEqual({ addedCount: 1, upgradedCount: 0, skippedCount: 0 });

    // Re-importing identical summary -> 0 writes (idempotent)
    const second = await upsertReceipts([nativeSummary], now + 1000);
    expect(second).toEqual({ addedCount: 0, upgradedCount: 0, skippedCount: 1 });

    // Upgrading with itemized Lidl Plus version -> upgrades in place with 0 duplicates
    const itemized = parseLidlPlusTicket(
      {
        id: 'RO-999',
        date: '2026-12-07T10:00:00Z',
        storeCode: 'Lidl RO',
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
      'lidl_plus_api',
      now + 2000,
    );

    const third = await upsertReceipts([itemized], now + 2000);
    expect(third).toEqual({ addedCount: 0, upgradedCount: 1, skippedCount: 0 });

    const snap = await loadAllData();
    expect(snap.receipts).toHaveLength(1);
    expect(snap.receipts[0].isNativeOnlySummary).toBe(false);
    expect(snap.receipts[0].items).toHaveLength(1);

    await deleteReceiptById(snap.receipts[0].id);
    expect((await loadAllData()).receipts).toHaveLength(0);
  });

  it('recovers stranded transient "syncing" checkpoints on startup boot cleanly', async () => {
    await saveSyncCheckpoint({
      id: PRIMARY_SYNC_CHECKPOINT_ID,
      status: 'syncing',
      nativeOnlyCount: 0,
      lastImportedCount: 2,
      updatedAt: 1000,
    });

    const recovered = await recoverInterruptedSyncs(2000);
    expect(recovered.status).toBe('partial_error');
    expect(recovered.lastError).toMatch(/interrupted/i);

    // Calling recoverInterruptedSyncs again is idempotent
    const again = await recoverInterruptedSyncs(3000);
    expect(again.status).toBe('partial_error');
  });
});
