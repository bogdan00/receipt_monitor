/**
 * Pure Entity Patch Builders & Content-Addressed Fingerprint Helpers.
 *
 * Schema-evolution guardrail (ADR-03):
 * Every mutation spreads `...existing` so adding new optional fields to
 * `Receipt`, `TrackedProduct`, or `ProductAlias` never silently drops data
 * during metadata edits, re-imports, or alias merges.
 */

import type { ProductAlias, Receipt, TrackedProduct } from '../types/models';

/**
 * Computes an immutable content-addressed fingerprint for a receipt.
 * Keys strictly on immutable receipt content attributes (sourceId, purchasedAt,
 * totalAmount, storeName, and normalized item tuples) — NEVER mutable metadata
 * such as `updatedAt`, `notes`, or `createdAt`.
 */
export function computeReceiptContentHash(
  receipt: Pick<
    Receipt,
    'sourceId' | 'purchasedAt' | 'storeName' | 'totalAmount' | 'articlesCount' | 'items'
  >,
): string {
  const itemSig = receipt.items
    .map(
      (it) =>
        `${it.barcode ?? ''}|${it.rawName.trim().toLowerCase()}|${it.quantity}|${it.lineTotal.toFixed(2)}`,
    )
    .sort()
    .join(';');

  const payload = [
    receipt.sourceId ?? '',
    receipt.purchasedAt.slice(0, 19),
    receipt.storeName.trim().toLowerCase(),
    receipt.totalAmount.toFixed(2),
    String(receipt.articlesCount),
    itemSig,
  ].join('||');

  // Deterministic 64-bit FNV-1a dual-lane hex digest (fast, synchronous, zero crypto async overhead)
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < payload.length; i += 1) {
    const c = payload.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `rcpt_${p1}${p2}`;
}

/**
 * Merges a newly fetched/imported receipt with an existing persisted receipt
 * while preserving user-added metadata (`notes`, `createdAt`, extra fields).
 */
export function mergeReceiptPreservingMetadata(
  existing: Receipt,
  incoming: Receipt,
  now: number,
): Receipt {
  // Upgrade summary-only native receipt if incoming has itemized lines
  const upgradeItems = existing.isNativeOnlySummary && !incoming.isNativeOnlySummary && incoming.items.length > 0;
  return {
    ...existing,
    ...(upgradeItems
      ? {
          items: incoming.items,
          isNativeOnlySummary: false,
          source: incoming.source,
          contentHash: incoming.contentHash,
          totalDiscount: incoming.totalDiscount,
        }
      : {}),
    updatedAt: upgradeItems ? now : existing.updatedAt,
  };
}

export function patchReceiptNotes(
  existing: Receipt,
  notes: string | undefined,
  now: number,
): Receipt {
  return {
    ...existing,
    notes,
    updatedAt: now,
  };
}

export function patchTrackedProduct(
  existing: TrackedProduct,
  patch: Partial<Omit<TrackedProduct, 'productKey'>>,
  now: number,
): TrackedProduct {
  return {
    ...existing,
    ...patch,
    updatedAt: now,
  };
}

export function patchProductAlias(
  existing: ProductAlias,
  patch: Partial<Omit<ProductAlias, 'fromKey'>>,
): ProductAlias {
  return {
    ...existing,
    ...patch,
  };
}

export function createDefaultTrackedProduct(
  productKey: string,
  displayName: string,
  category: string,
  now: number,
): TrackedProduct {
  return {
    productKey,
    displayName,
    category,
    pinned: false,
    ignored: false,
    checkedOnShoppingList: false,
    updatedAt: now,
  };
}
