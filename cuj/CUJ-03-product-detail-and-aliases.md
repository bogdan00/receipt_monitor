# CUJ-03: Product Detail, Stock Overrides & Alias Merging

**Priority:** P0  
**E2E Spec:** [`e2e/cuj-03-product-detail-and-aliases.spec.ts`](../e2e/cuj-03-product-detail-and-aliases.spec.ts)  
**Related ADRs:** [ADR-03](../adr/ADR-03-persistence-and-schema-evolution.md)

## Goal
Let users inspect a staple's purchase history and unit price trend, correct the current pantry state ("Ran out today", "Restocked", or manual quantity override), pin/ignore staples, and merge distinct Lidl SKUs (e.g., two milk brands) into a single combined depletion forecast.

## User Flow
1. From the Pantry Dashboard, the user taps any tracked staple (e.g., `Lapte 3.5%`) to open its **Product Detail** sheet/view (pushed to browser history so Back closes it cleanly).
2. The detail view shows:
   - Predicted runout date, days remaining, daily burn rate, average interval, confidence, and purchase history table (date, quantity, unit price, discount).
   - Quick stock actions: **Mark Out Now** (sets remaining stock to `0` and marks urgency `Overdue`), **Bought Today (+1)** (records an immediate restock anchor and recalculates runout forward), and **Pin** / **Ignore from Forecast** toggles.
3. **Alias Merge:** In the Product Detail view, the user selects another product (e.g., `Lapte Bio 3.5%`) to merge into the current staple.
   - All historical purchases from both SKUs combine into one unified consumption timeline and forecast immediately in place.
   - Merged alias rules persist across page reloads.

## Edge Cases
- Ignoring a staple removes it from active depletion alerts and the shopping list while keeping it recoverable under "Show ignored".
- Unmerging an alias restores both staples cleanly without losing original receipt line items.

## Acceptance Criteria
- [ ] Opening Product Detail displays purchase history, unit prices, and consumption cadence.
- [ ] Clicking **Mark Out Now** immediately transitions the staple to `Overdue` / `0` remaining and adds it to the Shopping List; persists across reload.
- [ ] Merging two milk products combines their purchase counts and updates the forecast live in place and across reload.
- [ ] Toggling **Ignore** hides the item from active alerts without deleting underlying receipts.
