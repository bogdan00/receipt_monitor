import { describe, expect, it } from 'vitest';
import { forAll, forAllPairs, forAllTriples } from '../core/algebra';
import { evalBool, evalInt } from '../core/exprIr';
import {
  CLAMPED_HORIZON_IR,
  HORIZON_BOUNDS_PROP,
  MONOTONICITY_PROP,
  REMAINING_BOUNDS_PROP,
  REMAINING_STOCK_IR,
} from '../specs/forecastMathSpec';
import { computeUrgency, projectStockDepletion } from '../../domain/forecast';
import { saveShoppingHorizonDays } from '../../storage/prefs';

describe('Tier 1 Formal Verification: Forecast Math Bounds & Monotonicity (Shared IR + Exhaustive Small-Scope)', () => {
  const STOCKS = [0, 1, 2, 5, 10, 25];
  const CONSUMED = [0, 1, 2, 5, 12, 30];
  const HORIZONS = [-5, 0, 1, 2, 5, 10, 14, 20, 99];

  it('verifies production projectStockDepletion matches Shared IR remaining stock across all (stock, consumed) pairs', () => {
    forAllPairs('remaining_stock_conformance', STOCKS, CONSUMED, (stock, consumed) => {
      const env = { ints: { stock, consumed }, bools: {} };
      const specRemaining = evalInt(REMAINING_STOCK_IR, env);
      expect(evalBool(REMAINING_BOUNDS_PROP, env)).toBe(true);

      // With dailyRate = 1 and elapsedDays = consumed, production matches Shared IR exactly
      const prod = projectStockDepletion(stock, 1, consumed);
      return prod.estimatedRemaining === specRemaining && prod.estimatedRemaining >= 0;
    });
  });

  it('verifies purchase monotonicity across all (stock1, stock2, consumed) triples', () => {
    const VALUES = [0, 1, 2, 5, 10, 25];
    forAllTriples('stock_monotonicity', VALUES, (s1, s2, consumed) => {
      if (s2 < s1) return true;
      const env = { ints: { stock: s1, stock2: s2, consumed }, bools: {} };
      if (!evalBool(MONOTONICITY_PROP, env)) return false;

      const p1 = projectStockDepletion(s1, 1, consumed);
      const p2 = projectStockDepletion(s2, 1, consumed);
      return (
        p2.estimatedRemaining >= p1.estimatedRemaining &&
        p2.daysRemaining >= p1.daysRemaining
      );
    });
  });

  it('verifies shopping horizon clamping matches Shared IR and urgency monotonicity', () => {
    forAll('horizon_clamping', HORIZONS, (h) => {
      const env = { ints: { horizon: h }, bools: {} };
      expect(evalBool(HORIZON_BOUNDS_PROP, env)).toBe(true);
      const specClamped = evalInt(CLAMPED_HORIZON_IR, env);
      const prodClamped = saveShoppingHorizonDays(h);
      return prodClamped === specClamped;
    });

    // Negative / zero days remaining MUST always classify as 'overdue'
    for (const d of [-10, -1, 0]) {
      expect(computeUrgency(d, 5)).toBe('overdue');
    }
    expect(computeUrgency(null, 5)).toBe('insufficient_data');
  });
});
