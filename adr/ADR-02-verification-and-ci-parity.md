# ADR-02: Local-to-CI Verification Parity, E2E Fences & Impact Routing

**Status:** Accepted  
**Related CUJs:** [CUJ-01](../cuj/CUJ-01-pantry-forecast-dashboard.md), [CUJ-02](../cuj/CUJ-02-receipt-ingestion-and-sync.md), [CUJ-03](../cuj/CUJ-03-product-detail-and-aliases.md), [CUJ-04](../cuj/CUJ-04-receipts-explorer-and-offline-pwa.md)

## Context
Mobile-first PWAs frequently suffer from local-vs-CI test drift: unstubbed network traffic, build-time `VITE_*` leaks, narrow-phone horizontal overflow, iOS `< 16px` input focus-zoom regressions, and timing races on slow CPUs.

## Decision
Adopt the full Stage 0 verification architecture from `dev_practices`:
1. **Strict local `>=` CI parity:** `npm run precheck` runs `typecheck`, Vitest unit & Tier 1 formal tests, Tier 2 Z3 SMT proofs (`npm run test:formal`), production `vite build`, and zero-retry multi-profile Playwright E2E against `vite preview` (`PRECHECK=1`). `.github/workflows/ci.yml` mirrors every step 1-to-1.
2. **Mandatory shared E2E fixture (`e2e/fixtures.ts`):** Every `e2e/cuj-*.spec.ts` imports `{ test, expect }` from `./fixtures`, automatically enforcing:
   - External network fence (aborts and fails any unstubbed external URL).
   - Continuous viewport overflow & iOS `< 16px` focus-zoom fence across all visited screens and sheets.
   - Zero uncaught `pageerror` exceptions.
   - Configurable CDP CPU throttling (`mobile-slow-cpu` at `4×` with Linux `taskset` single-vCPU pinning via `e2e/single-cpu-chromium.sh`).
3. **Zero fixed sleeps & zero retries:** `retries: 0` permanently; `waitForTimeout` and `setTimeout` banned in `e2e/`.
4. **Journey-scoped impact routing:** `.githooks/post-commit` and `.githooks/pre-push` route edits via `scripts/testImpactMap.mjs`, with zero orphaned test files enforced by `src/__tests__/testImpactMap.test.ts`.

## System Invariants
- 1-to-1 mapping between `cuj/CUJ-XX-*.md`, `cuj/README.md`, and `e2e/cuj-xx-*.spec.ts`.
- Every `adr/ADR-XX-*.md` is registered in `adr/README.md` with zero broken relative links.
- CSS bans bare `1fr 1fr` grids, `overflow-x: hidden`, and `overscroll-behavior: none` / `overscroll-behavior-x: none`.
- Every check in `package.json#precheck` is present in `.github/workflows/ci.yml`.
- Default `vite.config.ts` excludes `**/*.formal.test.ts` so `npm test` remains fast (~1–2s).
- TypeScript AST guardrails in `src/__tests__/repoInvariants.test.ts` enforce zero chained/nested ternary expressions across all production `src/` and `gcp-function/src/` files, zero empty/swallowed `catch` blocks in `gcp-function/src/`, and explicit outbound header + retry/hysteresis contract assertions in `gcp-function/__tests__/handler.test.ts`.
- Mobile reveal/navigation controls in Playwright E2E MUST verify `toBeInViewport()` and incomplete (`items.length === 0`) receipts MUST be verified to upgrade in place rather than being trapped in `knownIds`.
- GitHub Pages publishing in `.github/workflows/ci.yml` MUST separate artifact build/upload (`build-pages`) from deployment (`deploy-pages`, `needs: [build-pages]`) and retry `actions/deploy-pages` with bounded backoff without re-uploading, preventing both the Twirp `ListArtifacts` eventual-consistency race (`actions/deploy-pages#451`) and the duplicate-artifact re-run poison pill (`actions/deploy-pages#338`).

## Consequences & Trade-offs
- **Pros:** Structural regressions, mobile layout bugs, and slow-CPU races fail deterministically before code reaches `main`.
- **Cons:** Adding a new test file or CUJ requires registering it in `cuj/README.md` and `scripts/testImpactMap.mjs` (caught immediately by unit tests).
