# ADR-01: Offline-First PWA & Stateless GCP Proxy for Lidl RO Receipts

**Status:** Accepted  
**Related CUJs:** [CUJ-01](../cuj/CUJ-01-pantry-forecast-dashboard.md), [CUJ-02](../cuj/CUJ-02-receipt-ingestion-and-sync.md), [CUJ-04](../cuj/CUJ-04-receipts-explorer-and-offline-pwa.md)

## Context
Live inspection of `https://www.lidl.ro/mla/` revealed three critical technical facts about Lidl Romania's receipt infrastructure:

1. **OIDC + PKCE + reCAPTCHA Enterprise:** `https://www.lidl.ro/mla/` redirects to `https://accounts.lidl.com` (`client_id=romaniaretailclient`, `redirect_uri=https://www.lidl.ro/user-api/signin-oidc`, `scope=openid profile Lidl.Authentication offline_access`, PKCE `S256`) protected by Google reCAPTCHA Enterprise.
2. **Romanian Web MLA Limitation (`type: 0 / NATIVE`):** Once authenticated on `www.lidl.ro`, `GET /mre/api/v1/tickets?country=RO&page={n}` returns paginated receipt summaries (`id`, `date`, `totalAmount`, `articlesCount`, `store`, `isHtml`, `badges`), **but for Romania every receipt has `isHtml: false`**. Calling `GET /mre/api/v1/tickets/{id}?country=RO&languageCode=ro-RO` returns `{"type": 0, "ticket": { "id": null, "htmlPrintedReceipt": null }}` (`N.NATIVE`), instructing web users to open the Lidl Plus mobile app.
3. **Full Itemized Lines via Lidl Plus Mobile API (`tickets.lidlplus.com`):** Full itemized lines (`itemsLine[]` with product name, barcode `codeInput`, quantity, unit price, weight flag, and discounts) are served by `https://tickets.lidlplus.com/api/v2/RO/tickets` using an OAuth2 PKCE token issued for `client_id=LidlPlusNativeClient` (`scope=openid profile offline_access lpprofile lpapis`).
4. **Browser CORS & Cookie Restrictions:** Neither `www.lidl.ro` nor `tickets.lidlplus.com` / `accounts.lidl.com` exposes permissive CORS headers to third-party origins, so a browser PWA cannot fetch Lidl APIs directly without a proxy.

## Decision
1. **Frontend:** Build a zero-dependency-runtime, offline-first React + TypeScript + Vite PWA (`src/`) deployable statically to GitHub Pages (respecting `import.meta.env.BASE_URL` / `VITE_BASE_PATH`) or any static host, storing all receipts, products, aliases, and overrides locally in IndexedDB.
2. **Stateless GCP Cloud Function Proxy (`gcp-function/`):** Provide a deployable Node 22 Google Cloud Function (2nd Gen) acting as a CORS-enabled stateless relay with zero server-side credential persistence:
   - `POST /oauth/exchange`: Exchanges a Lidl Plus PKCE callback code (`com.lidlplus.app://callback?code=...`) + `code_verifier` at `https://accounts.lidl.com/connect/token` for an `access_token` and 30-day `refresh_token`.
   - `POST /sync` (mode `lidl_plus`): Refreshes an access token from `refresh_token`, incrementally fetches new pages from `tickets.lidlplus.com/api/v2/{country}/tickets`, fetches full itemized details (`itemsLine` / `htmlPrintedReceipt`) only for receipts not yet in `knownIds`, and returns normalized + raw receipts plus the rotated `refresh_token`.
   - `POST /sync` (mode `mla_cookie`): Accepts a `www.lidl.ro` session `Cookie` header, fetches paginated summaries from `www.lidl.ro/mre/api/v1/tickets?country={country}&page={n}`, fetches HTML details for `isHtml: true` receipts, and explicitly flags `type === 0` (`NATIVE`) receipts so the PWA surfaces a clear Romanian MLA diagnostic banner rather than silently failing.
3. **Zero-Backend Fallback Modes:** The PWA also works 100% offline with JSON/HTML receipt import, manual quick-purchase entry, and an embedded synthetic sample pantry dataset.

## System Invariants
- All production HTTP requests in `src/api/` and `src/sync/` MUST go through [`src/utils/fetchWithTimeout.ts`](../src/utils/fetchWithTimeout.ts) (zero raw `fetch()`).
- Proxy endpoint resolution MUST check `window.__RECEIPT_MONITOR_PROXY_URL__` before `import.meta.env.VITE_LIDL_PROXY_URL` and local user config so E2E runs never leak live network traffic.
- Credentials (`refresh_token`, `Cookie`, PKCE `code`) MUST NEVER be committed to git, logged to console, or stored in URL query strings.
- The GCP Cloud Function MUST validate CORS origin allowlists (when configured), bound outbound request timeouts, and never persist user tokens to disk.
- When `PROXY_ACCESS_KEY` is configured on the GCP Cloud Function, all `POST` routes (`/sync`, `/oauth/exchange`) MUST verify the `X-Proxy-Access-Key` request header using constant-time comparison and reject unauthorized callers with HTTP `401` before issuing any outbound request to Lidl. `PROXY_ACCESS_KEY` MUST NEVER appear in cleartext in `VITE_*` env vars or compiled `dist/` assets (encoded via build-time XOR-masked `virtual:proxy-key`, with optional obfuscated `localStorage` override).
- All GCP Cloud Function deployment parameters (`functionName`, `region`, `runtime`, `memory`, `timeoutSeconds`, `maxInstances`, `concurrency`, `allowedOrigins`) MUST live in [`gcp-function/deploy.config.json`](../gcp-function/deploy.config.json) and be consumed directly by [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) so CI deploys both the Cloud Function (via keyless Workload Identity Federation or SA fallback) and wires its resulting HTTPS URI into the GitHub Pages PWA build automatically.

## Consequences & Trade-offs
- **Pros:** Keeps user receipt history private and local-first on-device while cleanly overcoming browser CORS and Romania's web-portal `NATIVE` receipt limitation via a tiny, cheap, stateless Cloud Function.
- **Cons:** Users wanting direct one-tap mobile sync must deploy the GCP Cloud Function once and complete one interactive Lidl Plus PKCE login per ~30-day refresh window (or use offline JSON import).
