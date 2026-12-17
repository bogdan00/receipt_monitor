# CUJ-02: Lidl RO Receipt Sync (GCP Proxy), JSON/HTML Import & Quick-Log

**Priority:** P0  
**E2E Spec:** [`e2e/cuj-02-receipt-ingestion-and-sync.spec.ts`](../e2e/cuj-02-receipt-ingestion-and-sync.spec.ts)  
**Related ADRs:** [ADR-01](../adr/ADR-01-architecture-and-lidl-ingestion.md), [ADR-02](../adr/ADR-02-verification-and-ci-parity.md), [ADR-04](../adr/ADR-04-two-tier-formal-verification.md)

## Goal
Allow non-technical mobile users (with zero browser DevTools) to connect their Lidl Plus account and ingest Lidl Romania receipts cleanly via guided Email/Phone + Password + 2FA sign-in, remembered on-device sessions, 1-time `#pair=` household device pairing, or offline file/JSON import & manual quick-purchase entry — with idempotent deduplication, crash-safe recovery, and live in-place forecast updates.

## User Flow
1. User opens the **Sync** view on their phone.
2. **Non-Technical Mobile Sign-In (Primary):**
   - When not yet connected, user sees a plain-English **Sign in to Lidl Plus** card (Email/Phone, Password, Country defaulting to Romania `RO`, and **"Keep me signed in on this phone"** enabled by default). Technical fields (Cloud Function URL, Access Key, API Mode, MLA Cookie, PKCE, raw JSON paste) stay hidden inside a collapsed **Advanced & Developer Settings** drawer.
   - Tapping **Sign In & Sync** calls `POST /auth/login` through the stateless GCP proxy (password is sent once over HTTPS and never persisted).
   - If Lidl requires 2-step verification (SMS or email code), the UI switches cleanly to a **6-digit verification code** prompt (`POST /auth/mfa`).
   - On success, the refresh token is saved obfuscated on-device (when "Keep me signed in" is checked) and receipt sync starts automatically.
   - If Lidl blocks automatic login with a CAPTCHA / anti-bot check (`422 captcha_blocked`), the UI stops cleanly (no CAPTCHA bypass) and displays a plain-English fallback banner guiding the user to Quick-Log, Receipt File Import, or Manual / Desktop Pairing.
3. **Connected State & Household Device Pairing:**
   - Once connected, the card shows a green **Connected to Lidl Plus** state with a single primary **Sync Receipts** button, a **Pair Another Phone** action (creates a `#pair=` URL fragment that never leaves the device/browser and strips immediately from the address bar on load), and a **Disconnect** button that clears the saved session.
   - Reloading the app keeps the user signed in automatically; Lidl's rotated `refresh_token` is updated on-device after every sync.
4. **GCP Proxy Sync, Access Key Enforcement & Phase-Split Recovery:**
   - If the Cloud Function rejects a missing/incorrect `X-Proxy-Access-Key` with HTTP `401`, the UI surfaces a clear error banner without touching Lidl.
   - The serialized coalescing coordinator sends incremental sync requests with `knownIds` through `fetchWithTimeout`; while syncing, both the Sync card and the sticky header display a live progress bar (`role="progressbar"`) showing indeterminate connecting state on batch 1 and determinate batch/percentage/receipt counts as pages complete. New receipts with `itemsLine` persist to IndexedDB and update forecasts live in place without reloading.
   - Re-syncing identical receipts reports 0 duplicates added (write-idempotent).
   - If a multi-batch sync persists batch 1 to IndexedDB and fails on batch 2, the coordinator reloads persisted batch-1 receipts in `finally`, surfaces a recoverable error state, and retries from the fresh DB checkpoint without duplicating batch 1.
