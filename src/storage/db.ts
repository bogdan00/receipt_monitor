/**
 * IndexedDB Persistence Layer (`idb`) with Idempotent Upsert & Crash Recovery.
 *
 * Stores all receipts, tracked product overrides, alias merge maps, and sync
 * checkpoints locally on-device for instant offline-first operation.
 */

import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  BackupPayload,
  LidlOffer,
  LlmProductClassification,
  ProductAlias,
  Receipt,
  SyncCheckpoint,
  TrackedProduct,
} from '../types/models';
import { mergeReceiptPreservingMetadata } from '../domain/entityMutations';
import { isTransientSyncStatus } from '../utils/statusClassifier';

const DB_NAME = 'receipt_monitor_db';
const DB_VERSION = 3;
export const PRIMARY_SYNC_CHECKPOINT_ID = 'primary';

interface ReceiptMonitorSchema extends DBSchema {
  receipts: {
    key: string;
    value: Receipt;
    indexes: {
      'by-date': string;
      'by-hash': string;
    };
  };
  products: {
    key: string;
    value: TrackedProduct;
  };
  aliases: {
    key: string;
    value: ProductAlias;
  };
  syncMeta: {
    key: string;
    value: SyncCheckpoint;
  };
  llmCatalog: {
    key: string;
    value: LlmProductClassification;
  };
  offers: {
    key: string;
    value: LidlOffer;
  };
}

let dbPromise: Promise<IDBPDatabase<ReceiptMonitorSchema>> | null = null;

export function getDb(): Promise<IDBPDatabase<ReceiptMonitorSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<ReceiptMonitorSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('receipts')) {
          const store = db.createObjectStore('receipts', { keyPath: 'id' });
          store.createIndex('by-date', 'purchasedAt');
          store.createIndex('by-hash', 'contentHash');
        }
        if (!db.objectStoreNames.contains('products')) {
          db.createObjectStore('products', { keyPath: 'productKey' });
        }
        if (!db.objectStoreNames.contains('aliases')) {
          db.createObjectStore('aliases', { keyPath: 'fromKey' });
        }
        if (!db.objectStoreNames.contains('syncMeta')) {
          db.createObjectStore('syncMeta', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('llmCatalog')) {
          db.createObjectStore('llmCatalog', { keyPath: 'productKey' });
        }
        if (!db.objectStoreNames.contains('offers')) {
          db.createObjectStore('offers', { keyPath: 'id' });
        }
      },
    });
  }
  return dbPromise;
}

/**
 * Resets cached DB handle (used by unit tests between isolated test runs).
 */
export async function resetDbConnectionForTests(): Promise<void> {
  if (dbPromise) {
    const db = await dbPromise;
    db.close();
    dbPromise = null;
  }
}

export function createDefaultSyncCheckpoint(now: number = Date.now()): SyncCheckpoint {
  return {
    id: PRIMARY_SYNC_CHECKPOINT_ID,
    status: 'idle',
    nativeOnlyCount: 0,
    lastImportedCount: 0,
    updatedAt: now,
  };
}

/**
 * Idempotent startup boot recovery (ADR-03):
 * Transitions any persisted transient `'syncing'` checkpoint left behind by a
 * killed/suspended mobile browser tab back to `'partial_error'` (or `'idle'`)
 * before the first UI render/sync runs.
 */
export async function recoverInterruptedSyncs(
  now: number = Date.now(),
): Promise<SyncCheckpoint> {
  const db = await getDb();
  const existing = await db.get('syncMeta', PRIMARY_SYNC_CHECKPOINT_ID);
  if (!existing) {
    const initial = createDefaultSyncCheckpoint(now);
    await db.put('syncMeta', initial);
    return initial;
  }
  if (isTransientSyncStatus(existing.status)) {
    const recovered: SyncCheckpoint = {
      ...existing,
      status: 'partial_error',
      lastError:
        existing.lastError ??
        'Previous sync was interrupted before completing. Tap Sync to resume cleanly.',
      updatedAt: now,
    };
    await db.put('syncMeta', recovered);
    return recovered;
  }
  return existing;
}

export interface PersistedSnapshot {
  receipts: Receipt[];
  products: TrackedProduct[];
  aliases: ProductAlias[];
  llmCatalog: LlmProductClassification[];
  offers: LidlOffer[];
  syncCheckpoint: SyncCheckpoint;
}

export async function loadAllData(): Promise<PersistedSnapshot> {
  const db = await getDb();
  const tx = db.transaction(
    ['receipts', 'products', 'aliases', 'llmCatalog', 'offers', 'syncMeta'],
    'readonly',
  );
  const [receipts, products, aliases, llmCatalog, offers, syncMeta] = await Promise.all([
    tx.objectStore('receipts').getAll(),
    tx.objectStore('products').getAll(),
    tx.objectStore('aliases').getAll(),
    tx.objectStore('llmCatalog').getAll(),
    tx.objectStore('offers').getAll(),
    tx.objectStore('syncMeta').get(PRIMARY_SYNC_CHECKPOINT_ID),
  ]);
  await tx.done;

  receipts.sort((a, b) => b.purchasedAt.localeCompare(a.purchasedAt));
  return {
    receipts,
    products,
    aliases,
    llmCatalog,
    offers,
    syncCheckpoint: syncMeta ?? createDefaultSyncCheckpoint(),
  };
}

export interface UpsertReceiptsResult {
  addedCount: number;
  upgradedCount: number;
  skippedCount: number;
}

