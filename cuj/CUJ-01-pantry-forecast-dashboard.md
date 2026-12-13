# CUJ-01: Pantry Depletion Forecast Dashboard & Smart Shopping List

**Priority:** P0  
**E2E Spec:** [`e2e/cuj-01-pantry-forecast-dashboard.spec.ts`](../e2e/cuj-01-pantry-forecast-dashboard.spec.ts)  
**Related ADRs:** [ADR-01](../adr/ADR-01-architecture-and-lidl-ingestion.md), [ADR-03](../adr/ADR-03-persistence-and-schema-evolution.md), [ADR-04](../adr/ADR-04-two-tier-formal-verification.md)

## Goal
Let household members immediately see which Lidl staples (milk, eggs, bread, yogurt, coffee, etc.) are running out or overdue, filter and search the pantry, adjust their shopping horizon, check off items on an auto-generated shopping list, and toggle between light and OLED dark themes without flash or horizontal overflow.

## User Flow
1. On first launch with an empty database, the dashboard displays an onboarding empty state with clear actions to **Load Sample Romanian Pantry** (synthetic data) or **Sync / Import Lidl Receipts**.
2. Clicking **Load Sample Romanian Pantry** populates realistic Romanian Lidl receipt history (milk / *Lapte Pilos 3.5%*, eggs / *Ouă proaspete*, sourdough bread, yogurt, bananas, coffee, etc.) and immediately renders the forecast dashboard in place.
3. Staples are grouped/sorted by urgency (`Overdue`, `Running Out Soon`, `Running Low`, `Stocked`, `Learning`, `Inactive`) with predicted runout date, days remaining, estimated remaining quantity, cadence (`every ~X days`), and confidence indicator.
4. Users can filter by urgency chip (`All`, `Need Soon`, `Stocked`, `Learning`, `Inactive`) or search by Romanian/English product name (e.g., `"Lapte"`). Searching also surfaces matching inactive/seasonal items so users can find and pin them anytime.
5. Users can adjust both the **Shopping Horizon** (1–14 days) and the **Inactive / Seasonal Cutoff** (`30`, `60`, `90` default, `180`, `365` days, or `Off / Never hide`) on the **Shopping List** tab to view all active staples projected to run out within the horizon, check off bought items, and copy the list.
6. Unpinned items that have not been purchased for longer than `max(cutoffDays, 4 × avgIntervalDays)` automatically move from `Overdue` / Shopping List into the quiet `Inactive` bucket (unless the user explicitly marked them **Out Now** or **Pinned** them).
7. Users can toggle between **Light** and **Pitch OLED** themes in the header/settings; the selected theme persists across reloads with zero flash.

## Edge Cases
- Compact mobile (`360×740`) layout has zero horizontal overflow and all visible text inputs have `font-size >= 16px` (preventing iOS focus zoom).
- Single-purchase items display `Learning` (`insufficient_data`) instead of fabricated runout dates.
- Slow-cadence staples (e.g. olive oil bought every 45 days) remain active for at least `4 × avgIntervalDays` even when the user chooses a shorter cutoff (e.g. 30–60 days).
- Setting the cutoff to `Off` (`0`) restores all overdue items into active alerts and the Shopping List live in place.

## Acceptance Criteria
- [ ] Empty state renders cleanly and loads sample pantry in place with milk and household staples forecasted.
- [ ] Search and urgency filters (including `Inactive`) update the displayed staple list accurately.
- [ ] Adjusting the shopping horizon and inactive cutoff updates the auto-generated Shopping List count and items live and persists across reload.
- [ ] Pinning an inactive staple restores it into active alerts immediately.
- [ ] Checking off an item on the Shopping List updates its checked state cleanly.
- [ ] Theme toggle persists `data-theme` across page reload.
