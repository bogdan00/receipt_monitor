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

  it('ages long-unpurchased recurring staples into inactive according to configurable cutoff, respecting 4x interval floor and overrides', () => {
    // Summer strawberries bought every 7 days, last bought 130 days ago (4 * 7 = 28d < 90d cutoff -> inactive at 90d)
    const seasonalReceipts = [
      makeMilkReceipt('S1', 144, 1, '20090001', 'CAPSUNI PROASPETE 500G'),
      makeMilkReceipt('S2', 137, 1, '20090001', 'CAPSUNI PROASPETE 500G'),
      makeMilkReceipt('S3', 130, 1, '20090001', 'CAPSUNI PROASPETE 500G'),
    ];
    // Slow-cadence olive oil bought every 45 days, last bought 100 days ago (4 * 45 = 180d > 100d -> stays overdue!)
    const slowReceipts = [
      makeMilkReceipt('O1', 190, 1, '20090002', 'ULEI MASLINE 1L'),
      makeMilkReceipt('O2', 145, 1, '20090002', 'ULEI MASLINE 1L'),
      makeMilkReceipt('O3', 100, 1, '20090002', 'ULEI MASLINE 1L'),
    ];
    const allReceipts = [...seasonalReceipts, ...slowReceipts];

    // Default 90d cutoff: strawberries become inactive, slow olive oil stays overdue (100d <= 180d)
    const defaultRun = computePantryForecasts(allReceipts, [], [], {
      nowMs: NOW_MS,
      horizonDays: 5,
      inactiveCutoffDays: 90,
    });
    expect(defaultRun.find((f) => f.productKey === 'ean:20090001')?.urgency).toBe('inactive');
    expect(defaultRun.find((f) => f.productKey === 'ean:20090002')?.urgency).toBe('overdue');

    // Raising cutoff to 180d keeps strawberries active (130d <= 180d)
    const longerCutoff = computePantryForecasts(allReceipts, [], [], {
      nowMs: NOW_MS,
      horizonDays: 5,
      inactiveCutoffDays: 180,
    });
    expect(longerCutoff.find((f) => f.productKey === 'ean:20090001')?.urgency).toBe('overdue');

    // Disabling cutoff (0) keeps everything overdue
    const disabledCutoff = computePantryForecasts(allReceipts, [], [], {
      nowMs: NOW_MS,
      horizonDays: 5,
      inactiveCutoffDays: 0,
    });
    expect(disabledCutoff.find((f) => f.productKey === 'ean:20090001')?.urgency).toBe('overdue');

    // Pinning an inactive staple restores it to active overdue even with 30d cutoff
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
