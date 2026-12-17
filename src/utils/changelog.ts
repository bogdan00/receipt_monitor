/**
 * User-facing release changelog displayed inside Settings -> App & Updates.
 * Keep entries concise, plain-English, and ordered newest-first.
 */

export interface ChangelogEntry {
  readonly id: string;
  readonly date: string;
  readonly title: string;
  readonly highlights: readonly string[];
}

export const CHANGELOG_ENTRIES: readonly ChangelogEntry[] = [
  {
    id: '2026-12-17-install-pwa-with-session',
    date: '2026-12-17',
    title: 'Install as App (PWA) with Automatic Login Carry-Over',
    highlights: [
      'Added an Install App (Keep Login) button in Settings → App & Updates so you can install Receipt Monitor to your Home Screen or Dock without signing in again.',
      'Solves Safari isolated Web App storage (iOS Add to Home Screen & macOS Add to Dock) by attaching an obfuscated #pair= bootstrap token to both the dynamic manifest and URL bar, then automatically syncing your receipts on first launch.',
      'Protects rotated Lidl Plus refresh tokens on every subsequent cold launch of the installed app and adds a crisp 180×180 Home Screen icon.',
    ],
  },
  {
    id: '2026-12-14-streamlined-mobile-ui',
    date: '2026-12-14',
    title: 'Streamlined Mobile UI & Less Clutter',
    highlights: [
      'Shopping List now puts your items right at the top: collapsed duplicated horizon/cadence/overdue dropdowns behind a compact Filters toggle and merged cart vouchers cleanly into the header card.',
      'Pantry folds deals status into a single inline row inside Search & Filters, turns the 3 summary counters into clickable filters, hides the Ignored chip when empty, and strips noisy confidence labels from cards.',
      'Settings collapses Quick-Log Purchase behind a 1-tap toggle, removes the duplicate Country picker when signed out, and tucks Debug JSON & Sample Pantry into Advanced.',
    ],
  },
  {
    id: '2026-12-14-active-lidl-offers-and-coupons',
    date: '2026-12-14',
    title: 'Active Lidl Offers & Personal Coupons Highlighting',
    highlights: [
      'Automatically checks active & upcoming weekly Lidl store offers plus your personal Lidl Plus coupons when you open or return to the app (refreshing every 6 hours or on a new day) and caches them offline in IndexedDB.',
      'Highlights matching staples with discount badges (e.g. -31% · 14.99 lei or Coupon -20%) across Pantry, Shopping List, and Product Detail — including coupon activation status and cart-wide vouchers.',
      'Added an On Deal filter chip on Pantry and a Stock Up section on the Shopping List so you never miss a discount on regular household staples.',
    ],
  },
  {
    id: '2026-12-14-vertex-ai-gemini-categorization',
    date: '2026-12-14',
    title: 'AI Product Categorization & Staple Grouping (Vertex AI Gemini)',
    highlights: [
      'Unseen Lidl product names can now be classified automatically by Vertex AI Gemini (gemini-3.5-flash-lite, EU region) via your GCP proxy into clean grocery categories and household staple groups.',
      'Only anonymized product names and units are sent (never prices, dates, barcodes, or store locations), and results are cached permanently per item in IndexedDB so known items stay 100% offline with zero repeat LLM calls.',
      'Manual overrides, manual merges, and Keep Separate exclusions always take precedence, and local deterministic categorization remains active as a seamless offline fallback.',
    ],
  },
  {
    id: '2026-12-14-bread-ham-cheese-clustering',
    date: '2026-12-14',
    title: 'Unified Bread, Ham & Cheese Staple Grouping',
    highlights: [
      'Added household staple clustering for Bread (Paine Durum, Paine cu maia, Paine multiseminte, Sandwich Toast → Paine), Deli Ham (Sunca + Prosciutto Cotto → Sunca / Prosciutto), Sliced/Hard Cheese (Cascaval, Branza feliata, Gouda → Cascaval / Branza Feliata), Telemea / Feta, and Mozzarella.',
      'Fixed Bakery, Dairy, and Meat & Fish categorization for Painea Campionilor, Gouda, Feta, Prosciutto, and other European Lidl labels so staples stay active and show accurately on your Shopping List.',
      'Protected runout projections for mixed-unit staple families (e.g., weighed kg ham combined with packaged pcs prosciutto) by anchoring to EWMA trip cadence instead of averaging incompatible units.',
    ],
  },
  {
    id: '2026-12-14-eggs-outlier-trimming-and-debug-export',
    date: '2026-12-14',
    title: 'Better Egg Grouping, Outlier-Gap Protection & Debug Export',
    highlights: [
      'Brand-prefixed and glued egg labels (e.g., La Provincia Oua, Agroland Oua, Albert 10Oua) now cluster into Oua, and 10/30-egg pack counts normalize automatically even for already-stored receipts.',
      'Extreme vacation or off-Lidl gaps are now trimmed when computing cadence for recurring staples so a past hiatus no longer marks active staples like Eggs as Inactive.',
      'Added exact Why Inactive explanations, a collapsible Forecast & Grouping Debug inspector inside Product Detail, and a secret-free Export Debug Report button in Settings.',
    ],
  },
  {
    id: '2026-12-13-price-history-graphs',
    date: '2026-12-13',
    title: 'Interactive Multi-Line Price History Graphs',
    highlights: [
      'Tapping any staple now shows an interactive unit price graph (RON/L, RON/kg, or RON/pc) with Min / Avg / Max stats, trend delta badge, and tappable purchase points.',
      'When multiple variants are grouped or merged (e.g., Ardei Rosu + Ardei Capia), each variant plots as its own color-coded line with an interactive legend so you can compare prices side-by-side.',
    ],
  },
  {
    id: '2026-12-13-smart-similar-item-clustering',
    date: '2026-12-13',
    title: 'Smart Similar-Item Clustering',
    highlights: [
      'Automatically groups equivalent produce varieties and staple pack sizes into one unified forecast (e.g., Ardei Rosu + Ardei Capia -> Ardei, Rosii + Rosii Cherry -> Rosii, and equivalent dairy/pantry pack sizes).',
      'Protects distinct items (like Ardei Iute, Sos de Rosii, Apa Minerala vs Plata, or Bio dairy) from false merges, lets you search by any variant name, and gives you 1-tap Keep Separate controls inside Product Detail plus a global toggle in Settings.',
    ],
  },
  {
    id: '2026-12-13-regular-staples-frequency',
    date: '2026-12-13',
    title: 'Regular Staples Frequency Filter',
    highlights: [
      'Added a configurable Regular Staples Only (Max Days Between Buys) filter in Settings & Shop (default 60 days; options from 14 days to No limit).',
      'Infrequent items (e.g. bought once every 100 days) and old one-off buys automatically move to Inactive so Pantry and Shopping List stay focused on items you buy regularly.',
    ],
  },
  {
    id: '2026-12-13-settings-updates',
    date: '2026-12-13',
    title: 'Reorganized Settings, App Updates & Changelog',
    highlights: [
      'Grouped Forecast & Appearance settings (Theme, Shopping Horizon, Max Overdue Limit, Country) into one clean Settings screen alongside Sync, Quick-Log, and Backup.',
      'Added live build version string, What’s New changelog, and a 1-tap Update Now button that checks for new deploys and refreshes cached PWA assets without touching your receipts.',
    ],
  },
  {
    id: '2026-12-13-overdue-sort-and-cap',
    date: '2026-12-13',
    title: 'Smarter Overdue Sorting & Configurable 90-Day Cap',
    highlights: [
      'Sorted overdue staples by overdue days ascending (1d, 2d, 3d…) so freshly depleted essentials appear first instead of stale items.',
      'Added a configurable Max Overdue Limit (default 90 days) that moves older/seasonal items into a quiet Inactive filter; pin any staple to keep it active.',
    ],
  },
  {
    id: '2026-12-13-sync-progress',
    date: '2026-12-13',
    title: 'Live Multi-Batch Sync Progress Bars',
    highlights: [
      'Added a live progress bar with batch count, synced receipt count, and percentage inside Sync, plus a slim top bar under the header so you can browse while syncing.',
    ],
  },
  {
    id: '2026-12-13-lidl-ro-v3-speed',
    date: '2026-12-13',
    title: 'Faster Lidl Romania Sync & SGR Voucher Filtering',
    highlights: [
      'Switched Lidl Plus receipt details to fetch v3 directly (eliminating failed v2 requests and speeding up full syncs by ~40%).',
      'Filtered out negative-amount SGR bottle-return vouchers and refund lines so they do not appear as pantry items.',
      'Added exponential backoff, jitter, and circuit-breaker resilience on transient Lidl upstream errors.',
    ],
  },
  {
    id: '2026-12-12-mobile-pairing-oled',
    date: '2026-12-12',
    title: 'Mobile-First Pairing & Pitch OLED Theme',
    highlights: [
      'Added 1-tap #pair= household device pairing and remembered on-device sessions with automatic token rotation.',
      'Added true-black Pitch OLED dark theme with zero flash on reload and offline-first IndexedDB storage.',
    ],
  },
];
