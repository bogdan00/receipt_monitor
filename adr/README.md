# Architectural Decision Records (ADRs)

ADRs record the technical decisions and system invariants enforced across **Receipt Monitor**. Every ADR is cross-linked with its related [CUJs](../cuj/README.md) and validated by `src/__tests__/repoInvariants.test.ts`.

| ID | Title | Status | Related CUJs |
| --- | --- | --- | --- |
| [ADR-01](./ADR-01-architecture-and-lidl-ingestion.md) | Offline-First PWA & Stateless GCP Proxy for Lidl RO Receipts | Accepted | [CUJ-01](../cuj/CUJ-01-pantry-forecast-dashboard.md), [CUJ-02](../cuj/CUJ-02-receipt-ingestion-and-sync.md) |
| [ADR-02](./ADR-02-verification-and-ci-parity.md) | Local-to-CI Verification Parity, E2E Fences & Impact Routing | Accepted | [CUJ-01](../cuj/CUJ-01-pantry-forecast-dashboard.md), [CUJ-02](../cuj/CUJ-02-receipt-ingestion-and-sync.md), [CUJ-03](../cuj/CUJ-03-product-detail-and-aliases.md), [CUJ-04](../cuj/CUJ-04-receipts-explorer-and-offline-pwa.md) |
| [ADR-03](./ADR-03-persistence-and-schema-evolution.md) | IndexedDB Persistence, Schema-Evolution Sentinels & Forecasting Model | Accepted | [CUJ-01](../cuj/CUJ-01-pantry-forecast-dashboard.md), [CUJ-03](../cuj/CUJ-03-product-detail-and-aliases.md), [CUJ-04](../cuj/CUJ-04-receipts-explorer-and-offline-pwa.md) |
| [ADR-04](./ADR-04-two-tier-formal-verification.md) | Two-Tier Shared-IR Formal Verification (BFS Conformance + Z3 SMT) | Accepted | [CUJ-01](../cuj/CUJ-01-pantry-forecast-dashboard.md), [CUJ-02](../cuj/CUJ-02-receipt-ingestion-and-sync.md) |
