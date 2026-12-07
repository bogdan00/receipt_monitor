/**
 * Single-Source-of-Truth Shared Expression IR Specification for the
 * Serialized Coalescing Sync Coordinator (ADR-04).
 *
 * Priority encoding: 0 = 'none', 1 = 'silent', 2 = 'user'.
 * Consumed by BOTH:
 *   - Tier 1 BFS + mounted hook conformance (`syncCoordinator.modelCheck.test.tsx`)
 *   - Tier 2 Z3 SMT unbounded mathematical induction (`syncCoordinator.z3.formal.test.ts`)
 */

import {
  E,
  evalBool,
  evalInt,
  type BoolExpr,
  type EvalEnv,
  type IntExpr,
} from '../core/exprIr';
import type { LabeledTransitionSystem } from '../core/modelChecker';
import type { SyncCoordinatorAction, SyncPriority } from '../../sync/syncCoordinator';

export interface SyncFormalState {
  /** 0 = none, 1 = silent, 2 = user */
  readonly active: 0 | 1 | 2;
  /** 0 = none, 1 = silent, 2 = user */
  readonly pending: 0 | 1 | 2;
  readonly hasError: boolean;
}

export function priorityToCode(p: SyncPriority): 0 | 1 | 2 {
  if (p === 'user') return 2;
  if (p === 'silent') return 1;
  return 0;
}

export function codeToPriority(c: 0 | 1 | 2): SyncPriority {
  if (c === 2) return 'user';
  if (c === 1) return 'silent';
  return 'none';
}

export interface SyncTransitionIR {
  readonly action: SyncCoordinatorAction;
  readonly guard: BoolExpr;
  readonly nextActive: IntExpr;
  readonly nextPending: IntExpr;
  readonly nextHasError: BoolExpr;
}

const activeVar = E.intVar('active');
const pendingVar = E.intVar('pending');
const hasErrorVar = E.boolVar('hasError');

/**
 * Shared safety invariant (evaluated concretely in Tier 1 & proved inductively in Tier 2):
 *   1. `active` and `pending` stay strictly within {0, 1, 2}.
 *   2. Whenever `active === 0` (idle), `pending` MUST be `0` (never strand a queued sync).
 */
export const SYNC_INVARIANT_IR: BoolExpr = E.and(
  E.ge(activeVar, E.int(0)),
  E.le(activeVar, E.int(2)),
  E.ge(pendingVar, E.int(0)),
  E.le(pendingVar, E.int(2)),
  E.implies(E.eq(activeVar, E.int(0)), E.eq(pendingVar, E.int(0))),
);

export const SYNC_INIT_IR: BoolExpr = E.and(
  E.eq(activeVar, E.int(0)),
  E.eq(pendingVar, E.int(0)),
  E.not(hasErrorVar),
);

export const SYNC_TRANSITIONS_IR: readonly SyncTransitionIR[] = [
  {
    action: 'trigger_silent',
    guard: E.bool(true),
    nextActive: E.iteInt(E.eq(activeVar, E.int(0)), E.int(1), activeVar),
    nextPending: E.iteInt(
      E.eq(activeVar, E.int(0)),
      E.int(0),
      E.max(pendingVar, E.int(1)),
    ),
    nextHasError: hasErrorVar,
  },
  {
    action: 'trigger_user',
    guard: E.bool(true),
    nextActive: E.iteInt(E.eq(activeVar, E.int(0)), E.int(2), activeVar),
    nextPending: E.iteInt(E.eq(activeVar, E.int(0)), E.int(0), E.int(2)),
    nextHasError: E.iteBool(E.eq(activeVar, E.int(0)), E.bool(false), hasErrorVar),
  },
  {
    action: 'finish_ok',
    guard: E.gt(activeVar, E.int(0)),
    nextActive: E.iteInt(E.gt(pendingVar, E.int(0)), pendingVar, E.int(0)),
    nextPending: E.int(0),
    nextHasError: E.bool(false),
  },
  {
    action: 'finish_err',
    guard: E.gt(activeVar, E.int(0)),
    nextActive: E.iteInt(E.gt(pendingVar, E.int(0)), pendingVar, E.int(0)),
    nextPending: E.int(0),
    nextHasError: E.bool(true),
  },
  {
    action: 'cancel',
    guard: E.or(E.gt(activeVar, E.int(0)), E.gt(pendingVar, E.int(0))),
    nextActive: E.int(0),
    nextPending: E.int(0),
    nextHasError: hasErrorVar,
  },
];

function toEvalEnv(state: SyncFormalState): EvalEnv {
  return {
    ints: { active: state.active, pending: state.pending },
    bools: { hasError: state.hasError },
  };
}

export function createSyncCoordinatorLts(): LabeledTransitionSystem<
  SyncFormalState,
  SyncCoordinatorAction
> {
  const trByAction = new Map<SyncCoordinatorAction, SyncTransitionIR>(
    SYNC_TRANSITIONS_IR.map((t) => [t.action, t]),
  );

  return {
    name: 'SyncCoordinator',
    initialStates: [{ active: 0, pending: 0, hasError: false }],
    actions: ['trigger_silent', 'trigger_user', 'finish_ok', 'finish_err', 'cancel'],
    serialize: (s) => `a=${s.active}|p=${s.pending}|e=${s.hasError ? 1 : 0}`,
    step: (state, action) => {
      const tr = trByAction.get(action);
      if (!tr) return null;
      const env = toEvalEnv(state);
      if (!evalBool(tr.guard, env)) return null;
      return {
        active: evalInt(tr.nextActive, env) as 0 | 1 | 2,
        pending: evalInt(tr.nextPending, env) as 0 | 1 | 2,
        hasError: evalBool(tr.nextHasError, env),
      };
    },
    invariants: [
      {
        name: 'shared_ir_safety_invariant',
        check: (s) => evalBool(SYNC_INVARIANT_IR, toEvalEnv(s)),
      },
      {
        name: 'no_pending_without_active',
        check: (s) => s.active !== 0 || s.pending === 0,
      },
    ],
    reachabilityGoals: [
      { name: 'user_active', check: (s) => s.active === 2 && s.pending === 0 },
      { name: 'coalesced_user_over_silent', check: (s) => s.active === 1 && s.pending === 2 },
      { name: 'error_state_reached', check: (s) => s.active === 0 && s.hasError },
    ],
  };
}
