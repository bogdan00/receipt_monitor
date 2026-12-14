import { useMemo, useState } from 'react';
import type { MatchedLidlOffer, ProductForecast } from '../types/models';
import {
  formatCompactDealBadge,
  type OfferMatchSummary,
} from '../domain/offerMatching';
import {
  classifyDepletionUrgency,
  isDueForShoppingList,
  isInactiveUrgency,
} from '../utils/statusClassifier';

export interface ShoppingListViewProps {
  forecasts: ProductForecast[];
  horizonDays: number;
  inactiveCutoffDays: number;
  maxCadenceDays: number;
  offerMatches: OfferMatchSummary;
  offersUpdatedAt: number | null;
  offersBusy: boolean;
  offersError: string | null;
  canRefreshOffers: boolean;
  onRefreshOffers: () => void;
  onHorizonChange: (days: number) => void;
  onInactiveCutoffChange: (days: number) => void;
  onMaxCadenceChange: (days: number) => void;
  onToggleChecked: (productKey: string, checked: boolean) => Promise<void>;
  onSelectProduct: (productKey: string) => void;
}

function formatShopFilterSummary(
  horizonDays: number,
  maxCadenceDays: number,
  inactiveCutoffDays: number,
  inactiveCount: number,
): string {
  const parts: string[] = [`Next ${horizonDays}d`];
  if (maxCadenceDays > 0) parts.push(`≤${maxCadenceDays}d cycle`);
  if (inactiveCutoffDays > 0) parts.push(`≤${inactiveCutoffDays}d overdue`);
  if (inactiveCount > 0) parts.push(`${inactiveCount} hidden`);
  return parts.join(' · ');
}

const INACTIVE_CUTOFF_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 30, label: 'Max 30 days overdue' },
  { value: 60, label: 'Max 60 days overdue' },
  { value: 90, label: 'Max 90 days overdue (Default)' },
  { value: 180, label: 'Max 180 days overdue' },
  { value: 365, label: 'Max 365 days overdue' },
  { value: 0, label: 'No limit (show all overdue)' },
];

const MAX_CADENCE_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 14, label: 'Every 14 days or less (Weekly)' },
  { value: 30, label: 'Every 30 days or less (Monthly)' },
  { value: 45, label: 'Every 45 days or less' },
  { value: 60, label: 'Every 60 days or less (Default)' },
  { value: 90, label: 'Every 90 days or less (Quarterly)' },
  { value: 180, label: 'Every 180 days or less' },
  { value: 0, label: 'All frequencies (No limit)' },
];

function getOfferBadgeClass(matched: MatchedLidlOffer): string {
  if (matched.validity === 'upcoming') return 'offer-badge offer-badge-upcoming';
  if (matched.offer.source === 'lidl_plus_coupon') return 'offer-badge offer-badge-coupon';
  return 'offer-badge';
}

