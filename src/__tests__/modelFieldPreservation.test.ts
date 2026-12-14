/**
 * Compile-Time-Enforced Cross-Feature Model Field-Preservation & Cache-Invariance Sentinels.
 *
 * Adding ANY new optional field to `Receipt`, `TrackedProduct`, or `ProductAlias`
 * in `src/types/models.ts` immediately fails `npm run typecheck` on `Required<Entity>`
 * below until the field is added here and proven to survive every lifecycle transition.
 */

import { describe, expect, it } from 'vitest';
import type {
  LidlOffer,
  LlmProductClassification,
  ProductAlias,
  Receipt,
  TrackedProduct,
} from '../types/models';
import {
  computeReceiptContentHash,
  mergeReceiptPreservingMetadata,
  patchProductAlias,
  patchReceiptNotes,
  patchTrackedProduct,
} from '../domain/entityMutations';

function makeFullSentinelReceipt(overrides: Partial<Receipt> = {}): Required<Receipt> {
  const items = [
    {
      id: 'line-0',
      rawName: 'PILOS LAPTE 3.5% 1L',
      displayName: 'Pilos Lapte 3.5% 1L',
      productKey: 'ean:20010011',
      barcode: '20010011',
      quantity: 2,
      isWeight: false,
      packSize: 1,
      unit: 'L' as const,
      unitPrice: 6.69,
      lineTotal: 13.38,
      discount: 0,
    },
  ];
  const base: Required<Receipt> = {
    id: 'lidl-sentinel-1',
    sourceId: 'sentinel-1',
    contentHash: computeReceiptContentHash({
      sourceId: 'sentinel-1',
      purchasedAt: '2026-12-07T10:00:00.000Z',
      storeName: 'Lidl Sentinel',
      totalAmount: 13.38,
      articlesCount: 1,
      items,
    }),
    purchasedAt: '2026-12-07T10:00:00.000Z',
    storeName: 'Lidl Sentinel',
    currency: 'RON',
    totalAmount: 13.38,
    totalDiscount: 1.5,
    articlesCount: 1,
    items,
    isNativeOnlySummary: false,
    source: 'lidl_plus_api',
    notes: 'Sentinel note',
    createdAt: 1000,
    updatedAt: 2000,
  };
  return { ...base, ...overrides };
}

function makeFullSentinelTrackedProduct(
  overrides: Partial<TrackedProduct> = {},
): Required<TrackedProduct> {
  const base: Required<TrackedProduct> = {
    productKey: 'ean:20010011',
    displayName: 'Pilos Lapte 3.5% 1L',
    category: 'Dairy',
    pinned: true,
    ignored: false,
    checkedOnShoppingList: true,
    manualRemainingQty: 1.5,
    manualRemainingUpdatedAt: 1500,
    markedOutAt: 1200,
    customCadenceDays: 4,
    excludeFromClustering: false,
    notes: 'Prefer 3.5% fat',
    updatedAt: 2000,
  };
  return { ...base, ...overrides };
}

function makeFullSentinelAlias(overrides: Partial<ProductAlias> = {}): Required<ProductAlias> {
  const base: Required<ProductAlias> = {
    fromKey: 'ean:20010099',
    intoKey: 'ean:20010011',
    mergedAt: 1500,
    note: 'Same milk staple',
  };
  return { ...base, ...overrides };
}

function makeFullSentinelLlmClassification(
  overrides: Partial<LlmProductClassification> = {},
): Required<LlmProductClassification> {
  const base: Required<LlmProductClassification> = {
    productKey: 'ean:20010011',
    sourceName: 'PILOS LAPTE 3.5% 1L',
    category: 'Dairy',
    stapleGroup: 'Lapte',
    cleanName: 'Pilos Lapte 3.5% 1L',
    model: 'gemini-3.5-flash-lite',
    schemaVersion: 1,
    classifiedAt: 2000,
  };
  return { ...base, ...overrides };
}

