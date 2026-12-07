# Drop-In Two-Tier Formal Verification Core

Copy these 5 files directly into `src/formal/core/` of any new TypeScript repository to get zero-drift **Tier 1 (Explicit-State BFS + Automated Positive/Negative Differential Conformance + Algebraic Laws)** and **Tier 2 (Z3 SMT Unbounded $\forall$-Proofs & Mathematical Induction)** in minutes.

See [`guides/03-formal-verification.md`](../../guides/03-formal-verification.md) for the full methodology and scope boundaries.

## Files

| File | Purpose | Dependencies |
| --- | --- | --- |
| [`exprIr.ts`](./exprIr.ts) | Shared declarative Expression IR (`IntExpr`, `BoolExpr`, `E` builders) + Tier 1 concrete evaluator (`evalInt`, `evalBool`). | None (pure TS) |
| [`z3ExprCompiler.ts`](./z3ExprCompiler.ts) | Tier 2 Z3 SMT compiler (`compileIntToZ3`, `compileBoolToZ3`) for the exact same AST — makes Tier 1 ↔ Tier 2 spec drift structurally impossible. | `z3-solver` (dev-only) |
| [`modelChecker.ts`](./modelChecker.ts) | Explicit-State BFS Model Checker (`modelCheck`), prefix-pruned maximal trace harvester (`selectMaximalWitnessTraces`), and Automated Positive + Negative Differential Conformance Engine (`verifyConformance`). | None (pure TS) |
| [`algebra.ts`](./algebra.ts) | Exhaustive bounded universal quantifiers (`forAll`, `forAllPairs`, `forAllTriples`), CRDT `verifyJoinSemilattice`, and `verifyRoundTrip`. | None (pure TS) |
| [`z3Prover.ts`](./z3Prover.ts) | Z3 SMT proof kernel (`getZ3`, `proveTheorem`, `proveInductiveInvariant`). | `z3-solver` (dev-only) |

## Quick Setup in a New Repo

1. Copy the `.ts` files into `src/formal/core/`.
2. Install `z3-solver` as a `devDependency` (`npm i -D z3-solver`, 0 bytes in production bundle).
3. Copy [`templates/vitest.formal.config.template.ts`](../../templates/vitest.formal.config.template.ts) to `vitest.formal.config.ts`.
4. Exclude `**/*.formal.test.ts` from your default `vite.config.ts` Vitest `test.exclude` so `npm test` runs only Tier 1 (~1–2s, zero WASM overhead).
5. Add `"test:formal": "vitest run --config vitest.formal.config.ts"` to `package.json`, and run it in both `npm run precheck` and CI.
6. Put shared IR specs in `src/formal/specs/<feature>Spec.ts`, Tier 1 conformance tests in `src/formal/__tests__/<feature>.modelCheck.test.ts` (binding `verifyConformance` against **real production code / mounted hooks**), and Tier 2 induction proofs in `src/formal/__tests__/<feature>.z3.formal.test.ts`.
