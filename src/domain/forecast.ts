/**
 * Pantry Depletion Forecasting Engine (ADR-03 & ADR-04).
 *
 * Uses an exponentially weighted consumption-rate model (EWMA, decay = 0.7)
 * across canonical purchase intervals so multi-pack buys scale predicted runout
 * proportionally while recent household consumption shifts adapt rapidly.
 */

import type {
  BaseUnit,
  ClusteredVariant,
  ClusterMethod,
  DepletionUrgency,
  ForecastConfidence,
  ForecastDebugInfo,
  InactiveReason,
  LlmProductClassification,
  ProductAlias,
  ProductForecast,
  PurchaseObservation,
  Receipt,
  TrackedProduct,
} from '../types/models';
import { classifyDepletionUrgency, isOverdueSortedAscending } from '../utils/statusClassifier';
import { extractPackInfo, inferCategory, resolveCanonicalKey } from './normalization';
import { buildProductClusterPlan, type ClusterCandidate } from './productClustering';

const MS_PER_DAY = 86_400_000;
const EWMA_DECAY = 0.7;
const MIN_INTERVAL_DAYS = 0.5;
const MAX_INTERVAL_DAYS = 180;
const SAME_DAY_MERGE_WINDOW_MS = 12 * 3_600_000;

export const DEFAULT_INACTIVE_CUTOFF_DAYS = 90;
export const MIN_INACTIVE_CUTOFF_DAYS = 14;
export const MAX_INACTIVE_CUTOFF_DAYS = 365;

export const DEFAULT_MAX_CADENCE_DAYS = 60;
export const MIN_MAX_CADENCE_DAYS = 7;
export const MAX_MAX_CADENCE_DAYS = 180;

export interface ForecastOptions {
  /** Reference "now" timestamp in epoch ms */
  nowMs?: number;
  /** Shopping horizon in days (default 5) */
  horizonDays?: number;
  /**
   * Max overdue limit in days (default 90; 0 disables aging).
   * Unpinned staples overdue by more than `cutoffDays` move from Overdue into
   * the quiet `'inactive'` tier so stale items never exceed the configured overdue cap.
   */
  inactiveCutoffDays?: number;
  /**
   * Regular staples cadence limit in days (default 60; 0 disables frequency filtering).
   * Unpinned staples bought less often than every `maxCadenceDays` (avgIntervalDays > maxCadenceDays,
   * or single-purchase items unpurchased for > maxCadenceDays) move into `'inactive'`.
   */
  maxCadenceDays?: number;
  /**
   * Automatically cluster similar staple variants (e.g., "Ardei rosu" + "Ardei capia" -> "Ardei").
   * Defaults to true; per-SKU `excludeFromClustering` opt-outs are always respected.
   */
  enableSmartClustering?: boolean;
  /** Permanently cached AI SKU classifications from IndexedDB (`llmCatalog`) */
  llmCatalog?: readonly LlmProductClassification[];
  /** Apply cached AI categories & staple groups (default true; falls back to deterministic rules when false/uncached) */
  enableLlmClassification?: boolean;
}

/**
 * Clamps the user-configured max overdue cutoff days:
 * `<= 0` disables dormancy aging (`0`); positive values clamp to `[14, 365]`.
 */
export function clampInactiveCutoffDays(days: number): number {
  if (!Number.isFinite(days)) return DEFAULT_INACTIVE_CUTOFF_DAYS;
  const rounded = Math.round(days);
  if (rounded <= 0) return 0;
  return Math.max(MIN_INACTIVE_CUTOFF_DAYS, Math.min(MAX_INACTIVE_CUTOFF_DAYS, rounded));
}

/**
 * Clamps the user-configured regular-staples max cadence (days between buys):
 * `<= 0` disables frequency filtering (`0`); positive values clamp to `[7, 180]`.
 */
