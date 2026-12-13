# Receipt Monitor

**Know when you're going to run out of milk — straight from your Lidl receipts.**

Open the app: https://bogdan00.github.io/receipt_monitor/

## Why
Pantry apps fail because nobody wants to scan groceries twice — once at checkout and again when the carton is empty. If you already scan Lidl Plus at the register, your receipt history already knows how fast your household goes through staples. Receipt Monitor reads that history and turns it into simple, honest runout forecasts.

## What It Does
- **Predicts runout dates automatically:** Tracks staples like milk, eggs, bread, yogurt, fruit, and coffee from your Lidl receipts and shows what's overdue, running out soon, or still stocked.
- **Scales with how much you buy:** Bought 4L of milk instead of your usual 2L? Your predicted runout date adjusts proportionally.
- **Adapts to your household:** Weights recent purchases more heavily than old ones, so forecasts shift naturally when routines change.
- **Builds your shopping list for you:** Pick your shopping window (e.g. next 5 days) and get an auto-updated checklist of everything due before your next trip.
- **Handles real-world shopping:**
  - Merge different brands/SKUs of the same staple (e.g. *Pilos Lapte* + *Lapte Bio*) into one combined milk forecast.
  - Tap **Mark Out Now** or **Bought Today** anytime to keep predictions grounded in reality.
  - Quick-log a corner-store buy in seconds, or ignore one-off items so they never clutter your alerts.
  - Browse past receipts and spot unit-price changes over time.

## Why It's Good
- **No manual upkeep:** Sync your Lidl Plus receipts and your pantry updates itself.
- **Private by default:** No accounts, no tracking, and no cloud database — your receipts stay on your own device, and you can export a full backup anytime.
- **Installable & works offline:** Add it to your phone's Home Screen (light and pitch-black OLED dark modes) and check your shopping list even with zero signal in the store.
- **Instant preview:** Tap **Load Sample Pantry** on first open to test everything before connecting your Lidl account.

---

*For developers: see [`cuj/`](./cuj/README.md), [`adr/`](./adr/README.md), [`gcp-function/README.md`](./gcp-function/README.md), and [`AGENTS.md`](./AGENTS.md).*
