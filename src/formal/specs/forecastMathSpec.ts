/**
 * Single-Source-of-Truth Shared Expression IR Specification for
 * Pantry Depletion Math Bounds & Horizon Clamping (ADR-04).
 */

import { E, type BoolExpr, type IntExpr } from '../core/exprIr';

export const STOCK_VAR = E.intVar('stock');
export const STOCK2_VAR = E.intVar('stock2');
export const CONSUMED_VAR = E.intVar('consumed');
export const HORIZON_VAR = E.intVar('horizon');
export const CUTOFF_VAR = E.intVar('cutoff');
export const INTERVAL_VAR = E.intVar('interval');

/**
 * Non-negative remaining stock expression: max(0, stock - consumed).
 */
export const REMAINING_STOCK_IR: IntExpr = E.max(E.int(0), E.sub(STOCK_VAR, CONSUMED_VAR));

export const REMAINING_STOCK_2_IR: IntExpr = E.max(E.int(0), E.sub(STOCK2_VAR, CONSUMED_VAR));

/**
 * Shopping horizon clamping to [1, 14] days.
 */
export const CLAMPED_HORIZON_IR: IntExpr = E.clamp(HORIZON_VAR, E.int(1), E.int(14));

/**
 * Inactive / seasonal cutoff clamping:
 * <= 0 disables dormancy aging (0); positive values clamp to [14, 365] days.
 */
export const CLAMPED_INACTIVE_CUTOFF_IR: IntExpr = E.iteInt(
  E.le(CUTOFF_VAR, E.int(0)),
  E.int(0),
  E.clamp(CUTOFF_VAR, E.int(14), E.int(365)),
);

/**
 * Effective dormancy threshold in days: max(clampedCutoff, 4 * interval)
 * (expressed with linear integer addition to remain in decidable QF_LIA).
 */
const FOUR_X_INTERVAL_IR: IntExpr = E.add(
  E.add(INTERVAL_VAR, INTERVAL_VAR),
  E.add(INTERVAL_VAR, INTERVAL_VAR),
);

export const DORMANCY_THRESHOLD_IR: IntExpr = E.max(
  CLAMPED_INACTIVE_CUTOFF_IR,
  FOUR_X_INTERVAL_IR,
);

/**
 * Safety property 1: For all stock >= 0 and consumed >= 0,
 * remaining is always within [0, stock].
 */
export const REMAINING_BOUNDS_PROP: BoolExpr = E.and(
  E.ge(REMAINING_STOCK_IR, E.int(0)),
  E.le(REMAINING_STOCK_IR, STOCK_VAR),
);

/**
 * Safety property 2 (Monotonicity): Adding stock (stock2 >= stock >= 0) never decreases
 * predicted remaining stock for any consumed >= 0.
 */
export const MONOTONICITY_PROP: BoolExpr = E.ge(REMAINING_STOCK_2_IR, REMAINING_STOCK_IR);

/**
 * Safety property 3: Clamped horizon always lies strictly within [1, 14] for all integers.
 */
export const HORIZON_BOUNDS_PROP: BoolExpr = E.and(
  E.ge(CLAMPED_HORIZON_IR, E.int(1)),
  E.le(CLAMPED_HORIZON_IR, E.int(14)),
);

/**
 * Safety property 4: Clamped inactive cutoff is always 0 (disabled) OR within [14, 365].
 */
export const INACTIVE_CUTOFF_BOUNDS_PROP: BoolExpr = E.or(
  E.eq(CLAMPED_INACTIVE_CUTOFF_IR, E.int(0)),
  E.and(
    E.ge(CLAMPED_INACTIVE_CUTOFF_IR, E.int(14)),
    E.le(CLAMPED_INACTIVE_CUTOFF_IR, E.int(365)),
  ),
);

/**
 * Safety property 5: For any enabled cutoff > 0 and interval >= 0,
 * the dormancy threshold is always >= clampedCutoff AND >= 4 * interval.
 */
export const DORMANCY_THRESHOLD_SOUNDNESS_PROP: BoolExpr = E.and(
  E.ge(DORMANCY_THRESHOLD_IR, CLAMPED_INACTIVE_CUTOFF_IR),
  E.ge(DORMANCY_THRESHOLD_IR, FOUR_X_INTERVAL_IR),
);
