/**
 * Pure Multi-Series Unit Price History & SVG Geometry Engine (CUJ-03).
 *
 * Normalizes purchase observations to effective paid price per base unit
 * (`RON/L`, `RON/kg`, `RON/pc`) and splits grouped/merged staples into one
 * chronological series per variant so multiple lines render cleanly on shared
 * time & price axes.
 */

import type { BaseUnit, PurchaseObservation } from '../types/models';
import { formatDisplayName, normalizeTextKey } from './normalization';

export const CHART_SERIES_COLORS: readonly string[] = [
  'var(--chart-series-1)',
  'var(--chart-series-2)',
  'var(--chart-series-3)',
  'var(--chart-series-4)',
  'var(--chart-series-5)',
  'var(--chart-series-6)',
];

export interface PricePoint {
  id: string;
  seriesId: string;
  seriesLabel: string;
  color: string;
  timestampMs: number;
  dateLabel: string;
  /** Effective paid price normalized per base unit (e.g. RON/kg, RON/L, RON/pc) */
  effectiveUnitPrice: number;
  /** Shelf price normalized per base unit before discounts */
  shelfUnitPrice: number;
  discount: number;
  baseQuantity: number;
  unit: BaseUnit;
  storeName: string;
  x: number;
  y: number;
}

export interface PriceSeries {
  id: string;
  label: string;
  color: string;
  points: PricePoint[];
  latestPrice: number;
  svgPath: string;
}

export interface PriceGridLine {
  y: number;
  label: string;
  value: number;
}

export interface PriceAxisTick {
  x: number;
  label: string;
  anchor: 'start' | 'middle' | 'end';
}

