# ADR-03: IndexedDB Persistence, Schema-Evolution Sentinels & Forecasting Model

**Status:** Accepted  
**Related CUJs:** [CUJ-01](../cuj/CUJ-01-pantry-forecast-dashboard.md), [CUJ-03](../cuj/CUJ-03-product-detail-and-aliases.md), [CUJ-04](../cuj/CUJ-04-receipts-explorer-and-offline-pwa.md)

## Context
Receipt Monitor stores hundreds of receipts, product normalization aliases, user pantry overrides, and sync checkpoints entirely client-side across mobile PWA updates and OS tab suspensions. Silent field drops during schema evolution, stranded `'syncing'` badges after crashes, or noisy depletion predictions break household trust.

## Decision
1. **Split Synchronous Boot Prefs vs. IndexedDB Domain Store:**
   - Tiny synchronous boot preferences (`theme`, `shoppingHorizonDays`, `proxyUrl`, non-secret sync metadata) live in `localStorage` (`src/storage/prefs.ts`) so theme tokens apply synchronously before first paint (zero FOUC).
   - Structured receipts (`receipts`), tracked product preferences/overrides (`products`), product alias merge rules (`aliases`), sync checkpoint records (`syncMeta`), permanently cached AI SKU classifications (`llmCatalog`, added in IndexedDB `DB_VERSION = 2`), and cached active Lidl offers & personal coupons (`offers`, added in IndexedDB `DB_VERSION = 3`) live in IndexedDB (`idb`) via `src/storage/db.ts`.
2. **Crash & Phase-Split Recovery:**
   - `recoverInterruptedSyncs()` runs idempotently on app boot, transitioning any persisted `'syncing'` checkpoint back to `'idle'` (or `'error'` if partial) before UI interaction.
   - All persisted `SyncStatus` and `DepletionUrgency` unions are classified solely via `never`-exhaustive helpers in `src/utils/statusClassifier.ts`.
3. **Schema-Evolution Guardrails:**
   - All entity edits flow through pure patch builders in `src/domain/entityMutations.ts` spreading `...existing` — never manual field-by-field reconstruction.
   - `src/__tests__/modelFieldPreservation.test.ts` defines compile-time `Required<Receipt>`, `Required<TrackedProduct>`, `Required<ProductAlias>`, `Required<LlmProductClassification>`, and `Required<LidlOffer>` sentinels and asserts zero field loss across edits, alias merges, and re-imports.
   - Content deduplication hashes (`contentHash`) depend strictly on immutable receipt attributes (`sourceId`, `purchasedAt`, `totalAmount`, item barcodes/names/quantities) — never `updatedAt` or user notes.
4. **EWMA Pantry Depletion Forecasting (`src/domain/forecast.ts`):**
   - Aggregates receipt line items by canonical product key (barcode `codeInput` first, then manual alias map, then optional AI / deterministic similar-item clustering, then normalized Romanian/English staple name) and normalizes quantities into base units (`L`, `kg`, `buc`).
   - Computes an exponentially weighted consumption rate (`units / day`, decay factor `0.7` per older interval) across consecutive purchase intervals so larger multi-pack purchases proportionally extend predicted runout dates, and recent household habit changes adapt faster than months-old purchases. When a clustered staple combines heterogeneous units (`kg` + `pcs`), anchors burn rate to EWMA trip cadence so incompatible units never distort runout projections.
   - Incorporates explicit user stock overrides (`manualRemainingQty` / `markedOutAt` / `manualRestockedAt`) as the newest anchor point.
   - Produces bounded non-NaN outputs: `dailyRate >= 0`, `estimatedRemaining >= 0`, finite `daysRemaining`, confidence (`high` / `medium` / `low`), and exhaustive `DepletionUrgency`.
5. **Hybrid AI + Deterministic Similar-Item Clustering (`src/domain/productClustering.ts`):**
   - Strict precedence hierarchy:
     1. **Manual overrides ALWAYS win:** `ProductAlias` merges, `TrackedProduct.category`/`displayName`, and per-SKU `TrackedProduct.excludeFromClustering: true` (**Keep Separate**) always take precedence over both AI and deterministic rules.
     2. **Cached AI Classification (`llmCatalog`, optional, default On):** When `receipt_monitor.ai_categorization` is enabled, unseen SKUs are classified once in bounded batches via `POST /classify` (Vertex AI Gemini) and persisted permanently in IndexedDB `llmCatalog`. Cached entries supply refined categories and canonical `stapleGroup` cluster labels (`clusterMethod: 'llm_staple_group'`).
     3. **Deterministic Local Fallback (Offline-First):** For every unclassified SKU (offline, before AI runs, or when AI is toggled off), local `inferCategory` + Stage 1 Staple Families + Stage 2 Token Similarity run deterministically.
   - Any individual SKU can opt out permanently (and reversibly) via additive `TrackedProduct.excludeFromClustering?: boolean`, preserved through `patchTrackedProduct` and checked by the `Required<TrackedProduct>` compile-time sentinel.

## System Invariants
- Re-importing an identical receipt JSON produces 0 duplicate receipts and preserves user overrides/aliases (`contentHash` idempotency).
- Re-running AI categorization on already-classified SKUs issues 0 redundant LLM calls and 0 redundant IndexedDB writes (`llmCatalog` idempotency).
- Deleting a receipt atomically removes it from IndexedDB and triggers immediate in-place forecast recalculation.
- Every forecast output for finite valid inputs has finite non-negative `dailyRate` and `estimatedRemaining`, and respects monotonicity (buying more stock never decreases predicted days remaining).
- Similar-item clustering is pure, deterministic given `(receipts, products, aliases, llmCatalog)`, cycle-free, never crosses incompatible categories, never merges explicitly excluded SKUs (`excludeFromClustering: true`), and leaves underlying receipt line items untouched so toggling AI or clustering off or clicking **Keep Separate** is 100% lossless.

## Consequences & Trade-offs
- **Pros:** Instant offline startup, crash-safe sync state, future-proof schema evolution, transparent explainable runout predictions, and dramatically less duplicate staple clutter across Lidl produce varieties and pack-size rotations.
- **Cons:** Forecasting requires at least 2 purchase events (or 1 purchase + manual cadence/stock anchor) before assigning high confidence; single-purchase items are cleanly classified as `insufficient_data` until a second data point arrives.

