/**
 * Canonical persisted & domain data models for Receipt Monitor.
 *
 * Schema-evolution rule (ADR-03):
 * Whenever adding or changing any optional field on a persisted entity below,
 * update the compile-time `Required<Entity>` sentinel in
 * `src/__tests__/modelFieldPreservation.test.ts` and never reconstruct entities
 * field-by-field — always spread `...existing` via `src/domain/entityMutations.ts`.
 */

export type AppThemeId = 'light' | 'pitch-oled';

export type ReceiptSource =
  | 'lidl_plus_api'
  | 'lidl_mla_web'
  | 'json_import'
  | 'manual'
  | 'sample';

export type SyncStatus =
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'partial_error'
  | 'error';

export type DepletionUrgency =
  | 'overdue'
  | 'out_soon'
  | 'running_low'
  | 'stocked'
  | 'inactive'
  | 'insufficient_data';

export type ForecastConfidence = 'high' | 'medium' | 'low';

export type BaseUnit = 'L' | 'kg' | 'pcs';

export type LidlSyncMode = 'lidl_plus' | 'mla_cookie';

export interface ReceiptItem {
  /** Stable line identifier within the receipt */
  id: string;
  /** Raw product name printed on the Lidl receipt */
  rawName: string;
  /** Cleaned display name */
  displayName: string;
  /** Canonical product key (barcode-first if available, otherwise normalized name) */
  productKey: string;
  /** EAN / PLU barcode from Lidl Plus `codeInput`, when available */
  barcode?: string;
  /** Number of packs or kg weight purchased */
  quantity: number;
  /** True when sold by weight (kg) */
  isWeight: boolean;
  /** Normalized pack volume/weight per unit (e.g., 1 for 1L, 0.5 for 500g) */
  packSize: number;
  /** Base unit for consumption math */
  unit: BaseUnit;
  /** Shelf unit price before Lidl Plus coupon discount */
  unitPrice: number;
  /** Total paid for this line after discounts */
  lineTotal: number;
  /** Discount applied to this line (positive number = savings) */
  discount: number;
}

export interface Receipt {
  /** Deterministic receipt ID (Lidl ticket ID or generated local ID) */
  id: string;
  /** Original ticket ID from Lidl, if sourced from Lidl */
  sourceId?: string;
  /** Immutable content-addressed fingerprint (excludes updatedAt/notes) */
  contentHash: string;
  /** ISO-8601 purchase timestamp */
  purchasedAt: string;
  /** Store display label or code */
  storeName: string;
  /** Currency code (default RON) */
  currency: string;
  /** Final paid total */
  totalAmount: number;
  /** Total Lidl Plus savings on this receipt */
  totalDiscount: number;
  /** Number of articles reported by receipt header/summary */
  articlesCount: number;
  /** Parsed line items (may be empty for Lidl RO web NATIVE-only summaries) */
  items: ReceiptItem[];
  /** False when Lidl RO web returned type=0 (NATIVE) without itemized lines */
  isNativeOnlySummary: boolean;
  /** Ingestion source */
  source: ReceiptSource;
  /** Optional user note */
  notes?: string;
  /** Creation epoch ms */
  createdAt: number;
  /** Last metadata update epoch ms */
  updatedAt: number;
}

export interface TrackedProduct {
  /** Canonical productKey */
  productKey: string;
  /** User-customizable display name */
  displayName: string;
  /** Optional category tag (e.g. Dairy, Bakery, Coffee) */
  category?: string;
  /** Pin to top of dashboard */
  pinned: boolean;
  /** Hide from active depletion alerts & shopping list */
  ignored: boolean;
  /** Checked off on the current shopping list */
  checkedOnShoppingList: boolean;
  /** Optional user manual override of remaining quantity (in base units) */
  manualRemainingQty?: number;
  /** Epoch ms when manualRemainingQty was recorded */
  manualRemainingUpdatedAt?: number;
  /** Epoch ms when user explicitly marked item as ran out */
  markedOutAt?: number;
  /** Optional user override for average days per unit */
  customCadenceDays?: number;
  /** Opt this SKU out of automatic similar-item clustering */
  excludeFromClustering?: boolean;
  /** Optional user note */
  notes?: string;
  /** Last update epoch ms */
  updatedAt: number;
}

export interface ProductAlias {
  /** Source productKey being merged into targetKey */
  fromKey: string;
  /** Target canonical productKey */
  intoKey: string;
  /** Epoch ms when alias was created */
  mergedAt: number;
  /** Optional reason/note */
  note?: string;
}

export interface SyncCheckpoint {
  /** Singleton key ('primary') */
  id: string;
  /** Current persisted sync lifecycle status */
  status: SyncStatus;
  /** Last successful sync timestamp (epoch ms) */
  lastSyncedAt?: number;
  /** Last sync mode used */
  lastMode?: LidlSyncMode;
  /** Count of native-only RO summary receipts encountered in last sync */
  nativeOnlyCount: number;
  /** Number of receipts imported in the last completed run */
  lastImportedCount: number;
  /** Human-readable error message when status is error/partial_error */
  lastError?: string;
  /** Last update epoch ms */
  updatedAt: number;
}

export interface PurchaseObservation {
  receiptId: string;
  purchasedAt: string;
  timestampMs: number;
  /** Quantity in normalized base units (e.g. total Liters, total kg, or total pcs) */
  baseQuantity: number;
  rawQuantity: number;
  unit: BaseUnit;
  unitPrice: number;
  lineTotal: number;
  discount: number;
  storeName: string;
  rawName: string;
}

