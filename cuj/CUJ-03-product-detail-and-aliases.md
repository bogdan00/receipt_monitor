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
   - **Interactive Price History Graph (`RON / unit`):**
     - Plots normalized unit price (`RON/L`, `RON/kg`, or `RON/pc`) chronologically (`oldest → newest`) with Min / Avg / Max summary stats and trend delta badge.
     - When multiple similar items are grouped or manually merged (e.g., `Ardei` combining `Ardei Rosu` + `Ardei Capia`, or merged milk brands), renders **multiple distinct color-coded lines** on the shared time & price axes with an interactive variant color legend so users can compare variant prices side-by-side.
     - Tapping any data point or legend item highlights that purchase and displays its exact date, normalized unit price, discount savings (if any), and variant name.
   - **Why Inactive & Forecast Debug Details:** When an item is classified as `Inactive`, the banner explains the exact reason (overdue limit vs. regular-staples cadence limit vs. stale one-off). A collapsible **Forecast & Grouping Debug** section reveals canonical key, clustering method, raw vs. outlier-trimmed intervals, burn rate, and a 1-tap **Copy Debug JSON** action.
   - Quick stock actions: **Mark Out Now** (sets remaining stock to `0` and marks urgency `Overdue`), **Bought Today (+1)** (records an immediate restock anchor and recalculates runout forward), and **Pin** / **Ignore from Forecast** toggles.
3. **Smart Similar-Item Clustering (Automatic, Reversible):**
   - Enabled by default (toggleable under **Settings → Forecast & Appearance → Smart Similar-Item Grouping**).
   - Equivalent household staples bought under different varieties, brands, pack sizes, or Lidl barcodes automatically cluster into a single combined depletion forecast — for example, `Ardei rosu` + `Ardei capia` + `Ardei gras` combine under **Ardei**, `Rosii` + `Rosii cherry` combine under **Rosii**, egg packs combine under **Oua**, bread loaves combine under **Paine**, deli ham/prosciutto SKUs combine under **Sunca / Prosciutto**, and cheeses combine under **Cascaval / Branza Feliata**, **Telemea / Feta**, and **Mozzarella** (using cadence-anchored projection whenever a family mixes weighed `kg` and packaged `pcs` SKUs) — while distinct culinary or dietary variants (`Ardei iute` vs `Ardei gras`, `Sos de rosii` vs `Rosii`, `Chifle pentru hamburger` vs `Paine`, `Crema de telemea` vs `Telemea`, `Apa plata` vs `Apa minerala`, `Lapte Bio` vs `Pilos Lapte`) stay separate.
   - Pantry cards display a variant count indicator (`2 variants`, `3 variants`), and searching Pantry matches any grouped variant's name (searching `"capia"` surfaces the `Ardei` card).
   - Opening the clustered staple's **Product Detail** sheet lists all **Auto-Grouped Variants** with their individual purchase counts and a one-tap **Keep Separate** button to exclude any specific SKU from auto-clustering (reversible via **Re-enable Auto-Grouping** on that SKU's detail sheet).
4. **AI Categorization & Grouping (Vertex AI Gemini, Cached Permanently per SKU):**
   - Enabled by default when a proxy URL is configured (toggleable under **Settings → Forecast & Appearance → AI Categorization & Grouping (Gemini)**).
   - Sends **only** unseen anonymized product names and units (never barcodes, prices, dates, stores, or credentials) in bounded batches, caches results permanently in IndexedDB (`llmCatalog`), and updates Pantry categories and staple groupings live in place.
   - Automatically runs on newly synced unseen SKUs after Lidl sync, and exposes manual **Categorize with AI** (unclassified SKUs only; 0 calls when already cached) and **Re-classify All** controls with live batch progress.
   - Falls back seamlessly to local deterministic categorization and clustering when offline, disabled, or if the AI endpoint is unavailable; manual aliases and **Keep Separate** exclusions always take precedence.
5. **Manual Alias Merge:** In the Product Detail view, the user selects another product (e.g., `Lapte Bio 3.5%`) to merge into the current staple.
   - All historical purchases from both SKUs combine into one unified consumption timeline and forecast immediately in place.
   - Manual alias rules always take precedence over AI and deterministic clustering and persist across page reloads.

## Edge Cases
- Ignoring a staple removes it from active depletion alerts and the shopping list while keeping it recoverable under "Show ignored".
- Unmerging a manual alias or tapping **Keep Separate** on an auto-clustered variant restores both staples cleanly without losing original receipt line items.
- Turning **Smart Similar-Item Grouping** or **AI Categorization** off in Settings immediately updates the Pantry live without losing cached classifications or manual `ProductAlias` merges.
- Flat prices (all purchases at the exact same price), single-purchase items, or zero-price manual entries render cleanly without NaN coordinates or broken SVG axes.

## Acceptance Criteria
- [ ] Opening Product Detail displays purchase history, unit prices, consumption cadence, and an interactive SVG Price History Graph with Min/Avg/Max stats and tappable data points.
- [ ] Grouped or merged staples render multiple color-coded lines (one per variant) and a color legend on the Price History Graph.
- [ ] Clicking **Mark Out Now** immediately transitions the staple to `Overdue` / `0` remaining and adds it to the Shopping List; persists across reload.
- [ ] Similar produce/staple variants (e.g., `Ardei Rosu` and `Ardei Capia`) automatically cluster into one combined forecast (`Ardei`), show a variant count badge, match variant-name search, and can be separated with **Keep Separate** (persisting across reload) or toggled globally in Settings.
- [ ] Running **Categorize with AI** classifies unseen SKUs via `/classify`, updates categories & staple groups live in place, persists across reload, issues 0 redundant calls on already-classified SKUs, and degrades cleanly when turned off.
- [ ] Merging two milk products manually combines their purchase counts and updates the forecast live in place and across reload.
- [ ] Toggling **Ignore** hides the item from active alerts without deleting underlying receipts.


