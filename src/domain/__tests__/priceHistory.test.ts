import { describe, expect, it } from 'vitest';
import type { PurchaseObservation } from '../../types/models';
import { buildPriceHistoryChartModel } from '../priceHistory';

const DAY_MS = 86_400_000;
const BASE_MS = Date.parse('2026-12-01T12:00:00Z');

function makeObs(overrides: Partial<PurchaseObservation> & { dayOffset: number }): PurchaseObservation {
  const ts = BASE_MS + overrides.dayOffset * DAY_MS;
  const iso = new Date(ts).toISOString();
  return {
    receiptId: `R-${overrides.dayOffset}`,
    purchasedAt: iso,
    timestampMs: ts,
    baseQuantity: 1,
    rawQuantity: 1,
    unit: 'kg',
    unitPrice: 12.99,
    lineTotal: 12.99,
    discount: 0,
    storeName: 'Lidl RO',
    rawName: 'ARDEI ROSU',
    ...overrides,
  };
}

describe('Multi-Series Unit Price History Engine', () => {
  it('plots a single chronological series with area fill, min/avg/max, and discount-aware effective unit price', () => {
    const history: PurchaseObservation[] = [
      // Pass descending (as ProductForecast.history does) to verify chronological sorting
      makeObs({
        dayOffset: 10,
        unit: 'L',
        baseQuantity: 2,
        rawQuantity: 2,
        unitPrice: 6.69,
        lineTotal: 13.38,
        rawName: 'PILOS LAPTE 3.5% 1L',
      }),
      makeObs({
        dayOffset: 5,
        unit: 'L',
        baseQuantity: 2,
        rawQuantity: 2,
        unitPrice: 6.69,
        lineTotal: 12.38,
        discount: 1.0,
        rawName: 'PILOS LAPTE 3.5% 1L',
      }),
      makeObs({
        dayOffset: 0,
        unit: 'L',
        baseQuantity: 2,
        rawQuantity: 2,
        unitPrice: 6.49,
        lineTotal: 12.98,
        rawName: 'PILOS LAPTE 3.5% 1L',
      }),
    ];

    const model = buildPriceHistoryChartModel(history, 'L');
    expect(model).not.toBeNull();
    expect(model!.unitDisplay).toBe('L');
    expect(model!.series).toHaveLength(1);
    expect(model!.singleSeriesAreaPath).toContain('Z');

    const pts = model!.series[0].points;
    expect(pts.map((p) => p.effectiveUnitPrice)).toEqual([6.49, 6.19, 6.69]);
    expect(pts[1].shelfUnitPrice).toBe(6.69);
    expect(model!.minPrice).toBe(6.19);
    expect(model!.maxPrice).toBe(6.69);
    expect(model!.deltaPercent).toBeCloseTo(3.1, 1);

    // Coordinates are strictly finite and ordered left-to-right
    for (const pt of pts) {
      expect(Number.isFinite(pt.x)).toBe(true);
      expect(Number.isFinite(pt.y)).toBe(true);
    }
    expect(pts[0].x).toBeLessThan(pts[1].x);
    expect(pts[1].x).toBeLessThan(pts[2].x);
  });

  it('produces multiple color-coded line series when grouped/merged variants are present (Ardei Rosu + Ardei Capia)', () => {
    const history: PurchaseObservation[] = [
      makeObs({ dayOffset: 0, rawName: 'ARDEI ROSU', baseQuantity: 1, lineTotal: 12.99 }),
      makeObs({ dayOffset: 3, rawName: 'ARDEI CAPIA', baseQuantity: 0.5, lineTotal: 7.5 }), // 15.00 RON/kg
      makeObs({ dayOffset: 7, rawName: 'ARDEI ROSU', baseQuantity: 1, lineTotal: 13.49 }),
      makeObs({ dayOffset: 10, rawName: 'ARDEI CAPIA', baseQuantity: 0.5, lineTotal: 8.0 }), // 16.00 RON/kg
    ];

    const model = buildPriceHistoryChartModel(history, 'kg');
    expect(model).not.toBeNull();
    expect(model!.series).toHaveLength(2);
    // Multi-series omits single area fill to keep lines crisp
    expect(model!.singleSeriesAreaPath).toBeNull();

    const rosu = model!.series.find((s) => s.label === 'Ardei Rosu');
    const capia = model!.series.find((s) => s.label === 'Ardei Capia');
    expect(rosu).toBeDefined();
    expect(capia).toBeDefined();
    expect(rosu!.color).not.toBe(capia!.color);
    expect(rosu!.svgPath).toContain('M ');
    expect(capia!.svgPath).toContain('M ');
    expect(capia!.points.map((p) => p.effectiveUnitPrice)).toEqual([15, 16]);
    expect(model!.minPrice).toBe(12.99);
    expect(model!.maxPrice).toBe(16);
  });

  it('handles flat prices, single-point history, and zero-price entries cleanly without NaN coordinates', () => {
    const flatHistory: PurchaseObservation[] = [
      makeObs({ dayOffset: 0, lineTotal: 9.99, baseQuantity: 1 }),
      makeObs({ dayOffset: 6, lineTotal: 9.99, baseQuantity: 1 }),
      makeObs({ dayOffset: 9, lineTotal: 0, unitPrice: 0, baseQuantity: 1 }),
    ];

    const flatModel = buildPriceHistoryChartModel(flatHistory, 'kg');
    expect(flatModel).not.toBeNull();
    expect(flatModel!.allPoints).toHaveLength(2);
    expect(flatModel!.deltaPercent).toBe(0);
    for (const pt of flatModel!.allPoints) {
      expect(Number.isFinite(pt.x)).toBe(true);
      expect(Number.isFinite(pt.y)).toBe(true);
    }

    const singleModel = buildPriceHistoryChartModel([flatHistory[0]], 'kg');
    expect(singleModel).not.toBeNull();
    expect(singleModel!.allPoints).toHaveLength(1);
    expect(singleModel!.deltaPercent).toBeNull();
    expect(singleModel!.series[0].svgPath).toBe('');
    expect(Number.isFinite(singleModel!.allPoints[0].x)).toBe(true);
    expect(Number.isFinite(singleModel!.allPoints[0].y)).toBe(true);

    expect(buildPriceHistoryChartModel([], 'kg')).toBeNull();
  });
});