export function clampMaxCadenceDays(days: number): number {
  if (!Number.isFinite(days)) return DEFAULT_MAX_CADENCE_DAYS;
  const rounded = Math.round(days);
  if (rounded <= 0) return 0;
  return Math.max(MIN_MAX_CADENCE_DAYS, Math.min(MAX_MAX_CADENCE_DAYS, rounded));
}

/**
 * Determines whether an overdue staple exceeds the configured max overdue limit
 * and should age out into the dormant/seasonal `'inactive'` tier.
 * Pinned staples and staples explicitly marked "Out Now" after their last purchase stay active.
 */
export function isDormantStaple(params: {
  overdueDays: number;
  cutoffDays: number;
  pinned: boolean;
  markedOutAfterPurchase: boolean;
}): boolean {
  if (params.pinned || params.markedOutAfterPurchase) return false;
  const safeCutoff = clampInactiveCutoffDays(params.cutoffDays);
  if (safeCutoff <= 0) return false;
  const safeOverdue = Number.isFinite(params.overdueDays) ? Math.max(0, params.overdueDays) : 0;
  return safeOverdue > safeCutoff;
}

/**
 * Determines whether a staple is purchased too infrequently to show among active
 * regular staples (avgIntervalDays > maxCadenceDays, or single-purchase items older
 * than maxCadenceDays). Pinned staples and explicit "Mark Out Now" items stay active.
 */
export function isInfrequentStaple(params: {
  avgIntervalDays: number | null;
  daysSinceLastPurchase: number;
  maxCadenceDays: number;
  pinned: boolean;
  markedOutAfterPurchase: boolean;
}): boolean {
  if (params.pinned || params.markedOutAfterPurchase) return false;
  const safeMax = clampMaxCadenceDays(params.maxCadenceDays);
  if (safeMax <= 0) return false;
  if (params.avgIntervalDays !== null && Number.isFinite(params.avgIntervalDays)) {
    return params.avgIntervalDays > safeMax;
  }
  const safeSince = Number.isFinite(params.daysSinceLastPurchase)
    ? Math.max(0, params.daysSinceLastPurchase)
    : 0;
  return safeSince > safeMax;
}

/**
 * Pure bounded numeric step matching `src/formal/specs/forecastMathSpec.ts`:
 * Given initial stock `stock >= 0`, consumption `rate >= 0` (units/day),
 * and `elapsedDays >= 0`, computes non-negative remaining stock and days remaining.
 */
export function projectStockDepletion(
  stock: number,
  dailyRate: number,
  elapsedDays: number,
): { estimatedRemaining: number; daysRemaining: number; stockRatio: number } {
  const safeStock = Number.isFinite(stock) && stock > 0 ? stock : 0;
  const safeRate = Number.isFinite(dailyRate) && dailyRate > 0 ? dailyRate : 0;
  const safeElapsed = Number.isFinite(elapsedDays) && elapsedDays > 0 ? elapsedDays : 0;

  if (safeRate <= 0) {
    return {
      estimatedRemaining: safeStock,
      daysRemaining: safeStock > 0 ? MAX_INTERVAL_DAYS : 0,
      stockRatio: safeStock > 0 ? 1 : 0,
    };
  }

  const rawRemaining = safeStock - safeRate * safeElapsed;
  const estimatedRemaining = Math.max(0, Math.round(rawRemaining * 100) / 100);
  // Allow negative daysRemaining to express how many days overdue the staple is
  const daysRemaining = Math.round((rawRemaining / safeRate) * 10) / 10;
  const stockRatio =
    safeStock > 0 ? Math.max(0, Math.min(1, estimatedRemaining / safeStock)) : 0;

  return { estimatedRemaining, daysRemaining, stockRatio };
}

/**
 * Classifies depletion urgency from daysRemaining and shopping horizon.
 */
