import { describe, expect, it } from 'vitest';
import type { ProductAlias, Receipt, TrackedProduct } from '../../types/models';
import { computePantryForecasts } from '../forecast';
import { resolveCanonicalKey } from '../normalization';
import { parseLidlPlusTicket } from '../receiptParser';

const DAY_MS = 86_400_000;
const NOW_MS = Date.parse('2026-12-07T12:00:00Z');

function makeMilkReceipt(id: string, daysAgo: number, qty: number, ean = '20010011', name = 'PILOS LAPTE 3.5% 1L'): Receipt {
  return parseLidlPlusTicket(
    {
      id,
      date: new Date(NOW_MS - daysAgo * DAY_MS).toISOString(),
      storeCode: 'Lidl RO',
      totalAmount: qty * 6.69,
      itemsLine: [
        {
          name,
          codeInput: ean,
          quantity: qty,
          isWeight: false,
          currentUnitPrice: 6.69,
          originalAmount: qty * 6.69,
        },
      ],
    },
    'lidl_plus_api',
    NOW_MS,
  );
}

describe('Pantry Depletion Forecasting Engine', () => {
  it('forecasts milk runout proportionally to pack quantity purchased', () => {
    // Household drinks 0.5 L/day (buys 2L every 4 days).
    // Most recent buy was 2 days ago: 2L -> 1L remaining -> 2 days left.
    const receipts = [
      makeMilkReceipt('R1', 14, 2),
      makeMilkReceipt('R2', 10, 2),
      makeMilkReceipt('R3', 6, 2),
      makeMilkReceipt('R4', 2, 2),
    ];

    const forecasts = computePantryForecasts(receipts, [], [], { nowMs: NOW_MS, horizonDays: 5 });
    expect(forecasts).toHaveLength(1);
    const milk = forecasts[0];
    expect(milk.dailyRate).toBeCloseTo(0.5, 2);
    expect(milk.estimatedRemaining).toBeCloseTo(1.0, 1);
    expect(milk.daysRemaining).toBeCloseTo(2.0, 1);
    expect(milk.urgency).toBe('out_soon');
    expect(milk.confidence).toBe('high');

    // Buying 4L instead of 2L on the latest trip doubles remaining runway (6 days left -> stocked)
    const receiptsDoublePack = [
      makeMilkReceipt('R1', 14, 2),
      makeMilkReceipt('R2', 10, 2),
      makeMilkReceipt('R3', 6, 2),
      makeMilkReceipt('R4', 2, 4),
    ];
    const milkDouble = computePantryForecasts(receiptsDoublePack, [], [], { nowMs: NOW_MS, horizonDays: 5 })[0];
    expect(milkDouble.estimatedRemaining).toBeCloseTo(3.0, 1);
    expect(milkDouble.daysRemaining).toBeCloseTo(6.0, 1);
    expect(milkDouble.urgency).toBe('stocked');
  });

  it('merges two distinct milk barcodes via ProductAlias into a unified depletion timeline', () => {
    const receipts = [
      makeMilkReceipt('R1', 12, 2, '20010011', 'PILOS LAPTE 3.5% 1L'),
      makeMilkReceipt('R2', 8, 2, '20010099', 'LAPTE BIO 3.5% 1L'),
      makeMilkReceipt('R3', 4, 2, '20010011', 'PILOS LAPTE 3.5% 1L'),
    ];
    const aliases: ProductAlias[] = [
      { fromKey: 'ean:20010099', intoKey: 'ean:20010011', mergedAt: NOW_MS },
    ];

    const forecasts = computePantryForecasts(receipts, [], aliases, { nowMs: NOW_MS, horizonDays: 5 });
    expect(forecasts).toHaveLength(1);
    expect(forecasts[0].purchaseCount).toBe(3);
    expect(forecasts[0].dailyRate).toBeCloseTo(0.5, 2);
    expect(forecasts[0].daysRemaining).toBeCloseTo(0, 1);
    expect(forecasts[0].urgency).toBe('overdue');
  });

  it('handles cyclic aliases safely without infinite loops', () => {
    const cyclic: ProductAlias[] = [
      { fromKey: 'a', intoKey: 'b', mergedAt: 1 },
      { fromKey: 'b', intoKey: 'a', mergedAt: 2 },
    ];
    expect(() => resolveCanonicalKey('a', cyclic)).not.toThrow();
  });

  it('honors Mark Out Now and manual remaining overrides as newest anchor', () => {
    const receipts = [makeMilkReceipt('R1', 10, 2), makeMilkReceipt('R2', 5, 2), makeMilkReceipt('R3', 1, 2)];
    const tracked: TrackedProduct[] = [
      {
        productKey: 'ean:20010011',
        displayName: 'Lapte Pilos 3.5%',
        pinned: true,
        ignored: false,
        checkedOnShoppingList: false,
        markedOutAt: NOW_MS - 1000,
        updatedAt: NOW_MS - 1000,
      },
    ];
    const f = computePantryForecasts(receipts, tracked, [], { nowMs: NOW_MS })[0];
    expect(f.estimatedRemaining).toBe(0);
    expect(f.daysRemaining).toBe(0);
    expect(f.urgency).toBe('overdue');
    expect(f.hasManualOverride).toBe(true);
  });

  it('classifies single-purchase items cleanly as insufficient_data', () => {
    const f = computePantryForecasts([makeMilkReceipt('R1', 2, 1)], [], [], { nowMs: NOW_MS })[0];
    expect(f.urgency).toBe('insufficient_data');
    expect(f.daysRemaining).toBeNull();
    expect(f.predictedRunoutDate).toBeNull();
  });

  it('sorts overdue staples by overdue days ascending and caps active overdue items at max cutoffDays (default 90d)', () => {
    // Milk: bought every 5d, last bought 7d ago -> 2d overdue (should appear FIRST!)
    const milkReceipts = [
      makeMilkReceipt('M1', 17, 1, '20090010', 'LAPTE ZILNIC 1L'),
      makeMilkReceipt('M2', 12, 1, '20090010', 'LAPTE ZILNIC 1L'),
      makeMilkReceipt('M3', 7, 1, '20090010', 'LAPTE ZILNIC 1L'),
    ];
    // Olive oil: bought every 45d, last bought 100d ago -> 55d overdue (<= 90d -> stays overdue, sorted SECOND)
    const oliveOilReceipts = [
      makeMilkReceipt('O1', 190, 1, '20090002', 'ULEI MASLINE 1L'),
      makeMilkReceipt('O2', 145, 1, '20090002', 'ULEI MASLINE 1L'),
      makeMilkReceipt('O3', 100, 1, '20090002', 'ULEI MASLINE 1L'),
    ];
    // Summer strawberries: bought every 7d, last bought 130d ago -> 123d overdue (> 90d -> inactive!)
    const seasonalReceipts = [
      makeMilkReceipt('S1', 144, 1, '20090001', 'CAPSUNI PROASPETE 500G'),
      makeMilkReceipt('S2', 137, 1, '20090001', 'CAPSUNI PROASPETE 500G'),
      makeMilkReceipt('S3', 130, 1, '20090001', 'CAPSUNI PROASPETE 500G'),
    ];
    const allReceipts = [...seasonalReceipts, ...oliveOilReceipts, ...milkReceipts];

    // Default 90d max overdue limit:
    // - Milk (2d overdue) comes BEFORE Olive oil (55d overdue) [overdue ascending!]
    // - Strawberries (123d overdue > 90d) moves to inactive
    const defaultRun = computePantryForecasts(allReceipts, [], [], {
      nowMs: NOW_MS,
      horizonDays: 5,
      inactiveCutoffDays: 90,
    });
    const overdueKeys = defaultRun.filter((f) => f.urgency === 'overdue').map((f) => f.productKey);
    expect(overdueKeys).toEqual(['ean:20090010', 'ean:20090002']);
    expect(defaultRun.find((f) => f.productKey === 'ean:20090001')?.urgency).toBe('inactive');

    // Tightening max overdue to 30d also hides 55d-overdue olive oil, leaving only 2d-overdue milk
    const thirtyDayCap = computePantryForecasts(allReceipts, [], [], {
      nowMs: NOW_MS,
      horizonDays: 5,
      inactiveCutoffDays: 30,
    });
    expect(thirtyDayCap.filter((f) => f.urgency === 'overdue').map((f) => f.productKey)).toEqual([
      'ean:20090010',
    ]);
    expect(thirtyDayCap.find((f) => f.productKey === 'ean:20090002')?.urgency).toBe('inactive');

    // Raising limit to 180d keeps strawberries active (123d <= 180d), sorted 3rd (2d < 55d < 123d)
    const longerCutoff = computePantryForecasts(allReceipts, [], [], {
      nowMs: NOW_MS,
      horizonDays: 5,
      inactiveCutoffDays: 180,
    });
    expect(longerCutoff.filter((f) => f.urgency === 'overdue').map((f) => f.productKey)).toEqual([
      'ean:20090010',
      'ean:20090002',
      'ean:20090001',
    ]);

    // Disabling limit (0) keeps everything overdue in ascending overdue order
    const disabledCutoff = computePantryForecasts(allReceipts, [], [], {
      nowMs: NOW_MS,
      horizonDays: 5,
      inactiveCutoffDays: 0,
    });
    expect(disabledCutoff.find((f) => f.productKey === 'ean:20090001')?.urgency).toBe('overdue');

    // Pinning an inactive staple restores it to active overdue even with 30d cap
    const pinnedTracked: TrackedProduct[] = [
      {
        productKey: 'ean:20090001',
        displayName: 'Capsuni Proaspete 500G',
        pinned: true,
        ignored: false,
        checkedOnShoppingList: false,
        updatedAt: NOW_MS,
      },
    ];
    const withPin = computePantryForecasts(allReceipts, pinnedTracked, [], {
      nowMs: NOW_MS,
      horizonDays: 5,
      inactiveCutoffDays: 30,
    });
    expect(withPin.find((f) => f.productKey === 'ean:20090001')?.urgency).toBe('overdue');
  });
});
