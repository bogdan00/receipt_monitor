import { useMemo, useState } from 'react';
import type { DepletionUrgency, MatchedLidlOffer, ProductForecast } from '../types/models';
import {
  formatCompactDealBadge,
  type OfferMatchSummary,
} from '../domain/offerMatching';
import { classifyDepletionUrgency, isInactiveUrgency } from '../utils/statusClassifier';

export interface PantryViewProps {
  forecasts: ProductForecast[];
  receiptCount: number;
  shoppingHorizonDays: number;
  inactiveCutoffDays: number;
  maxCadenceDays: number;
  offerMatches: OfferMatchSummary;
  offersUpdatedAt: number | null;
  offersBusy: boolean;
  offersError: string | null;
  canRefreshOffers: boolean;
  onRefreshOffers: () => void;
  onSelectProduct: (productKey: string) => void;
  onLoadSampleData: () => Promise<void>;
  onGoToSync: () => void;
}

function formatPantryDealsSubtitle(
  onDealCount: number,
  activeOfferCount: number,
  upcomingOfferCount: number,
  offersBusy: boolean,
  offersUpdatedAt: number | null,
): string {
  if (offersBusy && activeOfferCount === 0 && upcomingOfferCount === 0) {
    return 'Auto-checking this week’s Lidl offers & coupons…';
  }
  if (activeOfferCount > 0 || upcomingOfferCount > 0) {
    const timeSuffix = offersUpdatedAt
      ? ` · Updated ${new Date(offersUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
      : '';
    return `${onDealCount} of your staples on deal (${activeOfferCount} active offers/coupons)${timeSuffix}`;
  }
  return 'Checks this week’s Lidl offers & your personal Lidl Plus coupons automatically.';
}

type FilterMode = 'all' | 'urgent' | 'deals' | 'stocked' | 'learning' | 'inactive';

function getOfferBadgeClass(matched: MatchedLidlOffer): string {
  if (matched.validity === 'upcoming') return 'offer-badge offer-badge-upcoming';
  if (matched.offer.source === 'lidl_plus_coupon') return 'offer-badge offer-badge-coupon';
  return 'offer-badge';
}

function formatInactiveFilterNote(inactiveCutoffDays: number, maxCadenceDays: number): string {
  const rules: string[] = [];
  if (maxCadenceDays > 0) {
    rules.push(`bought less often than every ${maxCadenceDays} days`);
  }
  if (inactiveCutoffDays > 0) {
    rules.push(`overdue by more than ${inactiveCutoffDays} days`);
  }
  if (rules.length === 0) {
    return 'Both frequency and overdue limits are currently off. Adjust them in Settings or Shop.';
  }
  return `Items ${rules.join(' or ')}. Tap any item and Pin it to restore active alerts, or adjust limits in Settings.`;
}

function formatUrgencyBadge(urgency: DepletionUrgency, daysRemaining: number | null): string {
  if (isInactiveUrgency(urgency)) return 'Inactive';
  if (daysRemaining === null) return 'Need 2+ buys';
  if (daysRemaining <= -1) return `${Math.abs(Math.round(daysRemaining))}d overdue`;
  if (daysRemaining <= 0) return 'Out today';
  if (daysRemaining < 1) return '< 1 day left';
  return `~${Math.round(daysRemaining)}d left`;
}

function formatQty(qty: number, unit: string): string {
  const rounded = Math.round(qty * 100) / 100;
  return `${rounded} ${unit}`;
}

function matchesFilter(
  urgency: DepletionUrgency,
  filter: FilterMode,
  hasSearchQuery: boolean,
  hasDeal: boolean,
): boolean {
  if (filter === 'deals') return hasDeal && (hasSearchQuery || !isInactiveUrgency(urgency));
  if (filter === 'inactive') return isInactiveUrgency(urgency);
  if (filter === 'all') {
    // Keep default All view focused on active staples; searching still surfaces inactive items
    return hasSearchQuery || !isInactiveUrgency(urgency);
  }
  const meta = classifyDepletionUrgency(urgency);
  if (filter === 'urgent') return meta.isActionable;
  if (filter === 'stocked') return urgency === 'stocked';
  return urgency === 'insufficient_data';
}

export function PantryView({
  forecasts,
  receiptCount,
  shoppingHorizonDays,
  inactiveCutoffDays,
  maxCadenceDays,
  offerMatches,
  offersUpdatedAt,
  offersBusy,
  offersError,
  canRefreshOffers,
  onRefreshOffers,
  onSelectProduct,
  onLoadSampleData,
  onGoToSync,
}: PantryViewProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [showIgnored, setShowIgnored] = useState(false);
  const [loadingSample, setLoadingSample] = useState(false);

  const visibleForecasts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const hasQuery = q.length > 0;
    return forecasts.filter((item) => {
      if (!showIgnored && item.ignored) return false;
      const hasDeal = offerMatches.anyDealProductKeys.has(item.productKey);
      if (!matchesFilter(item.urgency, filter, hasQuery, hasDeal)) return false;
      if (hasQuery) {
        const variantNames = item.clusteredVariants.map((v) => v.displayName).join(' ');
        const hay = `${item.displayName} ${variantNames} ${item.category} ${item.barcodes.join(' ')}`.toLowerCase();
        return hay.includes(q);
      }
      return true;
    });
  }, [forecasts, search, filter, showIgnored, offerMatches]);

  const activeForecasts = useMemo(
    () => forecasts.filter((f) => !f.ignored),
    [forecasts],
  );

  const stats = useMemo(() => {
    let urgent = 0;
    let stocked = 0;
    let inactive = 0;
    let onDeal = 0;
    for (const item of activeForecasts) {
      const inactiveItem = isInactiveUrgency(item.urgency);
      if (!inactiveItem && offerMatches.anyDealProductKeys.has(item.productKey)) onDeal += 1;
      const meta = classifyDepletionUrgency(item.urgency);
      if (meta.isActionable) urgent += 1;
      else if (item.urgency === 'stocked') stocked += 1;
      else if (inactiveItem) inactive += 1;
    }
    return {
      urgent,
      stocked,
      inactive,
      onDeal,
      activeTotal: activeForecasts.length - inactive,
      total: activeForecasts.length,
    };
  }, [activeForecasts, offerMatches]);

  const handleLoadSample = async () => {
    if (loadingSample) return;
    setLoadingSample(true);
    try {
      await onLoadSampleData();
    } finally {
      setLoadingSample(false);
    }
  };

  if (receiptCount === 0) {
    return (
      <section className="card card-stack" data-testid="empty-pantry-state">
        <h2 className="section-title">Predict when you&apos;ll run out of milk</h2>
        <p className="muted-text">
          Connect your Lidl Plus account, log a quick purchase, or try a sample pantry to see when
          your household will run out of everyday staples.
        </p>
        <div className="two-col-grid">
          <button
            type="button"
            className="btn-primary"
            data-testid="load-sample-btn"
            disabled={loadingSample}
            onClick={() => void handleLoadSample()}
          >
            {loadingSample ? 'Loading…' : 'Load Sample Pantry'}
          </button>
          <button
            type="button"
            className="btn-subtle"
            data-testid="empty-go-sync-btn"
            onClick={onGoToSync}
          >
            Connect Lidl Plus
          </button>
        </div>
      </section>
    );
  }

  const inactiveChipLabel = stats.inactive > 0 ? `Inactive (${stats.inactive})` : 'Inactive';
  const dealsChipLabel = stats.onDeal > 0 ? `On Deal (${stats.onDeal})` : 'On Deal';
  const filterChips: ReadonlyArray<readonly [FilterMode, string]> =
    stats.onDeal > 0
      ? [
          ['all', 'All'],
          ['urgent', 'Need Soon'],
          ['deals', dealsChipLabel],
          ['stocked', 'Stocked'],
          ['learning', 'Learning'],
          ['inactive', inactiveChipLabel],
        ]
      : [
          ['all', 'All'],
          ['urgent', 'Need Soon'],
          ['stocked', 'Stocked'],
          ['learning', 'Learning'],
          ['inactive', inactiveChipLabel],
        ];

  return (
    <div className="card-stack" data-testid="pantry-dashboard">
      <div className="kpi-grid">
        <div className="kpi-box">
          <div className="kpi-value" data-testid="kpi-urgent-count">
            {stats.urgent}
          </div>
          <div className="kpi-label">Due ≤ {shoppingHorizonDays}d</div>
        </div>
        <div className="kpi-box">
          <div className="kpi-value" data-testid="kpi-stocked-count">
            {stats.stocked}
          </div>
          <div className="kpi-label">Stocked</div>
        </div>
        <div className="kpi-box">
          <div className="kpi-value" data-testid="kpi-total-count">
            {stats.activeTotal}
          </div>
          <div className="kpi-label">Active Items</div>
        </div>
      </div>

      {activeForecasts.length === 0 && receiptCount > 0 && (
        <div className="banner banner-warning" data-testid="no-line-items-banner">
          <strong>Receipts found, but no individual items yet.</strong>
          <span>
            Lidl web summaries only show totals without product lines. Sign in with Lidl Plus in the
            Sync tab to import full itemized receipts.
          </span>
        </div>
      )}

      {(canRefreshOffers || offerMatches.activeOfferCount > 0 || offerMatches.upcomingOfferCount > 0) && (
        <div className="card card-stack" data-testid="pantry-deals-bar">
          <div className="row-between">
            <div style={{ minWidth: 0 }}>
              <strong>Lidl Active Deals</strong>
              <div className="muted-text">
                {formatPantryDealsSubtitle(
                  stats.onDeal,
                  offerMatches.activeOfferCount,
                  offerMatches.upcomingOfferCount,
                  offersBusy,
                  offersUpdatedAt,
                )}
              </div>
            </div>
            {canRefreshOffers && (
              <button
                type="button"
                className="btn-subtle"
                style={{ minHeight: 36, padding: '6px 12px', flexShrink: 0 }}
                disabled={offersBusy}
                onClick={onRefreshOffers}
                data-testid="pantry-refresh-deals-btn"
              >
                {offersBusy ? 'Checking…' : 'Check Deals'}
              </button>
            )}
          </div>
          {offersError && (
            <div className="banner banner-warning" data-testid="pantry-deals-error">
              {offersError}
            </div>
          )}
        </div>
      )}

      <div className="card card-stack">
        <input
          type="search"
          aria-label="Search pantry staples"
          placeholder="Search staples (e.g. Lapte, Ouă, Cafea)…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          data-testid="pantry-search-input"
        />
        <div className="row-between">
          <div className="chip-row" role="group" aria-label="Filter by urgency">
            {filterChips.map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="filter-chip"
                aria-pressed={filter === key}
                data-testid={`filter-${key}`}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="filter-chip"
            aria-pressed={showIgnored}
            data-testid="toggle-show-ignored"
            onClick={() => setShowIgnored((v) => !v)}
          >
            {showIgnored ? 'Hide ignored' : 'Show ignored'}
          </button>
        </div>

        {filter === 'inactive' && (
          <p className="muted-text" data-testid="inactive-filter-note">
            {formatInactiveFilterNote(inactiveCutoffDays, maxCadenceDays)}
          </p>
        )}
      </div>

      <div className="card-stack" data-testid="pantry-list">
        {visibleForecasts.length === 0 ? (
          <div className="card">
            <p className="muted-text">No staples match the current search or filter.</p>
          </div>
        ) : (
          visibleForecasts.map((item) => {
            const meta = classifyDepletionUrgency(item.urgency);
            const pct = Math.round(item.stockRatio * 100);
            const itemDeals = offerMatches.matchesByProductKey.get(item.productKey) ?? [];
            const hasActiveDeal = itemDeals.some((d) => d.validity === 'active');
            return (
              <button
                key={item.productKey}
                type="button"
                className={hasActiveDeal ? 'product-card card-has-deal' : 'product-card'}
                data-testid={`product-card-${item.productKey}`}
                onClick={() => onSelectProduct(item.productKey)}
              >
                <div className="product-card-top">
                  <div style={{ minWidth: 0 }}>
                    <div className="product-name">
                      {item.pinned ? '★ ' : ''}
                      {item.displayName}
                      {item.ignored ? ' (Ignored)' : ''}
                    </div>
                    <div className="product-meta">
                      <span>{item.category}</span>
                      <span>
                        {item.purchaseCount} {item.purchaseCount === 1 ? 'buy' : 'buys'}
                      </span>
                      {item.avgIntervalDays !== null && (
                        <span>every ~{item.avgIntervalDays}d</span>
                      )}
                      {item.clusteredVariants.length > 1 && (
                        <span data-testid="variant-count-meta">
                          {item.clusteredVariants.length} variants
                        </span>
                      )}
                    </div>
                  </div>
                  <span className={`pill pill-${meta.tone}`} data-testid="urgency-badge">
                    {formatUrgencyBadge(item.urgency, item.daysRemaining)}
                  </span>
                </div>

                {itemDeals.length > 0 && (
                  <div className="offer-badge-row" data-testid="card-offer-badges">
                    {itemDeals.slice(0, 2).map((deal) => (
                      <span
                        key={deal.offer.id}
                        className={getOfferBadgeClass(deal)}
                        data-testid="card-offer-badge"
                      >
                        {formatCompactDealBadge(deal)}
                      </span>
                    ))}
                  </div>
                )}

                <div className="meter-track" aria-hidden="true">
                  <div
                    className={`meter-fill meter-${meta.tone}`}
                    style={{ width: `${Math.max(4, pct)}%` }}
                  />
                </div>

                <div className="product-meta">
                  <span>
                    Est. left: <strong>{formatQty(item.estimatedRemaining, item.unit)}</strong>
                  </span>
                  {item.predictedRunoutDate && (
                    <span>Runout: {item.predictedRunoutDate}</span>
                  )}
                  <span>Confidence: {item.confidence}</span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