export function computeUrgency(
  daysRemaining: number | null,
  horizonDays: number,
): DepletionUrgency {
  if (daysRemaining === null || !Number.isFinite(daysRemaining)) {
    return 'insufficient_data';
  }
  const safeHorizon = Math.max(1, Math.min(30, Math.round(horizonDays)));
  if (daysRemaining <= 0) return 'overdue';
  if (daysRemaining <= 2) return 'out_soon';
  if (daysRemaining <= safeHorizon) return 'running_low';
  return 'stocked';
}

interface AggregatedBucket {
  canonicalKey: string;
  barcodes: Set<string>;
  mergedKeys: Set<string>;
  latestDisplayName: string;
  latestTimestamp: number;
  unit: BaseUnit;
  observations: PurchaseObservation[];
  clusteredVariants: ClusteredVariant[];
  clusterFamilyLabel?: string;
  clusterMethod: ClusterMethod;
}

function resolveBucketDisplayName(
  prefDisplayName: string | undefined,
  clusterFamilyLabel: string | undefined,
  llmCleanName: string | undefined,
  latestDisplayName: string,
): string {
  if (prefDisplayName && prefDisplayName.trim()) {
    return prefDisplayName;
  }
  if (clusterFamilyLabel && clusterFamilyLabel.trim()) {
    return clusterFamilyLabel;
  }
  if (llmCleanName && llmCleanName.trim()) {
    return llmCleanName;
  }
  return latestDisplayName;
}

function resolveBucketCategory(
  prefCategory: string | undefined,
  llmCategory: string | undefined,
  fallbackDisplayName: string,
): string {
  if (prefCategory && prefCategory.trim()) {
    return prefCategory;
  }
  if (llmCategory && llmCategory.trim()) {
    return llmCategory;
  }
  return inferCategory(fallbackDisplayName);
}

export interface UnclassifiedCatalogItem {
  productKey: string;
  sourceName: string;
  unit: BaseUnit;
}

/**
 * Collects unique canonical receipt SKUs that do not yet have a cached AI classification
 * (or all SKUs when `includeAlreadyClassified` is true for a manual Re-classify All).
 */
export function collectUnclassifiedCatalogItems(
  receipts: readonly Receipt[],
  aliases: readonly ProductAlias[],
  llmCatalog: readonly LlmProductClassification[],
  includeAlreadyClassified: boolean = false,
): { totalUnique: number; classifiedCount: number; pending: UnclassifiedCatalogItem[] } {
  const cachedKeys = new Set(llmCatalog.map((c) => c.productKey));
  const latestByKey = new Map<string, { ts: number; sourceName: string; unit: BaseUnit }>();

  for (const receipt of receipts) {
    if (receipt.items.length === 0) continue;
    const ts = new Date(receipt.purchasedAt).getTime();
    const safeTs = Number.isFinite(ts) ? ts : 0;
    for (const item of receipt.items) {
      const canonicalKey = resolveCanonicalKey(item.productKey, aliases);
      const existing = latestByKey.get(canonicalKey);
      if (!existing || safeTs >= existing.ts) {
        latestByKey.set(canonicalKey, {
          ts: safeTs,
          sourceName: item.rawName || item.displayName,
          unit: item.unit,
        });
      }
    }
  }

  let classifiedCount = 0;
  const pending: UnclassifiedCatalogItem[] = [];
  for (const [productKey, info] of latestByKey.entries()) {
    const isCached = cachedKeys.has(productKey);
    if (isCached) classifiedCount += 1;
    if (includeAlreadyClassified || !isCached) {
      pending.push({
        productKey,
        sourceName: info.sourceName,
        unit: info.unit,
      });
    }
  }

  pending.sort((a, b) => a.productKey.localeCompare(b.productKey));
  return {
    totalUnique: latestByKey.size,
    classifiedCount,
    pending,
  };
}