export interface ClusteredVariant {
  productKey: string;
  displayName: string;
  purchaseCount: number;
}

export interface LlmProductClassification {
  /** Canonical productKey */
  productKey: string;
  /** Raw product name normalized at classification time */
  sourceName: string;
  /** Standardized grocery category from Vertex AI allowlist */
  category: string;
  /** Canonical Romanian household staple family title, or null for distinct/standalone items */
  stapleGroup: string | null;
  /** Clean human-readable product title */
  cleanName?: string;
  /** Vertex AI model ID that generated this classification */
  model: string;
  /** Prompt/schema version for future cache refreshes */
  schemaVersion: number;
  /** Epoch ms when classified */
  classifiedAt: number;
}

export type InactiveReason = 'overdue_cap' | 'infrequent_cadence' | 'stale_one_off';

export type ClusterMethod =
  | 'llm_staple_group'
  | 'staple_family'
  | 'token_similarity'
  | 'manual_alias'
  | 'standalone';

export interface ForecastDebugInfo {
  baseUrgency: DepletionUrgency;
  inactiveReason: InactiveReason | null;
  clusterMethod: ClusterMethod;
  clusterFamilyLabel: string | null;
  llmModel: string | null;
  sameDayEventCount: number;
  rawIntervalsDays: number[];
  usedIntervalsDays: number[];
  skippedOutlierIntervalsDays: number[];
  daysSinceLastPurchase: number;
  overdueDays: number;
  inactiveCutoffDays: number;
  maxCadenceDays: number;
}

export interface ProductForecast {
  productKey: string;
  displayName: string;
  category: string;
  unit: BaseUnit;
  barcodes: string[];
  mergedKeys: string[];
  /** Auto-grouped similar SKU variants combined into this forecast (length >= 2 when clustered) */
  clusteredVariants: ClusteredVariant[];
  /** True when this SKU was explicitly excluded from auto-clustering by the user */
  excludeFromClustering: boolean;
  /** Specific explanation when urgency === 'inactive' */
  inactiveReason: InactiveReason | null;
  /** Structured forecast & grouping diagnostics for debugging */
  debug: ForecastDebugInfo;
  pinned: boolean;
  ignored: boolean;
  checkedOnShoppingList: boolean;
  purchaseCount: number;
  lastPurchasedAt: string;
  lastPurchaseQty: number;
  lastUnitPrice: number;
  avgUnitPrice: number;
  /** Estimated consumption rate in base units per day (always >= 0) */
  dailyRate: number;
  /** Average days between purchases */
  avgIntervalDays: number | null;
  /** Estimated remaining quantity in base units (always >= 0) */
  estimatedRemaining: number;
  /** Estimated days until runout (negative = overdue, null = insufficient_data) */
  daysRemaining: number | null;
  /** Predicted runout ISO date (YYYY-MM-DD), null when insufficient_data */
  predictedRunoutDate: string | null;
  /** Progress ratio 0..1 of remaining vs last purchase/anchor stock */
  stockRatio: number;
  confidence: ForecastConfidence;
  urgency: DepletionUrgency;
  hasManualOverride: boolean;
  history: PurchaseObservation[];
}

export type LidlOfferSource = 'weekly_offer' | 'lidl_plus_coupon';

export type OfferValidityState = 'active' | 'upcoming' | 'expired';

export interface LidlOffer {
  /** Deterministic offer ID (`offer:<uuid>` or `coupon:<uuid>`) */
  id: string;
  /** Public weekly store offer vs authenticated personal Lidl Plus coupon */
  source: LidlOfferSource;
  /** Deal title from Lidl Plus API */
  title: string;
  /** Optional brand label (e.g., PILOS, MILBONA, ALESTO) */
  brand: string | null;
  /** Short discount badge text (e.g. "-31%", "-20%", "2 la preț de 1", "20 LEI") */
  discountLabel: string;
  /** Numeric percentage discount when known (e.g. 31), null for flat/bundle deals */
  discountPercent: number | null;
  /** Promotional price in local currency (null for %-only coupons) */
  price: number | null;
  /** Previous regular price before discount, if provided */
  oldPrice: number | null;
  /** Currency symbol (e.g. "lei") */
  currency: string;
  /** Packaging or unit-price subtitle (e.g. "Preț/kg: 14.58 Lei") */
  packaging: string | null;
  /** Lidl 7-digit article / product codes when provided */
  productIds: string[];
  /** Inclusive ISO start date (YYYY-MM-DD) */
  startDate: string;
  /** Inclusive ISO end date (YYYY-MM-DD) */
  endDate: string;
  /** Optional promo thumbnail URL */
  imageUrl: string | null;
  /** Coupon activation state (true/false for coupons, null for public weekly offers) */
  isActivated: boolean | null;
  /** True for receipt/cart-wide vouchers (e.g. "20 LEI off receipt") */
  isCartWide: boolean;
  /** Epoch ms when this offer snapshot was fetched */
  fetchedAt: number;
}

export interface MatchedLidlOffer {
  offer: LidlOffer;
  validity: 'active' | 'upcoming';
  matchReason: 'product_id' | 'staple_family' | 'token_similarity';
}

export interface BackupPayload {
  format: 'receipt-monitor-backup';
  version: 1;
  exportedAt: string;
  receipts: Receipt[];
  products: TrackedProduct[];
  aliases: ProductAlias[];
  llmCatalog?: LlmProductClassification[];
}