/**
 * Write-idempotent receipt upsert:
 * Deduplicates by `id` OR immutable `contentHash`, upgrading native-only
 * summaries when itemized lines arrive while preserving user `notes` and fields.
 */
export async function upsertReceipts(
  incoming: readonly Receipt[],
  now: number = Date.now(),
): Promise<UpsertReceiptsResult> {
  if (incoming.length === 0) {
    return { addedCount: 0, upgradedCount: 0, skippedCount: 0 };
  }

  const db = await getDb();
  const tx = db.transaction('receipts', 'readwrite');
  const store = tx.objectStore('receipts');
  const hashIndex = store.index('by-hash');

  let addedCount = 0;
  let upgradedCount = 0;
  let skippedCount = 0;

  for (const candidate of incoming) {
    const byId = await store.get(candidate.id);
    const existing = byId ?? (await hashIndex.get(candidate.contentHash));

    if (!existing) {
      await store.put(candidate);
      addedCount += 1;
      continue;
    }

    const merged = mergeReceiptPreservingMetadata(existing, candidate, now);
    if (merged.updatedAt !== existing.updatedAt) {
      await store.put(merged);
      upgradedCount += 1;
    } else {
      skippedCount += 1;
    }
  }

  await tx.done;
  return { addedCount, upgradedCount, skippedCount };
}

export async function saveReceipt(receipt: Receipt): Promise<void> {
  const db = await getDb();
  await db.put('receipts', receipt);
}

export async function deleteReceiptById(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('receipts', id);
}

export async function saveTrackedProduct(product: TrackedProduct): Promise<void> {
  const db = await getDb();
  await db.put('products', product);
}

export async function saveProductAlias(alias: ProductAlias): Promise<void> {
  const db = await getDb();
  await db.put('aliases', alias);
}

export async function deleteProductAlias(fromKey: string): Promise<void> {
  const db = await getDb();
  await db.delete('aliases', fromKey);
}

export async function saveSyncCheckpoint(checkpoint: SyncCheckpoint): Promise<void> {
  const db = await getDb();
  await db.put('syncMeta', checkpoint);
}

/**
 * Write-idempotent AI catalog cache upsert:
 * Skips unchanged entries so re-running classification or restoring backups
 * never issues redundant IndexedDB writes.
 */
export async function upsertLlmClassifications(
  incoming: readonly LlmProductClassification[],
): Promise<{ writtenCount: number; skippedCount: number }> {
  if (incoming.length === 0) {
    return { writtenCount: 0, skippedCount: 0 };
  }
  const db = await getDb();
  const tx = db.transaction('llmCatalog', 'readwrite');
  const store = tx.objectStore('llmCatalog');

  let writtenCount = 0;
  let skippedCount = 0;

  for (const entry of incoming) {
    const existing = await store.get(entry.productKey);
    const unchanged =
      existing !== undefined &&
      existing.sourceName === entry.sourceName &&
      existing.category === entry.category &&
      existing.stapleGroup === entry.stapleGroup &&
      existing.cleanName === entry.cleanName &&
      existing.model === entry.model &&
      existing.schemaVersion === entry.schemaVersion;

    if (unchanged) {
      skippedCount += 1;
      continue;
    }

    await store.put({ ...existing, ...entry });
    writtenCount += 1;
  }

  await tx.done;
  return { writtenCount, skippedCount };
}

export async function clearLlmClassifications(): Promise<void> {
  const db = await getDb();
  await db.clear('llmCatalog');
}

/**
 * Replaces the cached active Lidl offers & personal coupons snapshot atomically.
 */
export async function replaceOffersCache(offers: readonly LidlOffer[]): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('offers', 'readwrite');
  const store = tx.objectStore('offers');
  await store.clear();
  for (const offer of offers) {
    await store.put(offer);
  }
  await tx.done;
}

export async function clearAllData(): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(
    ['receipts', 'products', 'aliases', 'llmCatalog', 'offers', 'syncMeta'],
    'readwrite',
  );
  await Promise.all([
    tx.objectStore('receipts').clear(),
    tx.objectStore('products').clear(),
    tx.objectStore('aliases').clear(),
    tx.objectStore('llmCatalog').clear(),
    tx.objectStore('offers').clear(),
    tx.objectStore('syncMeta').clear(),
  ]);
  await tx.done;
}

export async function importBackupBundle(
  receipts: readonly Receipt[],
  products: readonly TrackedProduct[],
  aliases: readonly ProductAlias[],
  now: number = Date.now(),
  llmCatalog: readonly LlmProductClassification[] = [],
): Promise<UpsertReceiptsResult> {
  const receiptResult = await upsertReceipts(receipts, now);
  const db = await getDb();
  if (products.length > 0 || aliases.length > 0) {
    const tx = db.transaction(['products', 'aliases'], 'readwrite');
    for (const p of products) {
      await tx.objectStore('products').put(p);
    }
    for (const a of aliases) {
      await tx.objectStore('aliases').put(a);
    }
    await tx.done;
  }
  if (llmCatalog.length > 0) {
    await upsertLlmClassifications(llmCatalog);
  }
  return receiptResult;
}

export async function exportBackupPayload(
  now: number = Date.now(),
): Promise<BackupPayload> {
  const snapshot = await loadAllData();
  return {
    format: 'receipt-monitor-backup',
    version: 1,
    exportedAt: new Date(now).toISOString(),
    receipts: snapshot.receipts,
    products: snapshot.products,
    aliases: snapshot.aliases,
    llmCatalog: snapshot.llmCatalog,
  };
}
