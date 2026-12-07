# CUJ-04: Receipts Explorer, Backup Export & Offline Compact-Mobile Resilience

**Priority:** P1  
**E2E Spec:** [`e2e/cuj-04-receipts-explorer-and-offline-pwa.spec.ts`](../e2e/cuj-04-receipts-explorer-and-offline-pwa.spec.ts)  
**Related ADRs:** [ADR-01](../adr/ADR-01-architecture-and-lidl-ingestion.md), [ADR-02](../adr/ADR-02-verification-and-ci-parity.md), [ADR-03](../adr/ADR-03-persistence-and-schema-evolution.md)

## Goal
Let users browse all stored receipts, inspect itemized lines and Lidl Plus discounts, delete erroneous receipts with automatic forecast recalculation, export a full JSON backup, and navigate smoothly offline on compact (`360×740`) mobile screens with history-backed Back navigation.

## User Flow
1. User navigates to the **Receipts** tab, seeing receipts sorted newest-first with date, store label, item count, total (RON), and source badge (`Lidl Plus` / `MLA Web` / `Manual` / `Sample`).
2. Tapping a receipt opens the **Receipt Detail** sheet showing all line items, unit prices, quantities, and discounts.
3. Pressing browser Back (or in-app Close/Back) dismisses the sheet without leaving the PWA.
4. Deleting a receipt removes it from IndexedDB, updates the Receipts list immediately in place, and recalculates pantry forecasts accordingly.
5. Exporting local data generates a downloadable JSON backup payload containing receipts, product preferences, and alias rules.
6. Reloading the PWA with zero network access preserves all receipts, overrides, and forecasts cleanly.

## Edge Cases
- Deleting the last receipt returns cleanly to the onboarding empty state with zero console/page errors.
- All controls and sheets fit cleanly on `360×740` compact mobile viewports.

## Acceptance Criteria
- [ ] Receipts tab lists imported receipts with totals and opens itemized Receipt Detail cleanly.
- [ ] Browser `history.back()` dismisses the open Receipt Detail sheet and returns to the Receipts list.
- [ ] Deleting a receipt updates the receipt count and pantry forecast live in place and persists across reload.
- [ ] Full data export produces valid JSON backup without errors.
- [ ] Reloading offline preserves full application state on compact `360×740` viewport with zero layout violations.