function computeMedian(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Trims extreme vacation / other-store gaps (e.g. a 90d summer hiatus in a staple
 * normally bought every 7–14d) when there are >= 4 intervals, while leaving truly
 * consistent infrequent staples (e.g. [100d, 100d, 100d, 100d]) untouched.
 */
function filterOutlierIntervalGaps(
  pairs: ReadonlyArray<{ dtDays: number; rate: number }>,
): {
  used: Array<{ dtDays: number; rate: number }>;
  skippedDays: number[];
} {
  if (pairs.length < 4) {
    return { used: [...pairs], skippedDays: [] };
  }
  const medianDt = computeMedian(pairs.map((p) => p.dtDays));
  const outlierCapDays = Math.max(45, medianDt * 3);

  const used: Array<{ dtDays: number; rate: number }> = [];
  const skippedDays: number[] = [];
  for (const pair of pairs) {
    if (pair.dtDays > outlierCapDays) {
      skippedDays.push(Math.round(pair.dtDays * 10) / 10);
    } else {
      used.push(pair);
    }
  }
  if (used.length === 0) {
    return { used: [...pairs], skippedDays: [] };
  }
  return { used, skippedDays };
}

function resolveEffectivePackSize(
  rawName: string,
  isWeight: boolean,
  storedPackSize: number,
  storedUnit: BaseUnit,
): number {
  // Live-upgrade legacy stored "10 Oua" / "30 Oua" / "10Oua" items that were persisted as 1 pcs
  if (!isWeight && storedUnit === 'pcs' && storedPackSize === 1) {
    const parsed = extractPackInfo(rawName, false);
    if (parsed.unit === 'pcs' && parsed.packSize > 1) {
      return parsed.packSize;
    }
  }
  return storedPackSize;
}

function determineInactiveReason(params: {
  dormantOverdue: boolean;
  infrequent: boolean;
  avgIntervalDays: number | null;
}): InactiveReason | null {
  if (params.dormantOverdue) return 'overdue_cap';
  if (!params.infrequent) return null;
  if (params.avgIntervalDays !== null) return 'infrequent_cadence';
  return 'stale_one_off';
}

/**
 * Aggregates same-day visits (within 12h) into a single purchase event so
 * two same-day stops don't create a spurious 0.1-day interval.
 */
function collapseSameDayEvents(sortedAsc: PurchaseObservation[]): Array<{
  timestampMs: number;
  baseQuantity: number;
}> {
  const events: Array<{ timestampMs: number; baseQuantity: number }> = [];
  for (const obs of sortedAsc) {
    const prev = events[events.length - 1];
    if (prev && obs.timestampMs - prev.timestampMs <= SAME_DAY_MERGE_WINDOW_MS) {
      prev.baseQuantity += obs.baseQuantity;
      prev.timestampMs = Math.max(prev.timestampMs, obs.timestampMs);
    } else {
      events.push({ timestampMs: obs.timestampMs, baseQuantity: obs.baseQuantity });
    }
  }
  return events;
}

function addDaysIso(baseMs: number, days: number): string {
  const target = new Date(baseMs + Math.round(days * MS_PER_DAY));
  return target.toISOString().slice(0, 10);
}

function applySmartClusteringToBuckets(
  rawBuckets: Map<string, AggregatedBucket>,
  trackedMap: ReadonlyMap<string, TrackedProduct>,
  llmMap: ReadonlyMap<string, LlmProductClassification>,
): Map<string, AggregatedBucket> {
  const excludedKeys = new Set<string>();
  for (const [key, pref] of trackedMap.entries()) {
    if (pref.excludeFromClustering) {
      excludedKeys.add(key);
    }
  }

  const candidates: ClusterCandidate[] = [];
  for (const bucket of rawBuckets.values()) {
    const pref = trackedMap.get(bucket.canonicalKey);
    const llm = llmMap.get(bucket.canonicalKey);
    const displayName = resolveBucketDisplayName(
      pref?.displayName,
      undefined,
      llm?.cleanName,
      bucket.latestDisplayName,
    );
    const category = resolveBucketCategory(pref?.category, llm?.category, displayName);
    candidates.push({
      productKey: bucket.canonicalKey,
      displayName,
      category,
      unit: bucket.unit,
      purchaseCount: bucket.observations.length,
      latestTimestamp: bucket.latestTimestamp,
      llmClassified: llm !== undefined,
      llmStapleGroup: llm ? llm.stapleGroup : undefined,
    });
  }

  const plan = buildProductClusterPlan(candidates, excludedKeys);
  const clustered = new Map<string, AggregatedBucket>();

  for (const bucket of rawBuckets.values()) {
    const repKey = plan.keyToClusterRep.get(bucket.canonicalKey) ?? bucket.canonicalKey;
    const existing = clustered.get(repKey);
    if (!existing) {
      const autoMethod = plan.clusterMethodByRep.get(repKey);
      const clusterMethod: ClusterMethod = autoMethod ?? bucket.clusterMethod;
      clustered.set(repKey, {
        canonicalKey: repKey,
        barcodes: new Set(bucket.barcodes),
        mergedKeys: new Set(bucket.mergedKeys),
        latestDisplayName: bucket.latestDisplayName,
        latestTimestamp: bucket.latestTimestamp,
        unit: bucket.unit,
        observations: [...bucket.observations],
        clusteredVariants: plan.clusterVariantsByRep.get(repKey) ?? [],
        clusterFamilyLabel: plan.clusterDisplayName.get(repKey),
        clusterMethod,
      });
      if (bucket.canonicalKey !== repKey) {
        clustered.get(repKey)!.mergedKeys.add(bucket.canonicalKey);
      }
      continue;
    }

    for (const bc of bucket.barcodes) existing.barcodes.add(bc);
    for (const mk of bucket.mergedKeys) existing.mergedKeys.add(mk);
    if (bucket.canonicalKey !== repKey) {
      existing.mergedKeys.add(bucket.canonicalKey);
    }
    if (bucket.latestTimestamp >= existing.latestTimestamp) {
      existing.latestTimestamp = bucket.latestTimestamp;
      existing.latestDisplayName = bucket.latestDisplayName;
      existing.unit = bucket.unit;
    }
    for (const obs of bucket.observations) {
      existing.observations.push(obs);
    }
  }

  return clustered;
}

/**
 * Computes household depletion forecasts for every product present across receipts.
 */
export function computePantryForecasts(
  receipts: readonly Receipt[],
  trackedProducts: readonly TrackedProduct[],
  aliases: readonly ProductAlias[],
  options: ForecastOptions = {},
): ProductForecast[] {
  const nowMs = options.nowMs ?? Date.now();
  const horizonDays = options.horizonDays ?? 5;
  const inactiveCutoffDays = clampInactiveCutoffDays(
    options.inactiveCutoffDays ?? DEFAULT_INACTIVE_CUTOFF_DAYS,
  );
  const maxCadenceDays = clampMaxCadenceDays(
    options.maxCadenceDays ?? DEFAULT_MAX_CADENCE_DAYS,
  );
  const enableSmartClustering = options.enableSmartClustering ?? true;
  const enableLlmClassification = options.enableLlmClassification ?? true;

  const trackedMap = new Map<string, TrackedProduct>();
  for (const tp of trackedProducts) {
    trackedMap.set(tp.productKey, tp);
  }

  const llmMap = new Map<string, LlmProductClassification>();
  if (enableLlmClassification && options.llmCatalog) {
    for (const entry of options.llmCatalog) {
      llmMap.set(entry.productKey, entry);
    }
  }

  const rawBuckets = new Map<string, AggregatedBucket>();

  for (const receipt of receipts) {
    if (receipt.items.length === 0) continue;
    const ts = new Date(receipt.purchasedAt).getTime();
    if (!Number.isFinite(ts)) continue;

    for (const item of receipt.items) {
      const canonicalKey = resolveCanonicalKey(item.productKey, aliases);
      const effectivePackSize = resolveEffectivePackSize(
        item.rawName,
        item.isWeight,
        item.packSize,
        item.unit,
      );
      const baseQty = Math.max(0.01, item.quantity * effectivePackSize);

      let bucket = rawBuckets.get(canonicalKey);
      if (!bucket) {
        bucket = {
          canonicalKey,
          barcodes: new Set<string>(),
          mergedKeys: new Set<string>(),
          latestDisplayName: item.displayName,
          latestTimestamp: ts,
          unit: item.unit,
          observations: [],
          clusteredVariants: [],
          clusterMethod: 'standalone',
        };
        rawBuckets.set(canonicalKey, bucket);
      }

      if (item.barcode) bucket.barcodes.add(item.barcode);
      if (item.productKey !== canonicalKey) {
        bucket.mergedKeys.add(item.productKey);
        bucket.clusterMethod = 'manual_alias';
      }
      if (ts >= bucket.latestTimestamp) {
        bucket.latestTimestamp = ts;
        bucket.latestDisplayName = item.displayName;
        bucket.unit = item.unit;
      }

      bucket.observations.push({
        receiptId: receipt.id,
        purchasedAt: receipt.purchasedAt,
        timestampMs: ts,
        baseQuantity: Math.round(baseQty * 1000) / 1000,
        rawQuantity: item.quantity,
        unit: item.unit,
        unitPrice: item.unitPrice,
        lineTotal: item.lineTotal,
        discount: item.discount,
        storeName: receipt.storeName,
        rawName: item.rawName,
      });
    }
  }

  const buckets = enableSmartClustering
    ? applySmartClusteringToBuckets(rawBuckets, trackedMap, llmMap)
    : rawBuckets;

  const forecasts: ProductForecast[] = [];

  for (const bucket of buckets.values()) {
    const sortedAsc = [...bucket.observations].sort((a, b) => a.timestampMs - b.timestampMs);
    const events = collapseSameDayEvents(sortedAsc);
    const latestObs = sortedAsc[sortedAsc.length - 1];
    const latestEvent = events[events.length - 1];

    const pref = trackedMap.get(bucket.canonicalKey);
    const llm = llmMap.get(bucket.canonicalKey);
    const displayName = resolveBucketDisplayName(
      pref?.displayName,
      bucket.clusterFamilyLabel,
      llm?.cleanName,
      bucket.latestDisplayName,
    );
    const category = resolveBucketCategory(pref?.category, llm?.category, displayName);

    const avgUnitPrice =
      Math.round(
        (sortedAsc.reduce((s, o) => s + o.unitPrice, 0) / sortedAsc.length) * 100,
      ) / 100;

    // Compute interval rates (units consumed per day between purchase i and i+1)
    const rawIntervalPairs: Array<{ dtDays: number; rate: number }> = [];
    for (let i = 0; i < events.length - 1; i += 1) {
      const dtDays = (events[i + 1].timestampMs - events[i].timestampMs) / MS_PER_DAY;
      if (dtDays >= MIN_INTERVAL_DAYS && dtDays <= MAX_INTERVAL_DAYS) {
        rawIntervalPairs.push({ dtDays, rate: events[i].baseQuantity / dtDays });
      }
    }

    const { used: usedIntervalPairs, skippedDays: skippedOutlierIntervalsDays } =
      filterOutlierIntervalGaps(rawIntervalPairs);
    const intervalDaysList = usedIntervalPairs.map((p) => p.dtDays);
    const intervalRates = usedIntervalPairs.map((p) => p.rate);

    const distinctUnits = new Set(sortedAsc.map((o) => o.unit));
    const hasMixedUnits = distinctUnits.size > 1;

    let dailyRate = 0;
    let avgIntervalDays: number | null = null;
    let confidence: ForecastConfidence = 'low';

    if (pref?.customCadenceDays && pref.customCadenceDays > 0) {
      avgIntervalDays = Math.round(pref.customCadenceDays * 10) / 10;
      dailyRate = latestEvent.baseQuantity / pref.customCadenceDays;
      confidence = 'high';
    } else if (intervalRates.length > 0) {
      // Exponentially weighted average (most recent interval has weight 1.0)
      let weightedRateSum = 0;
      let weightedIntervalSum = 0;
      let weightTotal = 0;
      const n = intervalRates.length;
      for (let i = 0; i < n; i += 1) {
        const ageSteps = n - 1 - i;
        const w = Math.pow(EWMA_DECAY, ageSteps);
        weightedRateSum += intervalRates[i] * w;
        weightedIntervalSum += intervalDaysList[i] * w;
        weightTotal += w;
      }
      const avgIntervalRaw = weightedIntervalSum / weightTotal;
      avgIntervalDays = Math.round(avgIntervalRaw * 10) / 10;
      if (hasMixedUnits && avgIntervalRaw > 0) {
        // When a staple family mixes heterogeneous units (e.g., weighed kg ham + packaged pcs ham,
        // or weighted bread + 1-loaf pcs bread), averaging kg/day with pcs/day distorts runout.
        // Anchor rate to the EWMA trip cadence in the latest purchase's unit instead.
        dailyRate = latestEvent.baseQuantity / avgIntervalRaw;
      } else {
        dailyRate = weightedRateSum / weightTotal;
      }

      // Confidence based on sample count and interval consistency (CV)
      const meanInt = intervalDaysList.reduce((a, b) => a + b, 0) / intervalDaysList.length;
      const variance =
        intervalDaysList.reduce((acc, v) => acc + Math.pow(v - meanInt, 2), 0) /
        intervalDaysList.length;
      const cv = meanInt > 0 ? Math.sqrt(variance) / meanInt : 1;

      if (events.length >= 4 && cv <= 0.45) {
        confidence = 'high';
      } else if (events.length >= 3 || (events.length >= 2 && cv <= 0.6)) {
        confidence = 'medium';
      } else {
        confidence = 'low';
      }
    }

    // Determine anchor stock and timestamp (user override vs latest purchase)
    const markedOutAfterPurchase =
      pref?.markedOutAt !== undefined && pref.markedOutAt >= latestEvent.timestampMs;
    const manualQtyAfterPurchase =
      pref?.manualRemainingQty !== undefined &&
      pref.manualRemainingUpdatedAt !== undefined &&
      pref.manualRemainingUpdatedAt >= latestEvent.timestampMs;

    let hasManualOverride = false;
    let estimatedRemaining = latestEvent.baseQuantity;
    let daysRemaining: number | null = null;
    let predictedRunoutDate: string | null = null;
    let stockRatio = 1;

    if (markedOutAfterPurchase) {
      hasManualOverride = true;
      estimatedRemaining = 0;
      daysRemaining = 0;
      predictedRunoutDate = addDaysIso(nowMs, 0);
      stockRatio = 0;
    } else if (dailyRate > 0) {
      const anchorStock = manualQtyAfterPurchase
        ? Math.max(0, pref!.manualRemainingQty!)
        : latestEvent.baseQuantity;
      const anchorTs = manualQtyAfterPurchase
        ? pref!.manualRemainingUpdatedAt!
        : latestEvent.timestampMs;
      hasManualOverride = manualQtyAfterPurchase || Boolean(pref?.customCadenceDays);

      const elapsedDays = Math.max(0, (nowMs - anchorTs) / MS_PER_DAY);
      const projected = projectStockDepletion(anchorStock, dailyRate, elapsedDays);
      estimatedRemaining = projected.estimatedRemaining;
      daysRemaining = projected.daysRemaining;
      stockRatio = projected.stockRatio;
      predictedRunoutDate = addDaysIso(nowMs, daysRemaining);
    } else if (manualQtyAfterPurchase) {
      hasManualOverride = true;
      estimatedRemaining = Math.max(0, pref!.manualRemainingQty!);
      stockRatio = estimatedRemaining > 0 ? 1 : 0;
      if (estimatedRemaining <= 0) {
        daysRemaining = 0;
        predictedRunoutDate = addDaysIso(nowMs, 0);
      }
    }

    const baseUrgency = computeUrgency(daysRemaining, horizonDays);
    const daysSinceLastPurchase = Math.max(0, (nowMs - latestEvent.timestampMs) / MS_PER_DAY);
    const overdueDays =
      daysRemaining !== null && Number.isFinite(daysRemaining) && daysRemaining < 0
        ? Math.abs(daysRemaining)
        : 0;
    const pinned = pref?.pinned ?? false;
    const dormantOverdue =
      baseUrgency === 'overdue' &&
      isDormantStaple({
        overdueDays,
        cutoffDays: inactiveCutoffDays,
        pinned,
        markedOutAfterPurchase,
      });
    const infrequent = isInfrequentStaple({
      avgIntervalDays,
      daysSinceLastPurchase,
      maxCadenceDays,
      pinned,
      markedOutAfterPurchase,
    });
    const inactiveReason = determineInactiveReason({
      dormantOverdue,
      infrequent,
      avgIntervalDays,
    });
    const urgency: DepletionUrgency = inactiveReason !== null ? 'inactive' : baseUrgency;

    const debug: ForecastDebugInfo = {
      baseUrgency,
      inactiveReason,
      clusterMethod: bucket.clusterMethod,
      clusterFamilyLabel: bucket.clusterFamilyLabel ?? null,
      llmModel: llm?.model ?? null,
      sameDayEventCount: events.length,
      rawIntervalsDays: rawIntervalPairs.map((p) => Math.round(p.dtDays * 10) / 10),
      usedIntervalsDays: usedIntervalPairs.map((p) => Math.round(p.dtDays * 10) / 10),
      skippedOutlierIntervalsDays,
      daysSinceLastPurchase: Math.round(daysSinceLastPurchase * 10) / 10,
      overdueDays: Math.round(overdueDays * 10) / 10,
      inactiveCutoffDays,
      maxCadenceDays,
    };

    forecasts.push({
      productKey: bucket.canonicalKey,
      displayName,
      category,
      unit: bucket.unit,
      barcodes: Array.from(bucket.barcodes).sort(),
      mergedKeys: Array.from(bucket.mergedKeys).sort(),
      clusteredVariants: bucket.clusteredVariants,
      excludeFromClustering: pref?.excludeFromClustering ?? false,
      inactiveReason,
      debug,
      pinned: pref?.pinned ?? false,
      ignored: pref?.ignored ?? false,
      checkedOnShoppingList: pref?.checkedOnShoppingList ?? false,
      purchaseCount: sortedAsc.length,
      lastPurchasedAt: latestObs.purchasedAt,
      lastPurchaseQty: Math.round(latestEvent.baseQuantity * 100) / 100,
      lastUnitPrice: latestObs.unitPrice,
      avgUnitPrice,
      dailyRate: Math.round(dailyRate * 1000) / 1000,
      avgIntervalDays,
      estimatedRemaining,
      daysRemaining,
      predictedRunoutDate,
      stockRatio,
      confidence,
      urgency,
      hasManualOverride,
      history: sortedAsc.reverse(),
    });
  }

  // Sort: Pinned first, then urgency rank.
  // Within overdue/inactive (daysRemaining <= 0), sort by overdue days ASCENDING (0d, 1d, 2d…)
  // so freshly depleted staples appear first. Within stocked/upcoming (> 0), soonest runout first.
  forecasts.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const rankA = classifyDepletionUrgency(a.urgency).sortRank;
    const rankB = classifyDepletionUrgency(b.urgency).sortRank;
    if (rankA !== rankB) return rankA - rankB;
    const dA = a.daysRemaining ?? Number.POSITIVE_INFINITY;
    const dB = b.daysRemaining ?? Number.POSITIVE_INFINITY;
    if (dA !== dB) {
      if (isOverdueSortedAscending(a.urgency)) {
        return dB - dA;
      }
      return dA - dB;
    }
    return a.displayName.localeCompare(b.displayName, 'ro');
  });

  return forecasts;
}
