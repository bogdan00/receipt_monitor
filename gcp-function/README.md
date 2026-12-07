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

## Deploy to Google Cloud Functions (2nd Gen)

```bash
cd gcp-function
npm install
npm run build

gcloud functions deploy lidlReceiptProxy \
  --gen2 \
  --runtime=nodejs22 \
  --region=europe-west1 \
  --source=. \
  --entry-point=lidlReceiptProxy \
  --trigger-http \
  --allow-unauthenticated \
  --set-env-vars="ALLOWED_ORIGINS=https://<your-github-user>.github.io,http://localhost:5173"
```

Copy the resulting `https://...run.app` URL into the PWA's **Sync** tab (or set `VITE_LIDL_PROXY_URL` at build time).
