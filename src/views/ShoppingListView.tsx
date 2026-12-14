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

function formatShoppingDealsSubtitle(
  dueWithDealsCount: number,
  stockUpCount: number,
  activeOfferCount: number,
  upcomingOfferCount: number,
  offersBusy: boolean,
  offersUpdatedAt: number | null,
): string {
  if (offersBusy && activeOfferCount === 0 && upcomingOfferCount === 0) {
    return 'Auto-checking active Lidl offers & personal coupons…';
  }
  if (activeOfferCount > 0 || upcomingOfferCount > 0) {
    const timeSuffix = offersUpdatedAt
      ? ` · Updated ${new Date(offersUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
      : '';
    return `${dueWithDealsCount} on your list + ${stockUpCount} stocked staple(s) on sale now${timeSuffix}.`;
  }
  return 'Checks active weekly Lidl offers & your personal Lidl Plus coupons automatically.';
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

  const dueWithDealsCount = useMemo(
    () =>
      dueItems.filter((item) => offerMatches.anyDealProductKeys.has(item.productKey)).length,
    [dueItems, offerMatches],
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
      setCopiedMsg('Copied to clipboard');
    } catch {
      setCopiedMsg(text);
    }
  };

  const showDealsBanner =
    canRefreshOffers ||
    offerMatches.activeOfferCount > 0 ||
    offerMatches.upcomingOfferCount > 0 ||
    offerMatches.cartVouchers.length > 0;

  return (
    <div className="card-stack" data-testid="shopping-list-view">
      {showDealsBanner && (
        <section className="card card-stack" data-testid="shopping-deals-banner">
          <div className="row-between">
            <div style={{ minWidth: 0 }}>
              <h2 className="section-title">Active Lidl Offers &amp; Coupons</h2>
              <p className="muted-text">
                {formatShoppingDealsSubtitle(
                  dueWithDealsCount,
                  stockUpDealItems.length,
                  offerMatches.activeOfferCount,
                  offerMatches.upcomingOfferCount,
                  offersBusy,
                  offersUpdatedAt,
                )}
              </p>
            </div>
            {canRefreshOffers && (
              <button
                type="button"
                className="btn-subtle"
                style={{ minHeight: 36, padding: '6px 12px', flexShrink: 0 }}
                disabled={offersBusy}
                onClick={onRefreshOffers}
                data-testid="shop-refresh-deals-btn"
              >
                {offersBusy ? 'Checking…' : 'Refresh Deals'}
              </button>
            )}
          </div>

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
        </section>
      )}

      <section className="card card-stack">
        <div className="row-between">
          <div>
            <h2 className="section-title">Smart Shopping List</h2>
            <p className="muted-text">
              Auto-populated with regular staples projected to run out within {horizonDays} days.
            </p>
          </div>
          <span className="pill pill-info" data-testid="shopping-due-count">
            {uncheckedCount} to buy
          </span>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="horizon-select">
            Shopping Horizon (days ahead)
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
            Regular Staples Only (Max Days Between Buys)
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
            Max Overdue Limit (Hide Older as Inactive)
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

        {inactiveCount > 0 && (
          <p className="muted-text" data-testid="shopping-inactive-note">
            {inactiveCount} infrequent or older {inactiveCount === 1 ? 'item is' : 'items are'}{' '}
            hidden as inactive. Pin any item in Pantry to keep it active.
          </p>
        )}

        <div className="row-between">
          <button
            type="button"
            className="btn-primary"
            onClick={() => void handleCopy()}
            data-testid="copy-shopping-list-btn"
          >
            Copy Shopping List
          </button>
          {copiedMsg && (
            <span className="muted-text" data-testid="copy-feedback">
              {copiedMsg}
            </span>
          )}
        </div>
      </section>

      <div className="card-stack" data-testid="shopping-items">
        {dueItems.length === 0 ? (
          <div className="card">
            <p className="muted-text">
              Nothing projected to run out in the next {horizonDays} days. Increase the horizon or
              import more receipts.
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
                      <span>Usual buy: {item.lastPurchaseQty} {item.unit}</span>
                      {item.predictedRunoutDate && <span>Out: {item.predictedRunoutDate}</span>}
                      {item.clusteredVariants.length > 1 && (
                        <span>{item.clusteredVariants.length} variants</span>
                      )}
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
            <div>
              <h3 className="section-title" style={{ fontSize: 15 }}>
                Stock Up — Your Staples on Sale Now
              </h3>
              <p className="muted-text">
                Currently stocked at home, but discounted at Lidl right now.
              </p>
            </div>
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
