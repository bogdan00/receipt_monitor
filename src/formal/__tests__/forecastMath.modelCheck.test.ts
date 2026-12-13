import { describe, expect, it } from 'vitest';
import { forAll, forAllPairs, forAllTriples } from '../core/algebra';
import { evalBool, evalInt } from '../core/exprIr';
import {
  ACTIVE_CADENCE_BOUND_PROP,
  ACTIVE_OVERDUE_BOUND_PROP,
  CLAMPED_HORIZON_IR,
  CLAMPED_INACTIVE_CUTOFF_IR,
  CLAMPED_MAX_CADENCE_IR,
  HORIZON_BOUNDS_PROP,
  INACTIVE_CUTOFF_BOUNDS_PROP,
  IS_DORMANT_IR,
  IS_INFREQUENT_IR,
  MAX_CADENCE_BOUNDS_PROP,
  MONOTONICITY_PROP,
  REMAINING_BOUNDS_PROP,
  REMAINING_STOCK_IR,
} from '../specs/forecastMathSpec';
import {
  clampInactiveCutoffDays,
  clampMaxCadenceDays,
  computeUrgency,
  isDormantStaple,
  isInfrequentStaple,
  projectStockDepletion,
} from '../../domain/forecast';
import {
  saveInactiveCutoffDays,
  saveMaxCadenceDays,
  saveShoppingHorizonDays,
} from '../../storage/prefs';

describe('Tier 1 Formal Verification: Forecast Math Bounds & Monotonicity (Shared IR + Exhaustive Small-Scope)', () => {
  const STOCKS = [0, 1, 2, 5, 10, 25];
  const CONSUMED = [0, 1, 2, 5, 12, 30];
  const HORIZONS = [-5, 0, 1, 2, 5, 10, 14, 20, 99];
  const CUTOFFS = [-10, 0, 1, 7, 14, 30, 60, 90, 180, 365, 500];
  const OVERDUE_DAYS = [0, 1, 14, 30, 60, 90, 91, 180, 365, 500];
  const CADENCES = [-10, 0, 1, 5, 7, 14, 30, 45, 60, 90, 180, 365];
  const AVG_INTERVALS = [0, 1, 7, 14, 30, 60, 61, 100, 180, 181, 365];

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

  it('verifies max overdue cutoff clamping and dormancy predicate match Shared IR across all (cutoff, overdueDays) pairs', () => {
    forAll('inactive_cutoff_clamping', CUTOFFS, (c) => {
      const env = { ints: { cutoff: c }, bools: {} };
      expect(evalBool(INACTIVE_CUTOFF_BOUNDS_PROP, env)).toBe(true);
      const specClamped = evalInt(CLAMPED_INACTIVE_CUTOFF_IR, env);
      return clampInactiveCutoffDays(c) === specClamped && saveInactiveCutoffDays(c) === specClamped;
    });

    const positiveCutoffs = CUTOFFS.filter((c) => c > 0);
    forAllPairs('active_overdue_bound_conformance', positiveCutoffs, OVERDUE_DAYS, (cutoff, overdueDays) => {
      const env = { ints: { cutoff, overdueDays }, bools: {} };
      expect(evalBool(ACTIVE_OVERDUE_BOUND_PROP, env)).toBe(true);
      const specDormant = evalBool(IS_DORMANT_IR, env);
      const prodDormant = isDormantStaple({
        overdueDays,
        cutoffDays: cutoff,
        pinned: false,
        markedOutAfterPurchase: false,
      });
      return prodDormant === specDormant;
    });
  });

  it('verifies regular-staples max cadence clamping and infrequency predicate match Shared IR across all (maxCadence, avgInterval) pairs', () => {
    forAll('max_cadence_clamping', CADENCES, (c) => {
      const env = { ints: { maxCadence: c }, bools: {} };
      expect(evalBool(MAX_CADENCE_BOUNDS_PROP, env)).toBe(true);
      const specClamped = evalInt(CLAMPED_MAX_CADENCE_IR, env);
      return clampMaxCadenceDays(c) === specClamped && saveMaxCadenceDays(c) === specClamped;
    });

    const positiveCadences = CADENCES.filter((c) => c > 0);
    forAllPairs('active_cadence_bound_conformance', positiveCadences, AVG_INTERVALS, (maxCadence, avgInterval) => {
      const env = { ints: { maxCadence, avgInterval }, bools: {} };
      expect(evalBool(ACTIVE_CADENCE_BOUND_PROP, env)).toBe(true);
      const specInfrequent = evalBool(IS_INFREQUENT_IR, env);
      const prodInfrequent = isInfrequentStaple({
        avgIntervalDays: avgInterval,
        daysSinceLastPurchase: 0,
        maxCadenceDays: maxCadence,
        pinned: false,
        markedOutAfterPurchase: false,
      });
      return prodInfrequent === specInfrequent;
    });
  });
});

