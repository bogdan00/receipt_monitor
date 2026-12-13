/**
 * Pantry Depletion Forecasting Engine (ADR-03 & ADR-04).
 *
 * Uses an exponentially weighted consumption-rate model (EWMA, decay = 0.7)
 * across canonical purchase intervals so multi-pack buys scale predicted runout
 * proportionally while recent household consumption shifts adapt rapidly.
 */

import type {
  BaseUnit,
  DepletionUrgency,
  ForecastConfidence,
  ProductAlias,
  ProductForecast,
  PurchaseObservation,
  Receipt,
  TrackedProduct,
} from '../types/models';
import { classifyDepletionUrgency } from '../utils/statusClassifier';
import { inferCategory, resolveCanonicalKey } from './normalization';

const MS_PER_DAY = 86_400_000;
const EWMA_DECAY = 0.7;
const MIN_INTERVAL_DAYS = 0.5;
const MAX_INTERVAL_DAYS = 180;
const SAME_DAY_MERGE_WINDOW_MS = 12 * 3_600_000;

export const DEFAULT_INACTIVE_CUTOFF_DAYS = 90;
export const MIN_INACTIVE_CUTOFF_DAYS = 14;
export const MAX_INACTIVE_CUTOFF_DAYS = 365;
export const INACTIVE_INTERVAL_MULTIPLIER = 4;

export interface ForecastOptions {
  /** Reference "now" timestamp in epoch ms */
  nowMs?: number;
  /** Shopping horizon in days (default 5) */
  horizonDays?: number;
  /**
   * Dormant/seasonal recency cutoff in days (default 90; 0 disables dormancy aging).
   * Unpinned staples unpurchased longer than `max(cutoffDays, 4 * avgIntervalDays)`
   * move from Overdue into the quiet `'inactive'` tier.
   */
  inactiveCutoffDays?: number;
}

/**
 * Clamps the user-configured inactive cutoff days:
 * `<= 0` disables dormancy aging (`0`); positive values clamp to `[14, 365]`.
 */
export function clampInactiveCutoffDays(days: number): number {
  if (!Number.isFinite(days)) return DEFAULT_INACTIVE_CUTOFF_DAYS;
  const rounded = Math.round(days);
  if (rounded <= 0) return 0;
  return Math.max(MIN_INACTIVE_CUTOFF_DAYS, Math.min(MAX_INACTIVE_CUTOFF_DAYS, rounded));
}

/**
 * Computes the effective dormancy threshold in days: `max(clampedCutoff, avgIntervalDays * 4)`.
 * Returns `Infinity` when dormancy aging is disabled (`cutoffDays <= 0`).
 */
export function computeDormancyThresholdDays(
  cutoffDays: number,
  avgIntervalDays: number | null,
): number {
  const safeCutoff = clampInactiveCutoffDays(cutoffDays);
  if (safeCutoff <= 0) return Number.POSITIVE_INFINITY;
  const safeInterval =
    avgIntervalDays !== null && Number.isFinite(avgIntervalDays) && avgIntervalDays > 0
      ? avgIntervalDays
      : 0;
  return Math.max(safeCutoff, safeInterval * INACTIVE_INTERVAL_MULTIPLIER);
}

/**
 * Determines whether an overdue staple has aged out into the dormant/seasonal `'inactive'` tier.
 * Pinned staples and staples explicitly marked "Out Now" after their last purchase stay active.
 */
