# AGENTS.md — Receipt Monitor Engineering & Agent Conventions

This document defines the working agreements, architecture standards, and quality gates for **Receipt Monitor** (`bogdan00/receipt_monitor`), an offline-first TypeScript/React PWA + stateless Google Cloud Function proxy for ingesting Lidl Romania (`lidl.ro/mla/` & Lidl Plus mobile API) digital receipts and forecasting household staple depletion.

---

## 1. CUJ-First & ADR-Backed Development Workflow

Receipt Monitor separates **what users experience** ([`cuj/`](./cuj/README.md)) from **what system invariants the architecture upholds** ([`adr/`](./adr/README.md)):

| Artifact | Purpose | When to Create or Update |
| --- | --- | --- |
| **CUJ** (`cuj/CUJ-XX-<slug>.md`) | Documents **user-facing behavior**: flows, screens, controls, edge cases, and acceptance criteria. | Any time you add a feature, alter UI controls/workflows, change user-visible states, or modify acceptance criteria. |
| **ADR** (`adr/ADR-XX-<slug>.md`) | Documents **architectural decisions & system invariants**: Lidl API/proxy contracts, persistence schema rules, forecasting math, formal verification, and CI/testing guarantees. | Any time you introduce, change, relax, or supersede a technical invariant the system supports. |
| **Both CUJ + ADR** | Feature changes *both* user behavior and an underlying invariant. | Update/create both documents and **cross-link** them (`**Related ADRs:**` in the CUJ header and `**Related CUJs:**` in the ADR header). |

### Step-by-Step Workflow
1. **Start with the CUJ and/or ADR before coding.**
   - Register every CUJ in [`cuj/README.md`](./cuj/README.md) with priority (`P0`/`P1`) and 1-to-1 E2E spec mapping (`e2e/cuj-XX-<slug>.spec.ts`).
   - Register every ADR in [`adr/README.md`](./adr/README.md) with status (`Proposed`, `Accepted`, `Amended`, `Superseded`) and related CUJs.
   - Keep all cross-links valid (enforced automatically by `src/__tests__/repoInvariants.test.ts`).
2. **Run the Ongoing Prevention & Verification Audit on every feature or bug fix:**
   - **CUJs & ADRs**: Update specs and cross-links for any behavioral or invariant change.
   - **Formal Verification & Control-Plane Conformance (`src/formal/`)**: Prove state-machine transitions and bounded forecasting invariants via Tier 1 BFS + positive/negative `verifyConformance` bound directly to the **real mounted `useSyncCoordinator` hook** AND Tier 2 Z3 SMT compiled from the **same Shared Expression IR** (`src/formal/core/exprIr.ts`).
   - **Crash / Suspension / Phase-Split Recovery**:
     1. Startup boot recovery (`recoverInterruptedSyncs()`) recovers stranded transient `'syncing'` states before rendering.
     2. Multi-phase sync/import flows reload UI state in `finally` on phase-2 failures and re-read fresh IndexedDB checkpoints on retry, guarded by synchronous `useRef` double-tap locks.
   - **Write-Idempotency & Sparse Schema Tolerance**: Re-importing or re-syncing already-persisted receipts issues 0 duplicate writes; sparse legacy records omit optional fields cleanly without synthesizing fake diffs.
   - **Live In-Place Reactivity in E2E**: Assert DOM updates live on already-mounted screens without `page.reload()`.
   - **Exhaustive `never`-Checked Status Classification**: Classify `SyncStatus` and `DepletionUrgency` exclusively through `src/utils/statusClassifier.ts` (zero ad-hoc inline `||` chains in views, enforced by `repoInvariants.test.ts`).
   - **Single Timeout-Bounded HTTP Boundary**: Route 100% of production HTTP calls in `src/api/` and `src/sync/` through `src/utils/fetchWithTimeout.ts` (zero raw `fetch()` calls, enforced by `repoInvariants.test.ts`).
   - **Schema-Evolution Sentinels (`src/__tests__/modelFieldPreservation.test.ts`)**: Never reconstruct persisted entities field-by-field — always spread `...existing` via `src/domain/entityMutations.ts` and keep `Required<Entity>` sentinels complete.
   - **Cache-Key Invariance**: Receipt and item deduplication fingerprints key strictly on immutable receipt content attributes (never `updatedAt` or UI metadata).
   - **Flat Control Flow — Zero Nested / Chained Ternaries**: Never write chained/nested ternary expressions (`a ? b : c ? d : e`) or dense inline fallback trees. Extract small, single-purpose named helpers (`pickFirstNonEmptyString`, `pickFirstNonEmptyArray`) or early-return functions (enforced via TypeScript AST in `src/__tests__/repoInvariants.test.ts`).
   - **Graceful Error Handling & Upstream Resilience**: Never swallow failures in empty `catch {}` blocks in proxy/network code (enforced via AST in `repoInvariants.test.ts`). Retry transient upstream failures (`408`/`429`/`5xx`/network) using exponential backoff + jitter + an asymmetric hysteresis circuit breaker (`gcp-function/src/retryPolicy.ts`), and **never** emit hollow summary-only records on failed detail fetches or treat 0-item records as completed `knownIds` in `lidl_plus` mode.
   - **External API Contract Verification Before Mocking**: Never invent external API mocks from guesswork. Verify exact outbound headers (`App`, `Country`, 2-char `Accept-Language`, `User-Agent`), URL paths (`v2` vs `v3`), and real response shapes against live traffic or up-to-date reference contracts, and assert those exact headers/URLs inside `gcp-function/__tests__/handler.test.ts` (enforced by `repoInvariants.test.ts`).
   - **Real Mobile Viewport Visibility & Deterministic Re-Action Waiting in E2E**: Any button whose purpose is to reveal or jump to a section on mobile MUST assert `toBeInViewport()` in Playwright E2E, not merely DOM presence or attributes. When re-triggering an async action whose previous success banner is already visible, wait deterministically on the new network response (`Promise.all([waitForResponse(...), click()])`), never on a pre-existing banner.
   - **Proactive Upstreaming to `dev_practices`**: Whenever a fix, CI/CD workaround, browser/PWA quirk, AST guardrail, or reusable pattern solves a **cross-project / global failure class** (not just local Lidl domain logic), **proactively flag it to the user and propose upstreaming it to `dev_practices`** without waiting to be asked — keeping `starter/` and `templates/` domain-agnostic and recording the incident in `guides/06-real-world-bug-catalog.md`.