export function ShoppingListView({
  forecasts,
  horizonDays,
  inactiveCutoffDays,
  maxCadenceDays,
  offerMatches,
  offersUpdatedAt,
  offersBusy,
  offersError,
  canRefreshOffers,
  onRefreshOffers,
  onHorizonChange,
  onInactiveCutoffChange,
  onMaxCadenceChange,
  onToggleChecked,
  onSelectProduct,
}: ShoppingListViewProps) {
  const [copiedMsg, setCopiedMsg] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const dueItems = useMemo(
    () =>
      forecasts.filter(
        (item) =>
          !item.ignored &&
          isDueForShoppingList(item.urgency, item.daysRemaining, horizonDays),
      ),
    [forecasts, horizonDays],
  );

  const stockUpDealItems = useMemo(() => {
    const dueKeys = new Set(dueItems.map((i) => i.productKey));
    return forecasts.filter(
      (item) =>
        !item.ignored &&
        !dueKeys.has(item.productKey) &&
        item.urgency === 'stocked' &&
        offerMatches.activeDealProductKeys.has(item.productKey),
    );
  }, [dueItems, forecasts, offerMatches]);

  const inactiveCount = useMemo(
    () => forecasts.filter((item) => !item.ignored && isInactiveUrgency(item.urgency)).length,
    [forecasts],
  );

  const uncheckedCount = dueItems.filter((i) => !i.checkedOnShoppingList).length;

  const handleCopy = async () => {
    const lines = dueItems
      .filter((i) => !i.checkedOnShoppingList)
      .map((i) => {
        const deals = offerMatches.matchesByProductKey.get(i.productKey) ?? [];
        const dealSuffix = deals.length > 0 ? ` [${formatCompactDealBadge(deals[0])}]` : '';
        return `- ${i.displayName} (buy ~${Math.round(i.lastPurchaseQty * 100) / 100} ${i.unit}${
          i.predictedRunoutDate ? `, out ${i.predictedRunoutDate}` : ''
        })${dealSuffix}`;
      });
    const text = lines.length > 0 ? lines.join('\n') : 'Pantry is stocked!';
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMsg('Copied');
    } catch {
      setCopiedMsg(text);
    }
  };

  return (
    <div className="card-stack" data-testid="shopping-list-view">
      <section className="card card-stack" data-testid="shopping-header-card">
        <div className="row-between">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <h2 className="section-title">Shopping List</h2>
            <span className="pill pill-info" data-testid="shopping-due-count">
              {uncheckedCount} to buy
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="btn-primary btn-compact"
              onClick={() => void handleCopy()}
              data-testid="copy-shopping-list-btn"
            >
              {copiedMsg === 'Copied' ? 'Copied ✓' : 'Copy'}
            </button>
            <button
              type="button"
              className="btn-subtle btn-compact"
              aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen((v) => !v)}
              data-testid="shop-filters-toggle"
            >
              {filtersOpen ? 'Filters ▲' : 'Filters ▼'}
            </button>
          </div>
        </div>

        <p className="muted-text" data-testid="shopping-inactive-note">
          {formatShopFilterSummary(horizonDays, maxCadenceDays, inactiveCutoffDays, inactiveCount)}
          {offersBusy ? ' · Checking deals…' : ''}
        </p>

        {offerMatches.cartVouchers.length > 0 && (
          <div className="voucher-strip" data-testid="cart-vouchers-strip">
            {offerMatches.cartVouchers.map(({ offer }) => (
              <span key={offer.id} className="offer-badge offer-badge-coupon">
                {offer.discountLabel} · {offer.title}
                {offer.isActivated ? ' ✓' : ''}
              </span>
            ))}
          </div>
        )}

        {offersError && (
          <div className="banner banner-warning" data-testid="shop-deals-error">
            {offersError}
          </div>
        )}

        {filtersOpen && (
          <div className="card-stack disclosure-body" data-testid="shop-filters-panel">
            <div className="field-group">
              <label className="field-label" htmlFor="horizon-select">
                Horizon (days ahead)
              </label>
              <select
                id="horizon-select"
                value={horizonDays}
                onChange={(e) => onHorizonChange(Number(e.target.value))}
                data-testid="horizon-select"
              >
                {[1, 2, 3, 5, 7, 10, 14].map((d) => (
                  <option key={d} value={d}>
                    Next {d} {d === 1 ? 'day' : 'days'}
                  </option>
                ))}
              </select>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="max-cadence-select">
                Regular Staples (Max Days Between Buys)
              </label>
              <select
                id="max-cadence-select"
                value={maxCadenceDays}
                onChange={(e) => onMaxCadenceChange(Number(e.target.value))}
                data-testid="max-cadence-select"
              >
                {MAX_CADENCE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="inactive-cutoff-select">
                Max Overdue Limit
              </label>
              <select
                id="inactive-cutoff-select"
                value={inactiveCutoffDays}
                onChange={(e) => onInactiveCutoffChange(Number(e.target.value))}
                data-testid="inactive-cutoff-select"
              >
                {INACTIVE_CUTOFF_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            {canRefreshOffers && (
              <div className="inline-deals-row">
                <span className="muted-text">
                  {offersUpdatedAt
                    ? `Deals updated ${new Date(offersUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                    : 'Deals auto-check daily'}
                </span>
                <button
                  type="button"
                  className="btn-subtle btn-compact"
                  disabled={offersBusy}
                  onClick={onRefreshOffers}
                  data-testid="shop-refresh-deals-btn"
                >
                  {offersBusy ? 'Checking…' : 'Refresh Deals'}
                </button>
              </div>
            )}
          </div>
        )}

        {copiedMsg && copiedMsg !== 'Copied' && (
          <span className="muted-text" data-testid="copy-feedback">
            {copiedMsg}
          </span>
        )}
      </section>

      <div className="card-stack" data-testid="shopping-items">
        {dueItems.length === 0 ? (
          <div className="card">
            <p className="muted-text">
              Nothing projected to run out in the next {horizonDays} days.
            </p>
          </div>
        ) : (
          dueItems.map((item) => {
            const meta = classifyDepletionUrgency(item.urgency);
            const itemDeals = offerMatches.matchesByProductKey.get(item.productKey) ?? [];
            const hasActiveDeal = itemDeals.some((d) => d.validity === 'active');
            const rowClasses = ['shopping-row'];
            if (item.checkedOnShoppingList) rowClasses.push('checked');
            if (hasActiveDeal) rowClasses.push('card-has-deal');
            return (
              <div
                key={item.productKey}
                className={rowClasses.join(' ')}
                data-testid={`shopping-row-${item.productKey}`}
              >
                <input
                  type="checkbox"
                  className="shopping-checkbox"
                  aria-label={`Mark ${item.displayName} bought`}
                  checked={item.checkedOnShoppingList}
                  onChange={(e) => void onToggleChecked(item.productKey, e.target.checked)}
                />
                <button
                  type="button"
                  style={{
                    flex: 1,
                    border: 'none',
                    background: 'transparent',
                    padding: 0,
                    justifyContent: 'flex-start',
                    textAlign: 'left',
                    minHeight: 'auto',
                  }}
                  onClick={() => onSelectProduct(item.productKey)}
                >
                  <div style={{ minWidth: 0 }}>
                    <div className="product-name">{item.displayName}</div>
                    <div className="product-meta">
                      <span>
                        {item.lastPurchaseQty} {item.unit}
                      </span>
                      {item.predictedRunoutDate && <span>Out {item.predictedRunoutDate}</span>}
                    </div>
                    {itemDeals.length > 0 && (
                      <div className="offer-badge-row">
                        {itemDeals.slice(0, 2).map((deal) => (
                          <span
                            key={deal.offer.id}
                            className={getOfferBadgeClass(deal)}
                            data-testid="shop-offer-badge"
                          >
                            {formatCompactDealBadge(deal)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </button>
                <span className={`pill pill-${meta.tone}`}>{meta.shortLabel}</span>
              </div>
            );
          })
        )}
      </div>

      {stockUpDealItems.length > 0 && (
        <section className="card card-stack" data-testid="stock-up-deals-section">
          <div className="row-between">
            <h3 className="section-title" style={{ fontSize: 15 }}>
              Stock Up — On Sale Now
            </h3>
            <span className="offer-badge">{stockUpDealItems.length} deals</span>
          </div>
          <div className="card-stack">
            {stockUpDealItems.map((item) => {
              const itemDeals = offerMatches.matchesByProductKey.get(item.productKey) ?? [];
              return (
                <button
                  key={item.productKey}
                  type="button"
                  className="product-card card-has-deal"
                  data-testid={`stock-up-deal-${item.productKey}`}
                  onClick={() => onSelectProduct(item.productKey)}
                >
                  <div className="product-card-top">
                    <div style={{ minWidth: 0 }}>
                      <div className="product-name">{item.displayName}</div>
                      <div className="product-meta">
                        <span>{item.category}</span>
                        {item.daysRemaining !== null && (
                          <span>~{Math.round(item.daysRemaining)}d left</span>
                        )}
                      </div>
                    </div>
                    <span className="pill pill-success">Stocked</span>
                  </div>
                  <div className="offer-badge-row">
                    {itemDeals.slice(0, 2).map((deal) => (
                      <span key={deal.offer.id} className={getOfferBadgeClass(deal)}>
                        {formatCompactDealBadge(deal)}
                      </span>
                    ))}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