export interface PriceHistoryChartModel {
  unit: BaseUnit;
  unitDisplay: string;
  width: number;
  height: number;
  plotLeft: number;
  plotRight: number;
  plotTop: number;
  plotBottom: number;
  series: PriceSeries[];
  allPoints: PricePoint[];
  minPrice: number;
  avgPrice: number;
  maxPrice: number;
  /** Percentage change from earliest to latest observation (null when < 2 points) */
  deltaPercent: number | null;
  gridLines: PriceGridLine[];
  xTicks: PriceAxisTick[];
  /** Area path only populated for single-series charts to keep multi-line graphs uncluttered */
  singleSeriesAreaPath: string | null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function formatUnitSuffix(unit: BaseUnit): string {
  if (unit === 'pcs') return 'pc';
  return unit;
}

function formatShortDate(isoDate: string): string {
  // "2026-11-15" -> "15 Nov"
  const parts = isoDate.slice(0, 10).split('-');
  if (parts.length !== 3) return isoDate.slice(0, 10);
  const monthIdx = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  if (monthIdx < 0 || monthIdx > 11 || !Number.isFinite(day)) {
    return isoDate.slice(0, 10);
  }
  return `${day} ${months[monthIdx]}`;
}

function computeNormalizedUnitPrices(obs: PurchaseObservation): {
  effective: number;
  shelf: number;
} | null {
  const baseQty = Number.isFinite(obs.baseQuantity) && obs.baseQuantity > 0 ? obs.baseQuantity : 0;
  if (baseQty > 0 && Number.isFinite(obs.lineTotal) && obs.lineTotal > 0) {
    const effective = round2(obs.lineTotal / baseQty);
    const discount = Number.isFinite(obs.discount) && obs.discount > 0 ? obs.discount : 0;
    const shelf = round2((obs.lineTotal + discount) / baseQty);
    return { effective, shelf };
  }
  if (Number.isFinite(obs.unitPrice) && obs.unitPrice > 0) {
    const p = round2(obs.unitPrice);
    return { effective: p, shelf: p };
  }
  return null;
}

interface RawSeriesEntry {
  id: string;
  label: string;
  items: Array<{
    obs: PurchaseObservation;
    effectiveUnitPrice: number;
    shelfUnitPrice: number;
  }>;
}

function buildLinePath(points: readonly PricePoint[]): string {
  if (points.length < 2) return '';
  return points
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(' ');
}

function buildAreaPath(points: readonly PricePoint[], plotBottom: number): string | null {
  if (points.length < 2) return null;
  const line = buildLinePath(points);
  const first = points[0];
  const last = points[points.length - 1];
  return `${line} L ${last.x.toFixed(1)} ${plotBottom.toFixed(1)} L ${first.x.toFixed(1)} ${plotBottom.toFixed(1)} Z`;
}

/**
 * Builds a complete, finite-coordinate SVG price history chart model from purchase observations.
 * Automatically creates one line series per distinct grouped/merged variant.
 */
export function buildPriceHistoryChartModel(
  history: readonly PurchaseObservation[],
  targetUnit: BaseUnit,
  dimensions: { width?: number; height?: number } = {},
): PriceHistoryChartModel | null {
  const width = dimensions.width ?? 340;
  const height = dimensions.height ?? 168;
  const plotLeft = 46;
  const plotRight = width - 14;
  const plotTop = 14;
  const plotBottom = height - 26;
  const plotWidth = Math.max(1, plotRight - plotLeft);
  const plotHeight = Math.max(1, plotBottom - plotTop);

  // Prefer observations matching the canonical base unit so Y-axis values compare apples-to-apples
  const matchingUnitObs = history.filter((obs) => obs.unit === targetUnit);
  const candidateObs = matchingUnitObs.length > 0 ? matchingUnitObs : [...history];
  const resolvedUnit = candidateObs[0]?.unit ?? targetUnit;

  // Sort chronologically ascending (oldest -> newest)
  const sortedAsc = [...candidateObs]
    .filter((obs) => Number.isFinite(obs.timestampMs))
    .sort((a, b) => a.timestampMs - b.timestampMs);

  const rawSeriesMap = new Map<string, RawSeriesEntry>();
  for (const obs of sortedAsc) {
    const prices = computeNormalizedUnitPrices(obs);
    if (!prices || prices.effective <= 0) continue;

    const formattedLabel = formatDisplayName(obs.rawName);
    const seriesId = normalizeTextKey(obs.rawName) || 'default';
    let entry = rawSeriesMap.get(seriesId);
    if (!entry) {
      entry = { id: seriesId, label: formattedLabel, items: [] };
      rawSeriesMap.set(seriesId, entry);
    } else {
      // Keep the latest formatted label for this variant
      entry.label = formattedLabel;
    }
    entry.items.push({
      obs,
      effectiveUnitPrice: prices.effective,
      shelfUnitPrice: prices.shelf,
    });
  }

  // Order series by observation count descending, then latest timestamp descending, then label
  const rawSeriesList = Array.from(rawSeriesMap.values()).sort((a, b) => {
    if (a.items.length !== b.items.length) return b.items.length - a.items.length;
    const lastA = a.items[a.items.length - 1].obs.timestampMs;
    const lastB = b.items[b.items.length - 1].obs.timestampMs;
    if (lastA !== lastB) return lastB - lastA;
    return a.label.localeCompare(b.label, 'ro');
  });

  const flatEntries = rawSeriesList.flatMap((s) => s.items);
  if (flatEntries.length === 0) return null;

  let minPrice = Number.POSITIVE_INFINITY;
  let maxPrice = Number.NEGATIVE_INFINITY;
  let priceSum = 0;
  let minTs = Number.POSITIVE_INFINITY;
  let maxTs = Number.NEGATIVE_INFINITY;

  for (const item of flatEntries) {
    const p = item.effectiveUnitPrice;
    if (p < minPrice) minPrice = p;
    if (p > maxPrice) maxPrice = p;
    priceSum += p;
    if (item.obs.timestampMs < minTs) minTs = item.obs.timestampMs;
    if (item.obs.timestampMs > maxTs) maxTs = item.obs.timestampMs;
  }

  const avgPrice = round2(priceSum / flatEntries.length);

  // Safe Y-axis bounds even when all prices are identical (zero division-by-zero)
  const priceSpan = maxPrice - minPrice;
  const yPad = priceSpan > 0 ? priceSpan * 0.14 : Math.max(0.5, minPrice * 0.1);
  const yMin = Math.max(0, minPrice - yPad);
  const yMax = maxPrice + yPad;
  const yRange = Math.max(0.01, yMax - yMin);

  const tsRange = maxTs - minTs;

  const mapX = (ts: number): number => {
    if (tsRange <= 0) return plotLeft + plotWidth / 2;
    return plotLeft + ((ts - minTs) / tsRange) * plotWidth;
  };

  const mapY = (price: number): number => {
    const ratio = (price - yMin) / yRange;
    const clamped = Math.max(0, Math.min(1, ratio));
    return plotBottom - clamped * plotHeight;
  };

  const series: PriceSeries[] = [];
  const allPoints: PricePoint[] = [];

  for (let sIdx = 0; sIdx < rawSeriesList.length; sIdx += 1) {
    const raw = rawSeriesList[sIdx];
    const color = CHART_SERIES_COLORS[sIdx % CHART_SERIES_COLORS.length];
    const points: PricePoint[] = raw.items.map((item, pIdx) => ({
      id: `${raw.id}-${pIdx}`,
      seriesId: raw.id,
      seriesLabel: raw.label,
      color,
      timestampMs: item.obs.timestampMs,
      dateLabel: item.obs.purchasedAt.slice(0, 10),
      effectiveUnitPrice: item.effectiveUnitPrice,
      shelfUnitPrice: item.shelfUnitPrice,
      discount: item.obs.discount,
      baseQuantity: item.obs.baseQuantity,
      unit: item.obs.unit,
      storeName: item.obs.storeName,
      x: round2(mapX(item.obs.timestampMs)),
      y: round2(mapY(item.effectiveUnitPrice)),
    }));
    const latestPrice = points[points.length - 1].effectiveUnitPrice;
    series.push({
      id: raw.id,
      label: raw.label,
      color,
      points,
      latestPrice,
      svgPath: buildLinePath(points),
    });
    for (const pt of points) {
      allPoints.push(pt);
    }
  }

  allPoints.sort((a, b) => a.timestampMs - b.timestampMs);

  let deltaPercent: number | null = null;
  if (allPoints.length >= 2) {
    const firstPrice = allPoints[0].effectiveUnitPrice;
    const lastPrice = allPoints[allPoints.length - 1].effectiveUnitPrice;
    if (firstPrice > 0) {
      deltaPercent = Math.round(((lastPrice - firstPrice) / firstPrice) * 1000) / 10;
    }
  }

  const midValue = (yMin + yMax) / 2;
  const gridLines: PriceGridLine[] = [
    { y: round2(plotTop), value: round2(yMax), label: yMax.toFixed(2) },
    { y: round2(plotTop + plotHeight / 2), value: round2(midValue), label: midValue.toFixed(2) },
    { y: round2(plotBottom), value: round2(yMin), label: yMin.toFixed(2) },
  ];

  const xTicks: PriceAxisTick[] = [];
  if (allPoints.length === 1 || tsRange <= 0) {
    xTicks.push({
      x: round2(plotLeft + plotWidth / 2),
      label: formatShortDate(allPoints[0].dateLabel),
      anchor: 'middle',
    });
  } else {
    xTicks.push({
      x: round2(plotLeft),
      label: formatShortDate(allPoints[0].dateLabel),
      anchor: 'start',
    });
    if (allPoints.length >= 3) {
      const midDate = new Date(minTs + tsRange / 2).toISOString().slice(0, 10);
      xTicks.push({
        x: round2(plotLeft + plotWidth / 2),
        label: formatShortDate(midDate),
        anchor: 'middle',
      });
    }
    xTicks.push({
      x: round2(plotRight),
      label: formatShortDate(allPoints[allPoints.length - 1].dateLabel),
      anchor: 'end',
    });
  }

  const singleSeriesAreaPath =
    series.length === 1 ? buildAreaPath(series[0].points, plotBottom) : null;

  return {
    unit: resolvedUnit,
    unitDisplay: formatUnitSuffix(resolvedUnit),
    width,
    height,
    plotLeft,
    plotRight,
    plotTop,
    plotBottom,
    series,
    allPoints,
    minPrice: round2(minPrice),
    avgPrice,
    maxPrice: round2(maxPrice),
    deltaPercent,
    gridLines,
    xTicks,
    singleSeriesAreaPath,
  };
}
