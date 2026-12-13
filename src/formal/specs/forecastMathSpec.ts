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
export const OVERDUE_DAYS_VAR = E.intVar('overdueDays');
export const MAX_CADENCE_VAR = E.intVar('maxCadence');
export const AVG_INTERVAL_VAR = E.intVar('avgInterval');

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
 * Max overdue cutoff clamping:
 * <= 0 disables aging (0); positive values clamp to [14, 365] days.
 */
export const CLAMPED_INACTIVE_CUTOFF_IR: IntExpr = E.iteInt(
  E.le(CUTOFF_VAR, E.int(0)),
  E.int(0),
  E.clamp(CUTOFF_VAR, E.int(14), E.int(365)),
);

/**
 * Regular staples max cadence clamping:
 * <= 0 disables frequency filtering (0); positive values clamp to [7, 180] days.
 */
export const CLAMPED_MAX_CADENCE_IR: IntExpr = E.iteInt(
  E.le(MAX_CADENCE_VAR, E.int(0)),
  E.int(0),
  E.clamp(MAX_CADENCE_VAR, E.int(7), E.int(180)),
);

/**
 * Dormancy predicate for an unpinned overdue staple:
 * dormant iff clampedCutoff > 0 AND overdueDays > clampedCutoff.
 */
export const IS_DORMANT_IR: BoolExpr = E.and(
  E.gt(CLAMPED_INACTIVE_CUTOFF_IR, E.int(0)),
  E.gt(OVERDUE_DAYS_VAR, CLAMPED_INACTIVE_CUTOFF_IR),
);

/**
 * Infrequent-staple predicate for an unpinned recurring staple:
 * infrequent iff clampedMaxCadence > 0 AND avgInterval > clampedMaxCadence.
 */
export const IS_INFREQUENT_IR: BoolExpr = E.and(
  E.gt(CLAMPED_MAX_CADENCE_IR, E.int(0)),
  E.gt(AVG_INTERVAL_VAR, CLAMPED_MAX_CADENCE_IR),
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
 * Safety property 5: When cutoff > 0 and overdueDays >= 0, any non-dormant (active) overdue staple
 * strictly satisfies overdueDays <= clampedCutoff AND overdueDays <= 365.
 */
export const ACTIVE_OVERDUE_BOUND_PROP: BoolExpr = E.implies(
  E.not(IS_DORMANT_IR),
  E.and(
    E.le(OVERDUE_DAYS_VAR, CLAMPED_INACTIVE_CUTOFF_IR),
    E.le(OVERDUE_DAYS_VAR, E.int(365)),
  ),
);

/**
 * Safety property 6: Clamped max cadence is always 0 (disabled) OR within [7, 180].
 */
export const MAX_CADENCE_BOUNDS_PROP: BoolExpr = E.or(
  E.eq(CLAMPED_MAX_CADENCE_IR, E.int(0)),
  E.and(
    E.ge(CLAMPED_MAX_CADENCE_IR, E.int(7)),
    E.le(CLAMPED_MAX_CADENCE_IR, E.int(180)),
  ),
);

/**
 * Safety property 7: When maxCadence > 0 and avgInterval >= 0, any active (non-infrequent)
 * recurring staple strictly satisfies avgInterval <= clampedMaxCadence AND avgInterval <= 180.
 */
export const ACTIVE_CADENCE_BOUND_PROP: BoolExpr = E.implies(
  E.not(IS_INFREQUENT_IR),
  E.and(
    E.le(AVG_INTERVAL_VAR, CLAMPED_MAX_CADENCE_IR),
    E.le(AVG_INTERVAL_VAR, E.int(180)),
  ),
);
