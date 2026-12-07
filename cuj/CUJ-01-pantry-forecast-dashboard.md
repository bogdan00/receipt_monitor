# CUJ-01: Pantry Depletion Forecast Dashboard & Smart Shopping List

**Priority:** P0  
**E2E Spec:** [`e2e/cuj-01-pantry-forecast-dashboard.spec.ts`](../e2e/cuj-01-pantry-forecast-dashboard.spec.ts)  
**Related ADRs:** [ADR-01](../adr/ADR-01-architecture-and-lidl-ingestion.md), [ADR-03](../adr/ADR-03-persistence-and-schema-evolution.md), [ADR-04](../adr/ADR-04-two-tier-formal-verification.md)

## Goal
Let household members immediately see which Lidl staples (milk, eggs, bread, yogurt, coffee, etc.) are running out or overdue, filter and search the pantry, adjust their shopping horizon, check off items on an auto-generated shopping list, and toggle between light and OLED dark themes without flash or horizontal overflow.

## User Flow
1. On first launch with an empty database, the dashboard displays an onboarding empty state with clear actions to **Load Sample Romanian Pantry** (synthetic data) or **Sync / Import Lidl Receipts**.
2. Clicking **Load Sample Romanian Pantry** populates realistic Romanian Lidl receipt history (milk / *Lapte Pilos 3.5%*, eggs / *Ouă proaspete*, sourdough bread, yogurt, bananas, coffee, etc.) and immediately renders the forecast dashboard in place.
3. Staples are grouped/sorted by urgency (`Overdue`, `Running Out Soon`, `Running Low`, `Stocked`, `Learning`) with predicted runout date, days remaining, estimated remaining quantity, cadence (`every ~X days`), and confidence indicator.
4. Users can filter by urgency chip or search by Romanian/English product name (e.g., `"Lapte"`).
5. Users can adjust the **Shopping Horizon** (1–14 days) and switch to the **Shopping List** tab to view all staples projected to run out within the horizon, check off bought items, and copy the list.
6. Users can toggle between **Light** and **Pitch OLED** themes in the header/settings; the selected theme persists across reloads with zero flash.

## Edge Cases
- Compact mobile (`360×740`) layout has zero horizontal overflow and all visible text inputs have `font-size >= 16px` (preventing iOS focus zoom).
- Single-purchase items display `Learning` (`insufficient_data`) instead of fabricated runout dates.

## Acceptance Criteria
- [ ] Empty state renders cleanly and loads sample pantry in place with milk and household staples forecasted.
- [ ] Search and urgency filters update the displayed staple list accurately.
- [ ] Adjusting the shopping horizon updates the auto-generated Shopping List count and items live.
- [ ] Checking off an item on the Shopping List updates its checked state cleanly.
- [ ] Theme toggle persists `data-theme` across page reload.
