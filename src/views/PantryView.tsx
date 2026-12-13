import { useMemo, useState } from 'react';
import type { DepletionUrgency, ProductForecast } from '../types/models';
import { classifyDepletionUrgency, isInactiveUrgency } from '../utils/statusClassifier';

export interface PantryViewProps {
  forecasts: ProductForecast[];
  receiptCount: number;
  shoppingHorizonDays: number;
  inactiveCutoffDays: number;
  maxCadenceDays: number;
  onSelectProduct: (productKey: string) => void;
  onLoadSampleData: () => Promise<void>;
  onGoToSync: () => void;
}

type FilterMode = 'all' | 'urgent' | 'stocked' | 'learning' | 'inactive';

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
): boolean {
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
      if (!matchesFilter(item.urgency, filter, hasQuery)) return false;
      if (hasQuery) {
        const variantNames = item.clusteredVariants.map((v) => v.displayName).join(' ');
        const hay = `${item.displayName} ${variantNames} ${item.category} ${item.barcodes.join(' ')}`.toLowerCase();
        return hay.includes(q);
      }
      return true;
    });
  }, [forecasts, search, filter, showIgnored]);

  const activeForecasts = useMemo(
    () => forecasts.filter((f) => !f.ignored),
    [forecasts],
  );

  const stats = useMemo(() => {
    let urgent = 0;
    let stocked = 0;
    let inactive = 0;
    for (const item of activeForecasts) {
      const meta = classifyDepletionUrgency(item.urgency);
      if (meta.isActionable) urgent += 1;
      else if (item.urgency === 'stocked') stocked += 1;
      else if (isInactiveUrgency(item.urgency)) inactive += 1;
    }
    return {
      urgent,
      stocked,
      inactive,
      activeTotal: activeForecasts.length - inactive,
      total: activeForecasts.length,
    };
  }, [activeForecasts]);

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
            {(
              [
                ['all', 'All'],
                ['urgent', 'Need Soon'],
                ['stocked', 'Stocked'],
                ['learning', 'Learning'],
                ['inactive', inactiveChipLabel],
              ] as const
            ).map(([key, label]) => (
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
            return (
              <button
                key={item.productKey}
                type="button"
                className="product-card"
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
