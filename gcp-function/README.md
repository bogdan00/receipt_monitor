# Receipt Monitor — GCP Cloud Function Proxy

Stateless Google Cloud Function (2nd Gen, Node 22) providing a CORS-safe bridge between the offline-first **Receipt Monitor PWA** and Lidl's receipt APIs.

## Why a Stateless Proxy Is Needed for `lidl.ro/mla/`
1. **Browser CORS:** Neither `https://tickets.lidlplus.com` nor `https://www.lidl.ro/mre/api/v1/tickets` exposes CORS headers to third-party origins.
2. **Romania Web Portal (`lidl.ro/mla/`) Limitation:** Live inspection of `https://www.lidl.ro/mre/api/v1/tickets?country=RO` confirmed that Romanian receipts on the web portal have `isHtml: false` and return `type: 0` (`NATIVE`) with `htmlPrintedReceipt: null` (no itemized product lines). Full itemized lines (`itemsLine[]` with product name, barcode `codeInput`, quantity, price, and discounts) are served by the Lidl Plus mobile API (`https://tickets.lidlplus.com/api/v2/RO/tickets`) using an OAuth2 PKCE `refresh_token` (`client_id=LidlPlusNativeClient`, `scope=openid profile offline_access lpprofile lpapis`).

## Endpoints
- `GET /health` — Health check.
- `POST /oauth/exchange` — Exchanges a `com.lidlplus.app://callback?code=...` authorization code + `codeVerifier` for a 30-day Lidl Plus `refreshToken`.
- `POST /sync` — Incremental receipt sync supporting:
  - `mode: "lidl_plus"` (Recommended for Romania): exchanges `refreshToken`, fetches paginated summaries + itemized `itemsLine` details for receipts not in `knownIds`.
  - `mode: "mla_cookie"`: forwards a `www.lidl.ro` session `Cookie` to `/mre/api/v1/tickets`, parses HTML receipts where available, and flags Romanian `NATIVE`-only receipts with clear diagnostics.

Zero credentials are logged or persisted server-side.

## Config-as-Code Deployment via GitHub Actions (Recommended)

All deployment parameters (`functionName`, `region`, `runtime`, `memory`, `timeoutSeconds`, `maxInstances`, `concurrency`, `allowedOrigins`) live in [`deploy.config.json`](./deploy.config.json) and are consumed directly by [`.github/workflows/ci.yml`](../.github/workflows/ci.yml).

### One-Time Keyless Setup (Workload Identity Federation)
Run [`bootstrap-wif.sh`](./bootstrap-wif.sh) once from any machine signed into `gcloud`:

```bash
./gcp-function/bootstrap-wif.sh <YOUR_GCP_PROJECT_ID> bogdan00/receipt_monitor
```

This idempotent script enables the required APIs, creates a minimal-privilege deployer Service Account, binds GitHub OIDC Workload Identity Federation strictly to `bogdan00/receipt_monitor`, and sets the 3 non-secret GitHub repository variables (`GCP_PROJECT_ID`, `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_SERVICE_ACCOUNT`).

*(Alternative: instead of WIF, set repo variable `GCP_PROJECT_ID` and repo secret `GCP_SA_KEY` with a Service Account JSON key.)*

Once configured, every push to `main` (or manual **CI & Deploy** workflow dispatch):
1. Runs full verification (`typecheck`, Tier 1 formal & unit, Tier 2 Z3 SMT, production build, Playwright E2E).
2. Deploys `lidlReceiptProxy` to Google Cloud Functions (Gen 2) using `deploy.config.json` and runs a `/health` smoke check.
3. Rebuilds and deploys the PWA to **GitHub Pages** with `VITE_LIDL_PROXY_URL` automatically wired to the deployed Cloud Function URL.
