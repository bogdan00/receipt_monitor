# ADR-04: Two-Tier Shared-IR Formal Verification (BFS Conformance + Z3 SMT)

**Status:** Accepted  
**Related CUJs:** [CUJ-01](../cuj/CUJ-01-pantry-forecast-dashboard.md), [CUJ-02](../cuj/CUJ-02-receipt-ingestion-and-sync.md)

## Context
Two core subsystems in Receipt Monitor are vulnerable to subtle edge cases that example-based tests frequently miss:
1. **Serialized Coalescing Sync Coordinator (`src/sync/syncCoordinator.ts` + `useSyncCoordinator.ts`):** Overlapping user-triggered syncs, silent background refreshes, and phase-2 failures can drop follow-up sync requests, allow concurrent overlapping network runs, or strand busy flags.
2. **Pantry Depletion Forecasting Bounds (`src/domain/forecast.ts`):** Arbitrary purchase quantities, intervals, and elapsed days must guarantee non-negative stock, monotonicity (restocking never moves runout earlier), and safe clamping without division-by-zero or `NaN`.

## Decision
Adopt the Two-Tier Shared-IR Formal Verification architecture from `dev_practices/starter/formal/`:
1. **Shared Expression IR (`src/formal/core/exprIr.ts`):** Define transition guards, state updates, and invariants once in declarative ASTs (`src/formal/specs/syncCoordinatorSpec.ts`, `src/formal/specs/forecastMathSpec.ts`).
2. **Tier 1 (`npm test`):** Run exhaustive explicit-state BFS model checking (`modelCheck`) + maximal trace harvesting (`selectMaximalWitnessTraces`) + automated positive AND negative guard differential conformance (`verifyConformance`) bound directly against:
   - The pure coordinator reducer (`reduceSyncCoordinator`), AND
   - The **real mounted React hook** (`useSyncCoordinator` via `@testing-library/react` `renderHook`) to close the spec-to-code gap.
3. **Tier 2 (`npm run test:formal`):** Compile the exact same Shared IR into Z3 SMT queries (`z3ExprCompiler.ts`, `z3Prover.ts`) to prove:
   - Unbounded inductive safety of the sync coordinator for all trace lengths ($n \to \infty$), plus a non-vacuity meta-proof verifying that mutating a guard makes Z3 return `sat`.
   - Unbounded universal properties ($\forall$) of the forecast math bounds (non-negative remaining stock, purchase monotonicity, shopping-horizon clamping, max-overdue cutoff clamping & active-overdue bound soundness, and regular-staples max-cadence clamping & active-cadence bound soundness).

## System Invariants
- Every `src/formal/specs/*Spec.ts` MUST have a matching Tier 1 test in `src/formal/__tests__/` (enforced by `repoInvariants.test.ts`).
- Every LTS spec exporting `create*Lts` MUST run `verifyConformance(...)` against real production code, including mounted hook conformance for `useSyncCoordinator`.
- Every Z3 formal suite MUST import from `../core/z3ExprCompiler` and `../specs/` (preventing hand-translated drift).

## Consequences & Trade-offs
- **Pros:** Eliminates entire classes of async coordinator races and forecast boundary bugs with ~1s Tier 1 feedback and ~3s Tier 2 unbounded mathematical proofs.
- **Cons:** Requires keeping formal specs synchronized whenever coordinator states or forecast clamping rules evolve.