function makeFullSentinelLidlOffer(overrides: Partial<LidlOffer> = {}): Required<LidlOffer> {
  const base: Required<LidlOffer> = {
    id: 'offer:1234',
    source: 'weekly_offer',
    title: 'Lapte integral de vacă 3.5% 1L',
    brand: 'PILOS',
    discountLabel: '-20%',
    discountPercent: 20,
    price: 5.49,
    oldPrice: 6.89,
    currency: 'lei',
    packaging: '1 L',
    productIds: ['20010011'],
    startDate: '2026-12-14',
    endDate: '2026-12-20',
    imageUrl: 'https://imgproxy.lidlplus.com/milk.png',
    isActivated: null,
    isCartWide: false,
    fetchedAt: 2000,
  };
  return { ...base, ...overrides };
}

describe('Cross-feature model field preservation & cache-key invariance', () => {
  it('preserves every non-edited Receipt field across notes edits and re-sync merges', () => {
    const original = makeFullSentinelReceipt();
    const edited = patchReceiptNotes(original, 'Updated note', 5000);

    for (const key of Object.keys(original) as Array<keyof Receipt>) {
      if (key === 'notes' || key === 'updatedAt') continue;
      expect(edited[key], `patchReceiptNotes altered Receipt.${String(key)}`).toEqual(
        original[key],
      );
    }

    // Cache-key invariance: editing mutable metadata (notes / updatedAt) MUST NOT alter contentHash
    expect(computeReceiptContentHash(edited)).toBe(computeReceiptContentHash(original));

    // Re-importing the same receipt preserves user notes and createdAt
    const reimported = makeFullSentinelReceipt({ notes: undefined, createdAt: 9999, updatedAt: 9999 });
    const merged = mergeReceiptPreservingMetadata(edited, reimported, 10_000);
    expect(merged.notes).toBe('Updated note');
    expect(merged.createdAt).toBe(1000);
  });

  it('preserves every non-edited TrackedProduct field across pin/ignore/override patches', () => {
    const original = makeFullSentinelTrackedProduct();
    const edited = patchTrackedProduct(original, { pinned: false }, 6000);

    for (const key of Object.keys(original) as Array<keyof TrackedProduct>) {
      if (key === 'pinned' || key === 'updatedAt') continue;
      expect(
        edited[key],
        `patchTrackedProduct silently dropped TrackedProduct.${String(key)}`,
      ).toEqual(original[key]);
    }
    expect(edited.pinned).toBe(false);
    expect(edited.customCadenceDays).toBe(4);
  });

  it('preserves every non-edited ProductAlias field across alias metadata updates', () => {
    const original = makeFullSentinelAlias();
    const edited = patchProductAlias(original, { note: 'Updated reason' });

    for (const key of Object.keys(original) as Array<keyof ProductAlias>) {
      if (key === 'note') continue;
      expect(edited[key], `patchProductAlias dropped ProductAlias.${String(key)}`).toEqual(
        original[key],
      );
    }
  });

  it('enforces Required<LlmProductClassification> sentinel completeness across spreads', () => {
    const original = makeFullSentinelLlmClassification();
    const updated: LlmProductClassification = { ...original, classifiedAt: 9000 };
    for (const key of Object.keys(original) as Array<keyof LlmProductClassification>) {
      if (key === 'classifiedAt') continue;
      expect(updated[key]).toEqual(original[key]);
    }
    expect(updated.classifiedAt).toBe(9000);
  });

  it('enforces Required<LidlOffer> sentinel completeness across spreads', () => {
    const original = makeFullSentinelLidlOffer();
    const updated: LidlOffer = { ...original, fetchedAt: 9500 };
    for (const key of Object.keys(original) as Array<keyof LidlOffer>) {
      if (key === 'fetchedAt') continue;
      expect(updated[key]).toEqual(original[key]);
    }
    expect(updated.fetchedAt).toBe(9500);
  });
});
