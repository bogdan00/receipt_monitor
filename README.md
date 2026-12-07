# Receipt Monitor — Lidl RO Pantry Depletion Forecaster (PWA + GCP Proxy)

An offline-first, mobile-first Progressive Web App (**React + TypeScript + Vite + IndexedDB**) paired with a stateless **Google Cloud Function (Node 22)** proxy that ingests Lidl Romania receipts and forecasts when household staples (milk, eggs, bread, yogurt, coffee, etc.) will run out.

## How `https://www.lidl.ro/mla/` Works (Technical Findings)
1. **OIDC + PKCE + reCAPTCHA Enterprise:** `https://www.lidl.ro/mla/` redirects to `https://accounts.lidl.com` (`client_id=romaniaretailclient`, `redirect_uri=https://www.lidl.ro/user-api/signin-oidc`, PKCE `S256`).
2. **Romanian Web Portal Limitation (`type: 0 / NATIVE`):** Once logged in on `www.lidl.ro`, `GET /mre/api/v1/tickets?country=RO&page={n}` returns paginated receipt summaries (`id`, `date`, `totalAmount`, `articlesCount`, `store`, `isHtml`, `badges`). **For Romania, every receipt has `isHtml: false`**, and `GET /mre/api/v1/tickets/{id}?country=RO&languageCode=ro-RO` returns `{"type": 0, "ticket": { "htmlPrintedReceipt": null }}` (`NATIVE`), directing web users to the mobile app.
3. **Full Itemized Receipts (`tickets.lidlplus.com`):** Full itemized lines (`itemsLine[]` with product name, EAN barcode `codeInput`, quantity, weight flag, unit price, and Lidl Plus discounts) are served by `https://tickets.lidlplus.com/api/v2/RO/tickets` using an OAuth2 PKCE `refresh_token` (`client_id=LidlPlusNativeClient`, `scope=openid profile offline_access lpprofile lpapis`).
4. **Stateless GCP Proxy (`gcp-function/`):** Because Lidl APIs do not send third-party CORS headers, the included stateless GCP Cloud Function relays `/oauth/exchange` and `/sync` (supporting both `lidl_plus` mobile tokens and `mla_cookie` web sessions) without storing any credentials server-side.

## Features
- **EWMA Pantry Depletion Forecaster:** Exponentially weighted consumption rate (`units/day`) scaling proportionally for multi-pack buys (e.g., 4L vs 2L milk), with predicted runout date, days remaining, confidence level, and urgent shopping list.
- **SKU Normalization & Alias Merging:** Automatically normalizes Romanian pack sizes (`1L`, `500g`, `10 buc`, `6x1.5L`) and merges products by barcode (`codeInput`), plus manual alias merging (e.g., combining `Lapte Bio` and `Pilos Lapte`).
- **Offline-First & Zero-Flash Themes:** IndexedDB persistence, Service Worker offline support, `light` & `pitch-oled` dark themes, JSON/HTML import, manual quick-log, and JSON backup export.
- **Engineered with `dev_practices`:** CUJ-first & ADR-backed specs ([`cuj/`](./cuj/README.md), [`adr/`](./adr/README.md)), Two-Tier Shared-IR Formal Verification (Tier 1 BFS + mounted `useSyncCoordinator` hook conformance + Tier 2 Z3 SMT unbounded induction), compile-time `Required<Entity>` field-preservation sentinels, zero-retry multi-profile Playwright E2E (`mobile`, `mobile-compact`, `mobile-slow-cpu` 4× throttled), and journey-scoped Git hooks.

## Quick Start

```bash
npm install
npm run dev           # Local PWA dev server
npm run precheck      # Full typecheck -> unit & Tier 1 formal -> Tier 2 Z3 -> build -> Playwright E2E
```

See [`gcp-function/README.md`](./gcp-function/README.md) for deploying the stateless GCP Cloud Function proxy.