3. **Fix defects in application code, never weaken tests.** Keep `retries: 0` permanently.

---

## 2. Testing & E2E Standards

- **Zero fixed sleeps**: Never call `waitForTimeout` or `setTimeout` in `e2e/` (enforced by `repoInvariants.test.ts`).
- **Mandatory strict fixture**: Every `e2e/cuj-*.spec.ts` MUST import `{ test, expect }` from `./fixtures`, never `@playwright/test`.
- **Runtime env override**: `src/api/lidlProxyClient.ts` checks `window.__RECEIPT_MONITOR_PROXY_URL__` before `import.meta.env.VITE_LIDL_PROXY_URL`, and `e2e/fixtures.ts` neutralizes it by default so CI builds never leak live traffic into E2E runs.
- **Multi-profile parity**: `playwright.config.ts` runs all CUJs on `mobile` (`390×844`), layout-dense CUJs on `mobile-compact` (`360×740`), and async sync/import CUJs on `mobile-slow-cpu` (`4×` CDP CPU throttling with Linux `taskset` pinning).

---

## 3. Architecture & Code Organization

- `src/types/models.ts` — Canonical persisted & domain models (`Receipt`, `ReceiptItem`, `TrackedProduct`, `ProductAlias`, `SyncCheckpoint`, `AppThemeId`).
- `src/utils/fetchWithTimeout.ts` — Single timeout-bounded HTTP boundary with `AbortSignal` composition.
- `src/utils/statusClassifier.ts` — Centralized `never`-exhaustive classifiers for `SyncStatus` and `DepletionUrgency`.
- `src/storage/` — IndexedDB persistence (`db.ts`) and synchronous `localStorage` preferences (`prefs.ts`).
- `src/domain/` — Pure Lidl receipt parsers (`receiptParser.ts`), product normalization (`normalization.ts`), EWMA pantry depletion forecasting (`forecast.ts`), entity patch builders (`entityMutations.ts`), and synthetic sample dataset (`sampleData.ts`).
- `src/api/` — GCP Cloud Function proxy client (`lidlProxyClient.ts`) using `fetchWithTimeout` exclusively.
- `src/sync/` — Serialized coalescing sync coordinator (`syncCoordinator.ts`, `useSyncCoordinator.ts`).
- `src/formal/` — Two-tier formal verification (`core/`, `specs/`, `__tests__/`).
- `src/styles/` — Vanilla CSS semantic tokens (`tokens.css`), shared primitives (`global.css`), and isolated themes (`themes/light.css`, `themes/pitch-oled.css`).
- `gcp-function/` — Deployable Google Cloud Function (Node 22) CORS proxy for Lidl Plus mobile API (`tickets.lidlplus.com`) and Lidl RO MLA web API (`www.lidl.ro/mre/api/v1/tickets`).

---

## 4. Pre-Submit Hooks & CI Gate

Before pushing any change to `main`, **all checks must pass**:

```bash
npm run test:affected      # journey-scoped unit + formal checks
npm run test:affected:e2e  # journey-scoped build + affected CUJ E2E
npm run precheck           # full typecheck -> vitest unit & Tier 1 formal -> Tier 2 Z3 -> build -> parallel Playwright CUJ E2E
```

Never commit real Lidl cookies, OAuth tokens, credentials, or personal receipt data.
