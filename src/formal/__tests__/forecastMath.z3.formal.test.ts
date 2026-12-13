/**
 * Tier 2 Formal Verification (Z3 SMT Solver — Unbounded Universal Proofs).
 *
 * Compiles the EXACT SAME Shared Expression IR from `../specs/forecastMathSpec`
 * via `../core/z3ExprCompiler` to prove safety across ALL unbounded integers Z.
 */

import { describe, expect, it } from 'vitest';
import { compileBoolToZ3 } from '../core/z3ExprCompiler';
import { getZ3, proveTheorem } from '../core/z3Prover';
import {
  ACTIVE_CADENCE_BOUND_PROP,
  ACTIVE_OVERDUE_BOUND_PROP,
  HORIZON_BOUNDS_PROP,
  INACTIVE_CUTOFF_BOUNDS_PROP,
  MAX_CADENCE_BOUNDS_PROP,
  MONOTONICITY_PROP,
  REMAINING_BOUNDS_PROP,
} from '../specs/forecastMathSpec';

describe('Tier 2 Z3 SMT Proofs: Forecast Math Unbounded Universal Properties', () => {
  it('proves remaining stock is ALWAYS within [0, stock] for all non-negative integers', async () => {
    const z3 = await getZ3();
    const res = await proveTheorem('remaining_stock_bounds', z3, (ctx) => {
      const stock = ctx.Int.const('stock');
      const consumed = ctx.Int.const('consumed');
      return {
        premises: [stock.ge(ctx.Int.val(0)), consumed.ge(ctx.Int.val(0))],
        conclusion: compileBoolToZ3(ctx, REMAINING_BOUNDS_PROP, {
          ints: { stock, consumed },
          bools: {},
        }),
      };
    });
    expect(res.status).toBe('proved');
  });

  it('proves purchase monotonicity (stock2 >= stock >= 0 => remaining(stock2) >= remaining(stock)) for ALL integers', async () => {
    const z3 = await getZ3();
    const res = await proveTheorem('remaining_stock_monotonicity', z3, (ctx) => {
      const stock = ctx.Int.const('stock');
      const stock2 = ctx.Int.const('stock2');
      const consumed = ctx.Int.const('consumed');
      return {
        premises: [
          stock.ge(ctx.Int.val(0)),
          stock2.ge(stock),
          consumed.ge(ctx.Int.val(0)),
        ],
        conclusion: compileBoolToZ3(ctx, MONOTONICITY_PROP, {
          ints: { stock, stock2, consumed },
          bools: {},
        }),
      };
    });
    expect(res.status).toBe('proved');
  });

  it('proves shopping horizon clamping ALWAYS lands within [1, 14] for ALL integers in Z', async () => {
    const z3 = await getZ3();
    const res = await proveTheorem('horizon_clamping_bounds', z3, (ctx) => {
      const horizon = ctx.Int.const('horizon');
      return {
        premises: [],
        conclusion: compileBoolToZ3(ctx, HORIZON_BOUNDS_PROP, {
          ints: { horizon },
          bools: {},
        }),
      };
    });
    expect(res.status).toBe('proved');
  });

  it('proves inactive cutoff clamping ALWAYS yields 0 (disabled) or [14, 365] for ALL integers in Z', async () => {
    const z3 = await getZ3();
    const res = await proveTheorem('inactive_cutoff_bounds', z3, (ctx) => {
      const cutoff = ctx.Int.const('cutoff');
      return {
        premises: [],
        conclusion: compileBoolToZ3(ctx, INACTIVE_CUTOFF_BOUNDS_PROP, {
          ints: { cutoff },
          bools: {},
        }),
      };
    });
    expect(res.status).toBe('proved');
  });

  it('proves active unpinned overdue staples ALWAYS satisfy overdueDays <= clampedCutoff <= 365 for ALL positive cutoffs and non-negative overdueDays', async () => {
    const z3 = await getZ3();
    const res = await proveTheorem('active_overdue_bound', z3, (ctx) => {
      const cutoff = ctx.Int.const('cutoff');
      const overdueDays = ctx.Int.const('overdueDays');
      return {
        premises: [cutoff.gt(ctx.Int.val(0)), overdueDays.ge(ctx.Int.val(0))],
        conclusion: compileBoolToZ3(ctx, ACTIVE_OVERDUE_BOUND_PROP, {
          ints: { cutoff, overdueDays },
          bools: {},
        }),
      };
    });
    expect(res.status).toBe('proved');
  });

  it('proves max cadence clamping ALWAYS yields 0 (disabled) or [7, 180] for ALL integers in Z', async () => {
    const z3 = await getZ3();
    const res = await proveTheorem('max_cadence_bounds', z3, (ctx) => {
      const maxCadence = ctx.Int.const('maxCadence');
      return {
        premises: [],
        conclusion: compileBoolToZ3(ctx, MAX_CADENCE_BOUNDS_PROP, {
          ints: { maxCadence },
          bools: {},
        }),
      };
    });
    expect(res.status).toBe('proved');
  });

  it('proves active unpinned recurring staples ALWAYS satisfy avgInterval <= clampedMaxCadence <= 180 for ALL positive maxCadence and non-negative avgInterval', async () => {
    const z3 = await getZ3();
    const res = await proveTheorem('active_cadence_bound', z3, (ctx) => {
      const maxCadence = ctx.Int.const('maxCadence');
      const avgInterval = ctx.Int.const('avgInterval');
      return {
        premises: [maxCadence.gt(ctx.Int.val(0)), avgInterval.ge(ctx.Int.val(0))],
        conclusion: compileBoolToZ3(ctx, ACTIVE_CADENCE_BOUND_PROP, {
          ints: { maxCadence, avgInterval },
          bools: {},
        }),
      };
    });
    expect(res.status).toBe('proved');
  });
});

