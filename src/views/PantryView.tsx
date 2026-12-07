import { useMemo, useState } from 'react';
import type { DepletionUrgency, ProductForecast } from '../types/models';
import { classifyDepletionUrgency } from '../utils/statusClassifier';

export interface PantryViewProps {
  forecasts: ProductForecast[];
  receiptCount: number;
  shoppingHorizonDays: number;
  onSelectProduct: (productKey: string) => void;
  onLoadSampleData: () => Promise<void>;
  onGoToSync: () => void;
}

type FilterMode = 'all' | 'urgent' | 'stocked' | 'learning';

function formatDaysLabel(daysRemaining: number | null): string {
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

function matchesFilter(urgency: DepletionUrgency, filter: FilterMode): boolean {
  if (filter === 'all') return true;
  const meta = classifyDepletionUrgency(urgency);
  if (filter === 'urgent') return meta.isActionable;
  if (filter === 'stocked') return urgency === 'stocked';
  return urgency === 'insufficient_data';
}

export function PantryView({
  forecasts,
  receiptCount,
  shoppingHorizonDays,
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
    return forecasts.filter((item) => {
      if (!showIgnored && item.ignored) return false;
      if (!matchesFilter(item.urgency, filter)) return false;
      if (q) {
        const hay = `${item.displayName} ${item.category} ${item.barcodes.join(' ')}`.toLowerCase();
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
    for (const item of activeForecasts) {
      const meta = classifyDepletionUrgency(item.urgency);
      if (meta.isActionable) urgent += 1;
      else if (item.urgency === 'stocked') stocked += 1;
    }
    return { urgent, stocked, total: activeForecasts.length };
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
          Sync your Lidl Romania digital receipts through your stateless GCP proxy, paste Lidl JSON
          receipts offline, or load a synthetic Romanian Lidl pantry to explore depletion forecasts
          immediately.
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
            Sync / Import Lidl
          </button>
        </div>
      </section>
    );
  }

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
            {stats.total}
          </div>
          <div className="kpi-label">Tracked Items</div>
        </div>
      </div>

      {activeForecasts.length === 0 && receiptCount > 0 && (
        <div className="banner banner-warning" data-testid="no-line-items-banner">
          <strong>Receipts found, but no itemized product lines yet.</strong>
          <span>
            Lidl RO web summaries (<code>isHtml=false / NATIVE</code>) omit product lines. Use Lidl
            Plus mobile sync or import JSON receipts with <code>itemsLine</code>.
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
                    </div>
                  </div>
                  <span className={`pill pill-${meta.tone}`} data-testid="urgency-badge">
                    {formatDaysLabel(item.daysRemaining)}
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
