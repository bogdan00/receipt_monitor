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

  it('filters infrequent staples (e.g. bought once every 100d) and stale one-off buys using maxCadenceDays while honoring Pin override', () => {
    // Frequent milk: bought every 5d (regular staple -> active)
    const frequentMilk = [
      makeMilkReceipt('F1', 12, 1, '20080001', 'LAPTE ZILNIC 1L'),
      makeMilkReceipt('F2', 7, 1, '20080001', 'LAPTE ZILNIC 1L'),
      makeMilkReceipt('F3', 2, 1, '20080001', 'LAPTE ZILNIC 1L'),
    ];
    // Medium-cadence olive oil: bought every 45d (active under 60d default, hidden under 30d)
    const oliveOil = [
      makeMilkReceipt('O1', 95, 1, '20080002', 'ULEI MASLINE 1L'),
      makeMilkReceipt('O2', 50, 1, '20080002', 'ULEI MASLINE 1L'),
      makeMilkReceipt('O3', 5, 1, '20080002', 'ULEI MASLINE 1L'),
    ];
    // Rare spice bought once every 100d (even though bought 5d ago -> hidden under default 60d!)
    const rareSpice = [
      makeMilkReceipt('R1', 105, 1, '20080003', 'CONDIMENT RAR 50G'),
      makeMilkReceipt('R2', 5, 1, '20080003', 'CONDIMENT RAR 50G'),
    ];
    // Old one-off purchase from 100d ago (hidden under default 60d!)
    const oldOneOff = [makeMilkReceipt('U1', 100, 1, '20080004', 'CANAPELE COVRIGI 100G')];
    // Recent one-off purchase from 6d ago (stays in Learning under default 60d)
    const recentOneOff = [makeMilkReceipt('U2', 6, 1, '20080005', 'ROSII CHERRY 250G')];

    const allReceipts = [...frequentMilk, ...oliveOil, ...rareSpice, ...oldOneOff, ...recentOneOff];

    // Default maxCadenceDays = 60:
    const defaultRun = computePantryForecasts(allReceipts, [], [], {
      nowMs: NOW_MS,
      horizonDays: 5,
    });
    expect(defaultRun.find((f) => f.productKey === 'ean:20080001')?.urgency).toBe('running_low');
    expect(defaultRun.find((f) => f.productKey === 'ean:20080002')?.urgency).toBe('stocked');
    expect(defaultRun.find((f) => f.productKey === 'ean:20080003')?.urgency).toBe('inactive');
    expect(defaultRun.find((f) => f.productKey === 'ean:20080004')?.urgency).toBe('inactive');
    expect(defaultRun.find((f) => f.productKey === 'ean:20080005')?.urgency).toBe('insufficient_data');

    // Tightening maxCadenceDays to 30 also moves 45d olive oil to inactive
    const thirtyDayCadence = computePantryForecasts(allReceipts, [], [], {
      nowMs: NOW_MS,
      horizonDays: 5,
      maxCadenceDays: 30,
    });
    expect(thirtyDayCadence.find((f) => f.productKey === 'ean:20080001')?.urgency).toBe('running_low');
    expect(thirtyDayCadence.find((f) => f.productKey === 'ean:20080002')?.urgency).toBe('inactive');
    expect(thirtyDayCadence.find((f) => f.productKey === 'ean:20080003')?.urgency).toBe('inactive');

    // Raising maxCadenceDays to 180 or disabling (0) restores rare 100d spice and 100d one-off
    const disabledCadence = computePantryForecasts(allReceipts, [], [], {
      nowMs: NOW_MS,
      horizonDays: 5,
      maxCadenceDays: 0,
    });
    expect(disabledCadence.find((f) => f.productKey === 'ean:20080003')?.urgency).toBe('stocked');
    expect(disabledCadence.find((f) => f.productKey === 'ean:20080004')?.urgency).toBe('insufficient_data');

    // Pinning rare 100d spice keeps it active even under strict 30d cadence
    const pinnedSpice: TrackedProduct[] = [
      {
        productKey: 'ean:20080003',
        displayName: 'Condiment Rar 50G',
        pinned: true,
        ignored: false,
        checkedOnShoppingList: false,
        updatedAt: NOW_MS,
      },
    ];
    const withPinnedSpice = computePantryForecasts(allReceipts, pinnedSpice, [], {
      nowMs: NOW_MS,
      horizonDays: 5,
      maxCadenceDays: 30,
    });
    expect(withPinnedSpice.find((f) => f.productKey === 'ean:20080003')?.urgency).toBe('stocked');
  });

  it('trims extreme off-Lidl vacation gaps on recurring staples (keeping Eggs active) and live-upgrades legacy 1-pcs egg pack sizes', () => {
    // Household buys 10-packs of eggs every ~7-10 days, had one 90d summer hiatus, then bought 4d & 1d ago
    const eggReceipts = [
      makeMilkReceipt('E1', 120, 1, '4056489950851', '10 Oua L Sol'),
      makeMilkReceipt('E2', 112, 1, '4056489950851', '10 Oua L Sol'),
      makeMilkReceipt('E3', 103, 1, '4056489950851', '10 Oua L Sol'),
      makeMilkReceipt('E4', 94, 1, '4056489950851', '30 Oua M sol'),
      // 90-day summer hiatus!
      makeMilkReceipt('E5', 4, 1, '5941905131039', '10 oua eco cod'),
      makeMilkReceipt('E6', 1, 1, '4056489950851', '10 Oua L Sol'),
    ];
    // Simulate legacy already-persisted IndexedDB receipts that had packSize = 1
    for (const r of eggReceipts) {
      r.items[0].packSize = 1;
    }

    const forecasts = computePantryForecasts(eggReceipts, [], [], {
      nowMs: NOW_MS,
      horizonDays: 5,
      maxCadenceDays: 30,
    });
    const eggs = forecasts.find((f) => f.productKey === 'ean:4056489950851');
    expect(eggs).toBeDefined();
    // 90d gap trimmed -> stays ACTIVE even under strict 30d Regular Staples filter!
    expect(eggs!.urgency).not.toBe('inactive');
    expect(eggs!.inactiveReason).toBeNull();
    expect(eggs!.avgIntervalDays).toBeLessThan(15);
    expect(eggs!.debug.skippedOutlierIntervalsDays).toEqual([90]);
    // Live pack-size upgrade scaled 10 Oua L Sol -> 10 pcs!
    expect(eggs!.lastPurchaseQty).toBe(10);
  });

  it('prevents dimensional distortion when a clustered staple mixes kg and pcs units (e.g. Sunca pulpa porc + Prosciutto Cotto)', () => {
    const makeHamReceipt = (
      id: string,
      daysAgo: number,
      opts: { barcode: string; name: string; qty: number; isWeight: boolean },
    ): Receipt =>
      parseLidlPlusTicket(
        {
          id,
          date: new Date(NOW_MS - daysAgo * DAY_MS).toISOString(),
          storeCode: 'Lidl RO',
          totalAmount: 15,
          itemsLine: [
            {
              name: opts.name,
              codeInput: opts.barcode,
              quantity: opts.qty,
              isWeight: opts.isWeight,
              currentUnitPrice: opts.isWeight ? 40 : 15,
              originalAmount: 15,
            },
          ],
        },
        'lidl_plus_api',
        NOW_MS,
      );

    // Alternating every 7 days between 0.35 kg weighed ham and 1 pcs packaged prosciutto,
    // latest buy 3 days ago (0.35 kg). Without mixed-unit normalization, averaging 0.35/7
    // and 1/7 yields a skewed ~3.3d remaining instead of the true 4.0d remaining.
    const receipts: Receipt[] = [
      makeHamReceipt('H1', 31, { barcode: '2511686003501', name: 'Sunca pulpa porc', qty: 0.35, isWeight: true }),
      makeHamReceipt('H2', 24, { barcode: '20500001', name: 'Prosciutto Cotto', qty: 1, isWeight: false }),
      makeHamReceipt('H3', 17, { barcode: '2511686003502', name: 'Sunca pulpa porc', qty: 0.35, isWeight: true }),
      makeHamReceipt('H4', 10, { barcode: '20500001', name: 'Prosciutto Cotto', qty: 1, isWeight: false }),
      makeHamReceipt('H5', 3, { barcode: '2511686003503', name: 'Sunca pulpa porc', qty: 0.35, isWeight: true }),
    ];

    const forecasts = computePantryForecasts(receipts, [], [], {
      nowMs: NOW_MS,
      horizonDays: 5,
    });
    const ham = forecasts.find((f) => f.displayName === 'Sunca / Prosciutto');
    expect(ham).toBeDefined();
    expect(ham!.category).toBe('Meat & Fish');
    expect(ham!.purchaseCount).toBe(5);
    expect(ham!.avgIntervalDays).toBe(7);
    expect(ham!.daysRemaining).toBe(4);
    expect(ham!.urgency).toBe('running_low');
  });

  it('applies cached LLM categories & staple groups while preserving Manual Override > LLM > Deterministic precedence', () => {
    const receipts: Receipt[] = [
      makeMilkReceipt('L1', 14, 1, '9990001', 'MILBONA DELICE 150G'),
      makeMilkReceipt('L2', 7, 1, '9990002', 'CHEF SELECT TILSITER 150G'),
      makeMilkReceipt('L3', 1, 1, '9990001', 'MILBONA DELICE 150G'),
    ];

    const llmCatalog = [
      {
        productKey: 'ean:9990001',
        sourceName: 'MILBONA DELICE 150G',
        category: 'Dairy',
        stapleGroup: 'Branza Feliata',
        cleanName: 'Milbona Delice',
        model: 'gemini-3.5-flash-lite',
        schemaVersion: 1,
        classifiedAt: NOW_MS,
      },
      {
        productKey: 'ean:9990002',
        sourceName: 'CHEF SELECT TILSITER 150G',
        category: 'Dairy',
        stapleGroup: 'Branza Feliata',
        cleanName: 'Tilsiter Felii',
        model: 'gemini-3.5-flash-lite',
        schemaVersion: 1,
        classifiedAt: NOW_MS,
      },
    ];

    // 1. With LLM enabled: two cryptic Lidl private-label SKUs cluster into "Branza Feliata" under Dairy
    const withLlm = computePantryForecasts(receipts, [], [], {
      nowMs: NOW_MS,
      horizonDays: 5,
      llmCatalog,
      enableLlmClassification: true,
    });
    expect(withLlm).toHaveLength(1);
    expect(withLlm[0].displayName).toBe('Branza Feliata');
    expect(withLlm[0].category).toBe('Dairy');
    expect(withLlm[0].purchaseCount).toBe(3);
    expect(withLlm[0].debug.clusterMethod).toBe('llm_staple_group');
    expect(withLlm[0].debug.llmModel).toBe('gemini-3.5-flash-lite');

    // 2. Manual Keep Separate (excludeFromClustering) overrides LLM grouping
    const keptSeparate: TrackedProduct[] = [
      {
        productKey: 'ean:9990002',
        displayName: 'Tilsiter Preferat',
        category: 'Snacks & Sweets',
        pinned: false,
        ignored: false,
        checkedOnShoppingList: false,
        excludeFromClustering: true,
        updatedAt: NOW_MS,
      },
    ];
    const withOverride = computePantryForecasts(receipts, keptSeparate, [], {
      nowMs: NOW_MS,
      horizonDays: 5,
      llmCatalog,
      enableLlmClassification: true,
    });
    expect(withOverride).toHaveLength(2);
    const manualItem = withOverride.find((f) => f.productKey === 'ean:9990002');
    expect(manualItem?.displayName).toBe('Tilsiter Preferat');
    expect(manualItem?.category).toBe('Snacks & Sweets');

    // 3. Disabling LLM falls back cleanly to deterministic offline rules
    const withoutLlm = computePantryForecasts(receipts, [], [], {
      nowMs: NOW_MS,
      horizonDays: 5,
      llmCatalog,
      enableLlmClassification: false,
    });
    expect(withoutLlm).toHaveLength(2);
    expect(withoutLlm[0].debug.llmModel).toBeNull();
  });
});