export function isDormantStaple(params: {
  daysSinceLastPurchase: number;
  avgIntervalDays: number | null;
  cutoffDays: number;
  pinned: boolean;
  markedOutAfterPurchase: boolean;
}): boolean {
  if (params.pinned || params.markedOutAfterPurchase) return false;
  const threshold = computeDormancyThresholdDays(params.cutoffDays, params.avgIntervalDays);
  if (!Number.isFinite(threshold)) return false;
  return params.daysSinceLastPurchase > threshold;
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

  const trackedMap = new Map<string, TrackedProduct>();
  for (const tp of trackedProducts) {
    trackedMap.set(tp.productKey, tp);
  }

  const buckets = new Map<string, AggregatedBucket>();

  for (const receipt of receipts) {
    if (receipt.items.length === 0) continue;
    const ts = new Date(receipt.purchasedAt).getTime();
    if (!Number.isFinite(ts)) continue;

    for (const item of receipt.items) {
      const canonicalKey = resolveCanonicalKey(item.productKey, aliases);
      const baseQty = Math.max(0.01, item.quantity * item.packSize);

      let bucket = buckets.get(canonicalKey);
      if (!bucket) {
        bucket = {
          canonicalKey,
          barcodes: new Set<string>(),
          mergedKeys: new Set<string>(),
          latestDisplayName: item.displayName,
          latestTimestamp: ts,
          unit: item.unit,
          observations: [],
        };
        buckets.set(canonicalKey, bucket);
      }

      if (item.barcode) bucket.barcodes.add(item.barcode);
      if (item.productKey !== canonicalKey) {
        bucket.mergedKeys.add(item.productKey);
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

  const forecasts: ProductForecast[] = [];

  for (const bucket of buckets.values()) {
    const sortedAsc = [...bucket.observations].sort((a, b) => a.timestampMs - b.timestampMs);
    const events = collapseSameDayEvents(sortedAsc);
    const latestObs = sortedAsc[sortedAsc.length - 1];
    const latestEvent = events[events.length - 1];

    const pref = trackedMap.get(bucket.canonicalKey);
    const displayName = pref?.displayName || bucket.latestDisplayName;
    const category = pref?.category || inferCategory(displayName);

    const avgUnitPrice =
      Math.round(
        (sortedAsc.reduce((s, o) => s + o.unitPrice, 0) / sortedAsc.length) * 100,
      ) / 100;

    // Compute interval rates (units consumed per day between purchase i and i+1)
    const intervalDaysList: number[] = [];
    const intervalRates: number[] = [];

    for (let i = 0; i < events.length - 1; i += 1) {
      const dtDays = (events[i + 1].timestampMs - events[i].timestampMs) / MS_PER_DAY;
      if (dtDays >= MIN_INTERVAL_DAYS && dtDays <= MAX_INTERVAL_DAYS) {
        intervalDaysList.push(dtDays);
        intervalRates.push(events[i].baseQuantity / dtDays);
      }
    }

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
      dailyRate = weightedRateSum / weightTotal;
      avgIntervalDays = Math.round((weightedIntervalSum / weightTotal) * 10) / 10;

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
    const dormant =
      baseUrgency === 'overdue' &&
      isDormantStaple({
        daysSinceLastPurchase,
        avgIntervalDays,
        cutoffDays: inactiveCutoffDays,
        pinned: pref?.pinned ?? false,
        markedOutAfterPurchase,
      });
    const urgency: DepletionUrgency = dormant ? 'inactive' : baseUrgency;

    forecasts.push({
      productKey: bucket.canonicalKey,
      displayName,
      category,
      unit: bucket.unit,
      barcodes: Array.from(bucket.barcodes).sort(),
      mergedKeys: Array.from(bucket.mergedKeys).sort(),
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

  // Sort: Pinned first, then urgency rank, then soonest daysRemaining, then alphabetical
  forecasts.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const rankA = classifyDepletionUrgency(a.urgency).sortRank;
    const rankB = classifyDepletionUrgency(b.urgency).sortRank;
    if (rankA !== rankB) return rankA - rankB;
    const dA = a.daysRemaining ?? Number.POSITIVE_INFINITY;
    const dB = b.daysRemaining ?? Number.POSITIVE_INFINITY;
    if (dA !== dB) return dA - dB;
    return a.displayName.localeCompare(b.displayName, 'ro');
  });

  return forecasts;
}
