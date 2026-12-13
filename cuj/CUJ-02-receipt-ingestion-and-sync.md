# CUJ-02: Lidl RO Receipt Sync (GCP Proxy), JSON/HTML Import & Quick-Log

**Priority:** P0  
**E2E Spec:** [`e2e/cuj-02-receipt-ingestion-and-sync.spec.ts`](../e2e/cuj-02-receipt-ingestion-and-sync.spec.ts)  
**Related ADRs:** [ADR-01](../adr/ADR-01-architecture-and-lidl-ingestion.md), [ADR-02](../adr/ADR-02-verification-and-ci-parity.md), [ADR-04](../adr/ADR-04-two-tier-formal-verification.md)

## Goal
Allow users to ingest Lidl Romania receipts reliably via their deployed GCP Cloud Function proxy (Lidl Plus mobile refresh token OR MLA web cookie), offline JSON/HTML file/paste import, or manual quick-purchase entry — with idempotent deduplication, crash-safe recovery, and live in-place forecast updates.

## User Flow
1. User opens the **Sync & Import** view.
2. **GCP Proxy Sync (Lidl Plus Mobile API):** User enters their GCP Cloud Function URL, optional **Proxy Access Key** (household passphrase sent via `X-Proxy-Access-Key` header when the Cloud Function has `PROXY_ACCESS_KEY` enabled), and Lidl Plus refresh token (or completes the guided PKCE code-exchange helper), then taps **Sync Receipts**.
   - If the Cloud Function rejects a missing/incorrect access key with HTTP `401`, the UI surfaces a clear error banner without touching Lidl.
   - The serialized coalescing coordinator sends an incremental sync request with `knownIds` through `fetchWithTimeout`.
   - New receipts with `itemsLine` are parsed, persisted to IndexedDB, and the dashboard/badge updates live in place without reloading.
   - Re-syncing identical receipts reports 0 duplicates added (write-idempotent).
3. **Lidl RO MLA Cookie Diagnostic:** If syncing via `mla_cookie` mode returns Romanian `type: 0 / NATIVE` summary-only receipts (`htmlPrintedReceipt: null`), the UI stores the receipt summaries AND displays a clear diagnostic notice explaining that Lidl RO web omits line items and recommending Lidl Plus mobile token sync for itemized depletion forecasting.
4. **Phase-Split Failure Recovery:** If a multi-batch sync persists batch 1 to IndexedDB and fails on batch 2, the coordinator reloads persisted batch-1 receipts in `finally`, surfaces a recoverable error state, and retries from the fresh DB checkpoint without duplicating batch 1.
5. **Offline JSON / HTML Import & Manual Quick-Log:** Users can paste/upload Lidl JSON (`itemsLine` or `htmlPrintedReceipt`) or log a quick manual purchase (e.g., `"Lapte 3.5% 1L"`, qty `2`) and immediately see forecasts update in place.

## Edge Cases
- Double-tapping **Sync Receipts** is guarded synchronously and coalesces follow-up triggers without overlapping network calls.
- Runs reliably under `4×` slow-CPU throttling (`mobile-slow-cpu`).

## Acceptance Criteria
- [ ] Syncing through a mocked GCP proxy URL sends `X-Proxy-Access-Key` when configured, surfaces `401` rejections cleanly, and imports itemized Lidl Plus receipts live in place.
- [ ] Re-syncing the same receipts imports 0 duplicates.
- [ ] MLA `NATIVE`-only response displays the Romanian web-portal diagnostic message cleanly.
- [ ] Phase-2 sync failure still reflects persisted Phase-1 receipts in the UI and succeeds cleanly on retry.
- [ ] Pasting Lidl JSON and submitting manual quick-log both update pantry forecasts immediately and survive reload.
