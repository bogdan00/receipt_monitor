/**
 * Tier 2 Formal Verification (Z3 SMT Solver — Unbounded Mathematical Induction).
 *
 * Compiles the EXACT SAME Shared Expression IR from `../specs/syncCoordinatorSpec`
 * via `../core/z3ExprCompiler` to prove safety across infinite trace lengths (n -> infinity),
 * plus a non-vacuity meta-proof confirming a broken guard is refuted with `sat`.
 */

import { describe, expect, it } from 'vitest';
import { compileBoolToZ3, compileIntToZ3 } from '../core/z3ExprCompiler';
import { getZ3, proveInductiveInvariant, type Z3Arith, type Z3Bool, type Z3Context } from '../core/z3Prover';
import {
  SYNC_INIT_IR,
  SYNC_INVARIANT_IR,
  SYNC_TRANSITIONS_IR,
} from '../specs/syncCoordinatorSpec';

interface Z3SyncState {
  active: Z3Arith;
  pending: Z3Arith;
  hasError: Z3Bool;
}

function makeZ3Env(s: Z3SyncState) {
  return {
    ints: { active: s.active, pending: s.pending },
    bools: { hasError: s.hasError },
  };
}

describe('Tier 2 Z3 SMT Proofs: SyncCoordinator Unbounded Induction', () => {
  it('proves SyncCoordinator invariant holds inductively across all trace lengths (n -> infinity)', async () => {
    const z3 = await getZ3();

    const proof = await proveInductiveInvariant<Z3SyncState>('SyncCoordinator', z3, {
      makeState: (ctx: Z3Context, prefix: string) => ({
        active: ctx.Int.const(`${prefix}_active`),
        pending: ctx.Int.const(`${prefix}_pending`),
        hasError: ctx.Bool.const(`${prefix}_hasError`),
      }),
      init: (ctx, s) => compileBoolToZ3(ctx, SYNC_INIT_IR, makeZ3Env(s)),
      invariant: (ctx, s) => compileBoolToZ3(ctx, SYNC_INVARIANT_IR, makeZ3Env(s)),
      transitions: SYNC_TRANSITIONS_IR.map((tr) => ({
        name: tr.action,
        relation: (ctx, prev, next) => {
          const prevEnv = makeZ3Env(prev);
          return ctx.And(
            compileBoolToZ3(ctx, tr.guard, prevEnv),
            next.active.eq(compileIntToZ3(ctx, tr.nextActive, prevEnv)),
            next.pending.eq(compileIntToZ3(ctx, tr.nextPending, prevEnv)),
            next.hasError.eq(compileBoolToZ3(ctx, tr.nextHasError, prevEnv)),
          );
        },
      })),
    });

    expect(proof.baseCase.status).toBe('proved');
    expect(proof.inductiveSteps).toHaveLength(SYNC_TRANSITIONS_IR.length);
  });

  it('non-vacuity meta-proof: deliberately breaking finish_ok (leaving pending stranded) produces a Z3 counterexample', async () => {
    const z3 = await getZ3();
    const prev: Z3SyncState = {
      active: z3.Int.const('bad_prev_active'),
      pending: z3.Int.const('bad_prev_pending'),
      hasError: z3.Bool.const('bad_prev_hasError'),
    };
    const next: Z3SyncState = {
      active: z3.Int.const('bad_next_active'),
      pending: z3.Int.const('bad_next_pending'),
      hasError: z3.Bool.const('bad_next_hasError'),
    };

    const solver = new z3.Solver();
    solver.add(compileBoolToZ3(z3, SYNC_INVARIANT_IR, makeZ3Env(prev)));
    // Mutated buggy finish_ok: resets active=0 while forgetting to promote/clear pending!
    solver.add(prev.active.gt(z3.Int.val(0)));
    solver.add(next.active.eq(z3.Int.val(0)));
    solver.add(next.pending.eq(prev.pending));
    solver.add(next.hasError.eq(z3.Bool.val(false)));
    solver.add(z3.Not(compileBoolToZ3(z3, SYNC_INVARIANT_IR, makeZ3Env(next))));

    const verdict = await solver.check();
    expect(verdict).toBe('sat');
  });
});
