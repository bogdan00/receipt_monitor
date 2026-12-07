# Customer User Journeys (CUJs)

Every user-facing feature in **Receipt Monitor** is specified here before implementation and backed 1-to-1 by a Playwright E2E spec in [`e2e/`](../e2e/) (enforced by `src/__tests__/repoInvariants.test.ts`).

| ID | Priority | Journey | E2E Spec | Related ADRs |
| --- | --- | --- | --- | --- |
| [CUJ-01](./CUJ-01-pantry-forecast-dashboard.md) | P0 | Pantry Depletion Forecast Dashboard & Smart Shopping List | [`e2e/cuj-01-pantry-forecast-dashboard.spec.ts`](../e2e/cuj-01-pantry-forecast-dashboard.spec.ts) | [ADR-01](../adr/ADR-01-architecture-and-lidl-ingestion.md), [ADR-03](../adr/ADR-03-persistence-and-schema-evolution.md), [ADR-04](../adr/ADR-04-two-tier-formal-verification.md) |
| [CUJ-02](./CUJ-02-receipt-ingestion-and-sync.md) | P0 | Lidl RO Receipt Sync (GCP Proxy), JSON/HTML Import & Quick-Log | [`e2e/cuj-02-receipt-ingestion-and-sync.spec.ts`](../e2e/cuj-02-receipt-ingestion-and-sync.spec.ts) | [ADR-01](../adr/ADR-01-architecture-and-lidl-ingestion.md), [ADR-02](../adr/ADR-02-verification-and-ci-parity.md), [ADR-04](../adr/ADR-04-two-tier-formal-verification.md) |
| [CUJ-03](./CUJ-03-product-detail-and-aliases.md) | P0 | Product Detail, Stock Overrides & Alias Merging | [`e2e/cuj-03-product-detail-and-aliases.spec.ts`](../e2e/cuj-03-product-detail-and-aliases.spec.ts) | [ADR-03](../adr/ADR-03-persistence-and-schema-evolution.md) |
| [CUJ-04](./CUJ-04-receipts-explorer-and-offline-pwa.md) | P1 | Receipts Explorer, Backup Export & Offline Compact-Mobile Resilience | [`e2e/cuj-04-receipts-explorer-and-offline-pwa.spec.ts`](../e2e/cuj-04-receipts-explorer-and-offline-pwa.spec.ts) | [ADR-01](../adr/ADR-01-architecture-and-lidl-ingestion.md), [ADR-02](../adr/ADR-02-verification-and-ci-parity.md), [ADR-03](../adr/ADR-03-persistence-and-schema-evolution.md) |
