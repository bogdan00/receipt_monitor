/**
 * Secret-Free App & Per-Item Forecast Debug Report Builder (CUJ-02 / CUJ-03).
 *
 * Exports structured grouping, cadence, interval-trimming, and inactivity
 * diagnostics so surprising classifications (e.g., why a staple is marked
 * inactive or how variants clustered) can be inspected without leaking any
 * auth tokens, cookies, proxy keys, or credentials.
 */

import type { AppThemeId, ProductAlias, ProductForecast, Receipt } from '../types/models';
import { getCurrentAppVersion } from './appUpdate';

export interface DebugReportPreferences {
  theme: AppThemeId;
  horizonDays: number;
  inactiveCutoffDays: number;
  maxCadenceDays: number;
  smartClusteringEnabled: boolean;
  aiCategorizationEnabled?: boolean;
  country: string;
}

export interface ProductDebugSnapshot {
  productKey: string;
  displayName: string;
  category: string;
  unit: string;
  urgency: string;
  inactiveReason: string | null;
  pinned: boolean;
  ignored: boolean;
  excludeFromClustering: boolean;
  purchaseCount: number;
  avgIntervalDays: number | null;
  dailyRate: number;
  lastPurchasedAt: string;
  lastPurchaseQty: number;
  estimatedRemaining: number;
  daysRemaining: number | null;
  predictedRunoutDate: string | null;
  confidence: string;
  barcodes: string[];
  mergedKeys: string[];
  clusteredVariants: ProductForecast['clusteredVariants'];
  debug: ProductForecast['debug'];
  recentPurchases: Array<{
    date: string;
    rawName: string;
    baseQuantity: number;
    unit: string;
    lineTotal: number;
  }>;
}

export interface AppDebugReport {
  format: 'receipt-monitor-debug-report';
  version: 1;
  exportedAt: string;
  appBuild: {
    version: string;
    commitSha: string;
    builtAt: string;
  };
  preferences: DebugReportPreferences;
  summary: {
    receiptCount: number;
    itemizedReceiptCount: number;
    manualAliasCount: number;
    totalForecasts: number;
    activeForecasts: number;
    inactiveForecasts: number;
    multiVariantClusters: number;
  };
  manualAliases: ProductAlias[];
  forecasts: ProductDebugSnapshot[];
}

export function buildProductDebugSnapshot(forecast: ProductForecast): ProductDebugSnapshot {
  return {
    productKey: forecast.productKey,
    displayName: forecast.displayName,
    category: forecast.category,
    unit: forecast.unit,
    urgency: forecast.urgency,
    inactiveReason: forecast.inactiveReason,
    pinned: forecast.pinned,
    ignored: forecast.ignored,
    excludeFromClustering: forecast.excludeFromClustering,
    purchaseCount: forecast.purchaseCount,
    avgIntervalDays: forecast.avgIntervalDays,
    dailyRate: forecast.dailyRate,
    lastPurchasedAt: forecast.lastPurchasedAt,
    lastPurchaseQty: forecast.lastPurchaseQty,
    estimatedRemaining: forecast.estimatedRemaining,
    daysRemaining: forecast.daysRemaining,
    predictedRunoutDate: forecast.predictedRunoutDate,
    confidence: forecast.confidence,
    barcodes: forecast.barcodes,
    mergedKeys: forecast.mergedKeys,
    clusteredVariants: forecast.clusteredVariants,
    debug: forecast.debug,
    recentPurchases: forecast.history.slice(0, 12).map((obs) => ({
      date: obs.purchasedAt.slice(0, 10),
      rawName: obs.rawName,
      baseQuantity: obs.baseQuantity,
      unit: obs.unit,
      lineTotal: obs.lineTotal,
    })),
  };
}

export function buildAppDebugReport(params: {
  receipts: readonly Receipt[];
  forecasts: readonly ProductForecast[];
  aliases: readonly ProductAlias[];
  preferences: DebugReportPreferences;
  nowIso?: string;
}): AppDebugReport {
  const buildInfo = getCurrentAppVersion();
  const itemizedReceiptCount = params.receipts.filter((r) => r.items.length > 0).length;
  const inactiveForecasts = params.forecasts.filter((f) => f.urgency === 'inactive').length;
  const multiVariantClusters = params.forecasts.filter(
    (f) => f.clusteredVariants.length > 1,
  ).length;

  return {
    format: 'receipt-monitor-debug-report',
    version: 1,
    exportedAt: params.nowIso ?? new Date().toISOString(),
    appBuild: {
      version: buildInfo.version,
      commitSha: buildInfo.commitSha,
      builtAt: buildInfo.builtAt,
    },
    preferences: params.preferences,
    summary: {
      receiptCount: params.receipts.length,
      itemizedReceiptCount,
      manualAliasCount: params.aliases.length,
      totalForecasts: params.forecasts.length,
      activeForecasts: params.forecasts.length - inactiveForecasts,
      inactiveForecasts,
      multiVariantClusters,
    },
    manualAliases: [...params.aliases],
    forecasts: params.forecasts.map(buildProductDebugSnapshot),
  };
}

export function formatInactiveReasonMessage(forecast: ProductForecast): string {
  const reason = forecast.inactiveReason;
  const { inactiveCutoffDays, maxCadenceDays, overdueDays, daysSinceLastPurchase } =
    forecast.debug;

  if (reason === 'infrequent_cadence') {
    const avg = forecast.avgIntervalDays !== null ? Math.round(forecast.avgIntervalDays) : 0;
    return `Bought every ~${avg}d on average, which exceeds your ${maxCadenceDays}d Regular Staples filter.`;
  }
  if (reason === 'stale_one_off') {
    return `Only bought once (${Math.round(daysSinceLastPurchase)}d ago), older than your ${maxCadenceDays}d Regular Staples filter.`;
  }
  if (reason === 'overdue_cap') {
    return `Overdue by ${Math.round(overdueDays)}d, which exceeds your ${inactiveCutoffDays}d Max Overdue limit.`;
  }
  return 'Paused from active alerts and your Shopping List.';
}
