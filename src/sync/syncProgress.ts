/**
 * Pure multi-batch sync progress tracker helpers (CUJ-02).
 *
 * Computes bounded [0, 100] determinate progress once page 1 returns totalCount,
 * and stays indeterminate (`percent: null`) while connecting to the first batch.
 */

export interface SyncProgressState {
  phase: 'connecting' | 'fetching' | 'saving';
  currentPage: number;
  completedPages: number;
  estimatedPages: number | null;
  importedReceipts: number;
  /** Determinate integer in [0, 100], or null while indeterminate */
  percent: number | null;
}

export function createInitialSyncProgress(): SyncProgressState {
  return {
    phase: 'connecting',
    currentPage: 1,
    completedPages: 0,
    estimatedPages: null,
    importedReceipts: 0,
    percent: null,
  };
}

export function estimateSyncPages(params: {
  completedPages: number;
  batchReceiptCount: number;
  totalCount: number;
  hasMore: boolean;
  maxPages: number;
}): number {
  const safeMax = Math.max(1, Math.round(params.maxPages));
  const safeCompleted = Math.max(1, Math.round(params.completedPages));
  if (!params.hasMore) {
    return Math.min(safeMax, safeCompleted);
  }
  const pageSize = params.batchReceiptCount > 0 ? params.batchReceiptCount : 25;
  const fromTotal =
    params.totalCount > 0 ? Math.ceil(params.totalCount / pageSize) : safeCompleted + 1;
  const clamped = Math.max(safeCompleted + 1, fromTotal);
  return Math.min(safeMax, clamped);
}

export function computeSyncProgressPercent(params: {
  completedPages: number;
  estimatedPages: number | null;
  hasMore: boolean;
}): number | null {
  if (!params.hasMore) return 100;
  if (params.estimatedPages === null || params.estimatedPages <= 0) return null;
  const raw = Math.round((params.completedPages / params.estimatedPages) * 100);
  // Keep in-flight bar strictly below 100% until final batch finishes
  return Math.max(5, Math.min(96, raw));
}

export function formatSyncProgressSummary(progress: SyncProgressState): string {
  if (progress.phase === 'connecting' || progress.estimatedPages === null) {
    return 'Connecting to Lidl Plus…';
  }
  const receiptLabel =
    progress.importedReceipts === 1
      ? '1 receipt synced'
      : `${progress.importedReceipts} receipts synced`;
  if (progress.percent === 100) {
    return `Finalizing • ${receiptLabel}`;
  }
  return `Batch ${progress.currentPage} of ${progress.estimatedPages} • ${receiptLabel}`;
}
