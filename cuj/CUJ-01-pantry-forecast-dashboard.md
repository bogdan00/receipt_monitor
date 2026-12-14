# CUJ-01: Pantry Depletion Forecast Dashboard & Smart Shopping List

**Priority:** P0  
**E2E Spec:** [`e2e/cuj-01-pantry-forecast-dashboard.spec.ts`](../e2e/cuj-01-pantry-forecast-dashboard.spec.ts)  
**Related ADRs:** [ADR-01](../adr/ADR-01-architecture-and-lidl-ingestion.md), [ADR-03](../adr/ADR-03-persistence-and-schema-evolution.md), [ADR-04](../adr/ADR-04-two-tier-formal-verification.md)

## Goal
Let household members immediately see which Lidl staples (milk, eggs, bread, yogurt, coffee, etc.) are running out or overdue, filter and search the pantry, adjust their shopping horizon, check off items on an auto-generated shopping list, and toggle between light and OLED dark themes without flash or horizontal overflow.

## User Flow
1. On first launch with an empty database, the dashboard displays an onboarding empty state with clear actions to **Load Sample Romanian Pantry** (synthetic data) or **Sync / Import Lidl Receipts**.
2. Clicking **Load Sample Romanian Pantry** populates realistic Romanian Lidl receipt history (milk / *Lapte Pilos 3.5%*, eggs / *Ouă proaspete*, sourdough bread, yogurt, bananas, coffee, etc.) and immediately renders the forecast dashboard in place.
3. Staples are grouped/sorted by urgency (`Overdue`, `Running Out Soon`, `Running Low`, `Stocked`, `Learning`, `Inactive`) with predicted runout date, days remaining, estimated remaining quantity, cadence (`every ~X days`), and confidence indicator. Within `Overdue`, staples are sorted by **overdue days ascending** (`Out today`, `1d overdue`, `2d overdue`, …) so freshly depleted everyday staples appear first.
4. Users can filter by urgency chip (`All`, `Need Soon`, `On Deal`, `Stocked`, `Learning`, `Inactive`) or by tapping the compact KPI tiles, or search by Romanian/English product name (e.g., `"Lapte"`). Searching also surfaces matching inactive/seasonal items so users can find and pin them anytime.
5. Users can adjust the **Shopping Horizon** (1–14 days), **Max Overdue Limit** (`30`, `60`, `90` default, `180`, `365` days overdue, or `Off`), and **Regular Staples Cadence / Max Days Between Buys** (`14`, `30`, `45`, `60` default, `90`, `180` days, or `All frequencies / No limit`) in **Settings** or inside the collapsible **Filters** drawer on the **Shopping List** tab (kept collapsed by default so items due appear immediately above the fold); changes update Pantry and Shopping List live and persist across reloads.
6. Unpinned items that are either overdue by more than the Max Overdue Limit (default **90 days**) OR bought less frequently than the Max Days Between Buys (default **60 days** — including old one-time purchases older than that window) automatically move into the quiet `Inactive` bucket (unless the user explicitly marked them **Out Now** or **Pinned** them).
7. **Active Lidl Offers & Personal Coupons Highlighting:**
   - Active weekly Lidl store offers and/or personal Lidl Plus coupons are **automatically checked** via `/offers` when opening or returning to the app whenever the local cache is empty, from a previous calendar day, older than 6 hours, or after connecting Lidl Plus / completing a sync (with a compact inline **Refresh Deals** action in Pantry and inside Shopping List **Filters**). Cached deals serve instantaneously offline without redundant network calls while fresh.
   - Matching household staples are highlighted in place across **Pantry**, **Shopping List**, and **Product Detail**:
     - **Pantry Dashboard** displays an **`On Deal (N)`** filter chip (scoped to active staples) and renders highlighted discount badges (e.g., `-31% · 14.99 lei` or `Coupon -20%`) directly on matching staple cards.
     - **Shopping List** highlights due staples that are currently on sale or have a Lidl Plus coupon, displays any active cart-wide vouchers (e.g., `20 LEI off receipt`) inline in the compact header card, and surfaces a **Stock Up — On Sale Now** section for regular staples that are currently discounted even if not yet due.
     - **Product Detail** lists every matched active/upcoming offer and coupon with promo price vs regular price, validity dates, and whether a Lidl Plus coupon is already **Activated ✓** or still needs activation in the Lidl Plus app.
8. Users can toggle between **Light** and **Pitch OLED** themes in the header/settings; the selected theme persists across reloads with zero flash.

## Edge Cases
- Compact mobile (`360×740`) layout has zero horizontal overflow and all visible text inputs have `font-size >= 16px` (preventing iOS focus zoom).
- Recent single-purchase items (within the configured cadence window) display `Learning` (`insufficient_data`) instead of fabricated runout dates; older one-time purchases beyond the cadence window move to `Inactive`.
- Infrequent recurring items (e.g. bought once every 100 days) are hidden from active Pantry and Shopping List when the cadence limit is below 100 days, and reappear immediately when the user raises the limit, chooses `All frequencies`, or pins the staple.
- Setting the limits to `Off` (`0`) restores all overdue / infrequent items into active alerts and the Shopping List live in place.
- Expired offers are automatically excluded; culinary mismatches (e.g. pickled cucumbers vs fresh cucumbers, Mascarpone vs sliced cheese) never attach false deal badges.

## Acceptance Criteria
- [ ] Empty state renders cleanly and loads sample pantry in place with milk and household staples forecasted.
- [ ] Overdue items sort by overdue days ascending (most recently depleted first) and never exceed the configured max overdue limit unless pinned.
- [ ] Infrequent items (avg interval > configured max cadence days) move to `Inactive`, update live when the setting changes, persist across reload, and can be restored via Pin.
- [ ] Search and urgency filters (including `Inactive` and `On Deal`) update the displayed staple list accurately.
- [ ] Fetching active Lidl offers & coupons highlights matching staples live on Pantry, Shopping List (including cart vouchers & Stock-Up deals), and Product Detail, and persists cached deals across reload.
- [ ] Adjusting the shopping horizon, max overdue limit, and max cadence updates the auto-generated Shopping List count and items live and persists across reload.
- [ ] Pinning an inactive staple restores it into active alerts immediately.
- [ ] Checking off an item on the Shopping List updates its checked state cleanly.
- [ ] Theme toggle persists `data-theme` across page reload.
