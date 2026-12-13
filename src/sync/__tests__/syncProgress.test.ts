import { describe, expect, it } from 'vitest';
import {
  computeSyncProgressPercent,
  createInitialSyncProgress,
  estimateSyncPages,
  formatSyncProgressSummary,
} from '../syncProgress';

describe('syncProgress helpers', () => {
  it('starts indeterminate while connecting to batch 1', () => {
    const initial = createInitialSyncProgress();
    expect(initial.percent).toBeNull();
    expect(initial.estimatedPages).toBeNull();
    expect(formatSyncProgressSummary(initial)).toMatch(/Connecting/i);
  });

  it('computes bounded determinate progress across multi-page syncs and reaches 100% on completion', () => {
    const est10 = estimateSyncPages({
      completedPages: 1,
      batchReceiptCount: 25,
      totalCount: 619,
      hasMore: true,
      maxPages: 10,
    });
    expect(est10).toBe(10);

    const p1 = computeSyncProgressPercent({ completedPages: 1, estimatedPages: est10, hasMore: true });
    const p5 = computeSyncProgressPercent({ completedPages: 5, estimatedPages: est10, hasMore: true });
    const pDone = computeSyncProgressPercent({ completedPages: 10, estimatedPages: est10, hasMore: false });

    expect(p1).toBe(10);
    expect(p5).toBe(50);
    expect(pDone).toBe(100);

    const label = formatSyncProgressSummary({
      phase: 'fetching',
      currentPage: 3,
      completedPages: 2,
      estimatedPages: 10,
      importedReceipts: 50,
      percent: 20,
    });
    expect(label).toBe('Batch 3 of 10 • 50 receipts synced');
  });

  it('caps in-flight percentage at 96% when hasMore is true and reaches 100% on single-page syncs', () => {
    expect(
      computeSyncProgressPercent({ completedPages: 10, estimatedPages: 10, hasMore: true }),
    ).toBe(96);
    expect(
      estimateSyncPages({
        completedPages: 1,
        batchReceiptCount: 8,
        totalCount: 8,
        hasMore: false,
        maxPages: 10,
      }),
    ).toBe(1);
    expect(
      computeSyncProgressPercent({ completedPages: 1, estimatedPages: 1, hasMore: false }),
    ).toBe(100);
  });
});