5. **Lidl RO MLA Cookie Diagnostic (Advanced):** If syncing via `mla_cookie` mode returns Romanian `type: 0 / NATIVE` summary-only receipts (`htmlPrintedReceipt: null`), the UI stores the receipt summaries AND displays a clear diagnostic notice recommending Lidl Plus mobile sync for itemized depletion forecasting.
6. **Forecast & Appearance Settings:** The Settings tab centralizes household preferences (Light / Pitch OLED theme, Shopping Horizon, Max Overdue Limit, Regular Staples Max Cadence, Smart Similar-Item Grouping, and Lidl Country) alongside Sync, Quick-Log Purchase, and Backup & Data (`Save Backup`, `Restore Backup File`, `Export Debug Report` — secret-free forecast & grouping diagnostics JSON, `Load Sample Pantry`, `Clear All Local Data`).
7. **App Version, Install App (PWA), Update Now & Changelog:** The **App & Updates** card displays the deployed build version string, a readable **Changelog** ("What's New"), an **Update Now** button that checks `version.json` (`cache: 'no-store'`) and updates the Service Worker without touching IndexedDB or saved Lidl sessions, and an **Install App** action when running in a browser tab (hidden behind an **Installed App ✓** badge once running standalone):
   - When signed in to Lidl Plus, tapping **Install App (Keep Login)** encodes the obfuscated Lidl Plus session (`#pair=` with `autoSync: true`) into BOTH a dynamic `data:application/manifest+json` `<link rel="manifest">` (`start_url` carrying the fragment, with stable `id`) AND `window.history.replaceState` on the current URL — so adding the app to the Home Screen (iOS Safari) or Dock (macOS Safari) carries the login across Safari's isolated WebKit storage container!
   - On Chromium browsers (Android/Desktop Chrome, Edge), tapping **Install App** triggers the native `beforeinstallprompt` install dialog directly.
   - On first launch of the newly installed PWA, the app consumes the `#pair=` bootstrap fragment once, saves the Lidl Plus session locally, records its fingerprint in `localStorage` so future cold boots of the bookmarked `start_url` NEVER overwrite a newer rotated refresh token, strips `#pair=` from the address bar, and automatically starts syncing receipts & active deals.
8. **Quick-Log Purchase & Offline Import:** Users can log a manual corner-store purchase (e.g., `"Lapte 3.5% 1L"`, qty `2`) via the collapsible **Quick-Log Purchase** drawer or upload/paste a Lidl JSON/HTML receipt file and immediately see forecasts update in place.

## Edge Cases
- Double-tapping **Sync Receipts** or **Sign In & Sync** is guarded synchronously and coalesces follow-up triggers without overlapping network calls.
- Opening a `#pair=` URL fragment saves the paired token obfuscated locally and strips the fragment from `window.location.hash` immediately so it does not linger in browser history.
- Re-launching an installed iOS/macOS PWA whose bookmarked `start_url` still carries the original `#pair=` fragment ignores the already-consumed fragment so Lidl's rotated refresh token is never clobbered.
- Tapping **Update Now** while offline reports an offline notice gracefully without clearing caches or crashing.
- Runs reliably under `4×` slow-CPU throttling (`mobile-slow-cpu`).

## Acceptance Criteria
- [ ] Mobile Email + Password sign-in supports 2FA code verification (`POST /auth/login` → `mfa_required` → `POST /auth/mfa`), saves the session obfuscated on-device, triggers immediate sync, and survives reload until **Disconnect** is tapped.
- [ ] When Lidl returns `422 captcha_blocked`, the UI displays a clear non-technical fallback notice with a 1-tap path to fallbacks.
- [ ] Opening a `#pair=` fragment connects the device, strips the hash immediately, and syncs cleanly; opening an installed PWA `#pair=` (`autoSync: true`) auto-syncs on first launch and ignores the stale bookmark fragment on subsequent launches after token rotation.
- [ ] Tapping **Install App** in Settings arms the dynamic manifest `start_url` and page URL with the obfuscated `#pair=` fragment (or triggers `beforeinstallprompt` when supported), displays platform install guidance, and allows disarming/clearing the URL fragment cleanly.
- [ ] Syncing through a mocked GCP proxy URL sends `X-Proxy-Access-Key` when configured, displays a live progress bar advancing across batches while syncing, surfaces `401` rejections cleanly, handles phase-2 failures with live phase-1 persistence, and re-syncs with 0 duplicates.
- [ ] MLA `NATIVE`-only response displays the Romanian web-portal diagnostic message cleanly.
- [ ] Pasting Lidl JSON and submitting manual quick-log both update pantry forecasts immediately and survive reload.
- [ ] Settings tab displays Forecast & Appearance controls, the current app version string, an expandable Changelog, an Install App action, and a working **Update Now** button.
