import { useState } from 'react';
import type { MatchedLidlOffer, ProductAlias, ProductForecast } from '../types/models';
import { formatDisplayName } from '../domain/normalization';
import { formatOfferDateRange } from '../domain/offerMatching';
import {
  buildProductDebugSnapshot,
  formatInactiveReasonMessage,
} from '../utils/debugExport';
import { classifyDepletionUrgency, isInactiveUrgency } from '../utils/statusClassifier';
import { PriceHistoryChart } from './PriceHistoryChart';

export interface ProductDetailSheetProps {
  product: ProductForecast;
  allForecasts: ProductForecast[];
  aliases: ProductAlias[];
  matchedOffers?: readonly MatchedLidlOffer[];
  onClose: () => void;
  onMarkOutNow: (productKey: string) => Promise<void>;
  onRestockToday: (product: ProductForecast) => Promise<void>;
  onSetManualRemaining: (productKey: string, qty: number) => Promise<void>;
  onTogglePin: (productKey: string, pinned: boolean) => Promise<void>;
  onToggleIgnore: (productKey: string, ignored: boolean) => Promise<void>;
  onSetExcludeFromClustering: (
    productKey: string,
    exclude: boolean,
    fallbackDisplayName: string,
    fallbackCategory: string,
  ) => Promise<void>;
  onMergeAlias: (fromKey: string, intoKey: string) => Promise<void>;
  onRemoveAlias: (fromKey: string) => Promise<void>;
}

export function ProductDetailSheet({
  product,
  allForecasts,
  aliases,
  matchedOffers = [],
  onClose,
  onMarkOutNow,
  onRestockToday,
  onSetManualRemaining,
  onTogglePin,
  onToggleIgnore,
  onSetExcludeFromClustering,
  onMergeAlias,
  onRemoveAlias,
}: ProductDetailSheetProps) {
  const [manualStockInput, setManualStockInput] = useState(
    String(product.estimatedRemaining),
  );
  const incomingAliases = aliases.filter((a) => a.intoKey === product.productKey);
  const [mergeSourceKey, setMergeSourceKey] = useState('');
  const [mergeOpen, setMergeOpen] = useState(() => incomingAliases.length > 0);
  const [busy, setBusy] = useState(false);
  const [debugOpen, setDebugOpen] = useState(false);
  const [debugCopyMsg, setDebugCopyMsg] = useState<string | null>(null);

  const meta = classifyDepletionUrgency(product.urgency);
  const hasMultipleVariants =
    product.clusteredVariants.length > 1 || product.mergedKeys.length > 0;

  const mergeCandidates = allForecasts.filter(
    (f) => f.productKey !== product.productKey,
  );

  const runAction = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const handleCopyItemDebug = async () => {
    const json = JSON.stringify(buildProductDebugSnapshot(product), null, 2);
    try {
      await navigator.clipboard.writeText(json);
      setDebugCopyMsg('Copied debug JSON');
    } catch {
      setDebugCopyMsg('Clipboard unavailable — use Settings → Export Debug Report');
    }
  };

  return (
    <div
      className="sheet-backdrop"
      data-testid="product-detail-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="sheet-panel"
        role="dialog"
        aria-modal="true"
        aria-label={product.displayName}
        data-testid="product-detail-sheet"
      >
        <div className="row-between">
          <div style={{ minWidth: 0 }}>
            <h2 className="section-title" data-testid="product-detail-title">
              {product.displayName}
            </h2>
            <p className="muted-text">
              {product.category} • {product.purchaseCount} purchases
              {product.clusteredVariants.length > 1
                ? ` • ${product.clusteredVariants.length} grouped variants`
                : ''}
              {product.barcodes.length > 0 ? ` • EAN ${product.barcodes[0]}` : ''}
            </p>
          </div>
          <button
            type="button"
            className="btn-subtle"
            onClick={onClose}
            data-testid="close-product-detail-btn"
          >
            Close
          </button>
        </div>

        <div className="kpi-grid">
          <div className="kpi-box">
            <div className="kpi-value" data-testid="detail-remaining">
              {product.estimatedRemaining} {product.unit}
            </div>
            <div className="kpi-label">Est. left</div>
          </div>
          <div className="kpi-box">
            <div className="kpi-value" data-testid="detail-days-left">
              {product.daysRemaining === null
                ? '—'
                : `${Math.round(product.daysRemaining)}d`}
            </div>
            <div className="kpi-label">Days left</div>
          </div>
          <div className="kpi-box">
            <div className="kpi-value" data-testid="detail-avg-price">
              {product.avgUnitPrice.toFixed(2)}
            </div>
            <div className="kpi-label">Avg RON</div>
          </div>
        </div>

        <div className="row-between">
          <span className={`pill pill-${meta.tone}`} data-testid="detail-urgency-pill">
            {meta.label}
          </span>
          <span className="muted-text">
            {product.dailyRate > 0
              ? `Burn: ${product.dailyRate} ${product.unit}/day`
              : 'Need 2+ buys to estimate cadence'}
            {product.predictedRunoutDate ? ` • Out ~${product.predictedRunoutDate}` : ''}
          </span>
        </div>

        {isInactiveUrgency(product.urgency) && (
          <div className="banner banner-info" data-testid="detail-inactive-banner">
            <span>
              {formatInactiveReasonMessage(product)} Tap <strong>Pin Staple</strong> or{' '}
              <strong>Bought Today</strong> to reactivate it.
            </span>
          </div>
        )}

        {matchedOffers.length > 0 && (
          <div className="card card-stack" data-testid="product-active-offers">
            <div className="row-between">
              <h3 className="section-title" style={{ fontSize: 15 }}>
                Active Lidl Offers &amp; Coupons
              </h3>
              <span className="offer-badge">{matchedOffers.length} matched</span>
            </div>
            <div className="card-stack">
              {matchedOffers.map(({ offer, validity }) => {
                const isCoupon = offer.source === 'lidl_plus_coupon';
                const dateRange = formatOfferDateRange(offer.startDate, offer.endDate);
                return (
                  <div
                    key={offer.id}
                    className={isCoupon ? 'offer-detail-item is-coupon' : 'offer-detail-item'}
                    data-testid="detail-offer-row"
                  >
                    <div className="row-between">
                      <span
                        className={isCoupon ? 'offer-badge offer-badge-coupon' : 'offer-badge'}
                      >
                        {isCoupon ? 'Lidl Plus Coupon' : 'Weekly Offer'} ·{' '}
                        {offer.discountLabel || 'Deal'}
                      </span>
                      <span className="muted-text" style={{ fontSize: 12 }}>
                        {validity === 'upcoming' ? `Upcoming (${dateRange})` : dateRange}
                      </span>
                    </div>
                    <div style={{ fontWeight: 700, fontSize: 14 }}>
                      {offer.brand ? `${offer.brand} ` : ''}
                      {offer.title}
                    </div>
                    {offer.price !== null && (
                      <div style={{ fontSize: 14, fontWeight: 700 }}>
                        {offer.price.toFixed(2)} {offer.currency}
                        {offer.oldPrice !== null && (
                          <span className="offer-price-old">
                            {offer.oldPrice.toFixed(2)} {offer.currency}
                          </span>
                        )}
                        {offer.packaging && (
                          <span className="muted-text" style={{ fontWeight: 400, marginLeft: 8 }}>
                            {offer.packaging}
                          </span>
                        )}
                      </div>
                    )}
                    {isCoupon && (
                      <div className="muted-text" style={{ fontSize: 12 }}>
                        {offer.isActivated
                          ? 'Activated in Lidl Plus ✓ — ready to scan at checkout.'
                          : 'Not activated yet — activate in your Lidl Plus app before checkout.'}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Interactive Unit Price History Graph (multi-line when variants are grouped) */}
        <PriceHistoryChart history={product.history} unit={product.unit} />

        {/* Quick Stock Actions */}
        <div className="two-col-grid">
          <button
            type="button"
            className="btn-danger"
            disabled={busy}
            onClick={() => void runAction(() => onMarkOutNow(product.productKey))}
            data-testid="mark-out-now-btn"
          >
            Mark Out Now
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() => void runAction(() => onRestockToday(product))}
            data-testid="restock-today-btn"
          >
            Bought Today (+{product.lastPurchaseQty} {product.unit})
          </button>
        </div>

        <div className="two-col-grid">
          <button
            type="button"
            className="btn-subtle"
            disabled={busy}
            onClick={() =>
              void runAction(() => onTogglePin(product.productKey, !product.pinned))
            }
            data-testid="toggle-pin-btn"
          >
            {product.pinned ? '★ Pinned' : 'Pin Staple'}
          </button>
          <button
            type="button"
            className="btn-subtle"
            disabled={busy}
            onClick={() =>
              void runAction(() => onToggleIgnore(product.productKey, !product.ignored))
            }
            data-testid="toggle-ignore-btn"
          >
            {product.ignored ? 'Unignore Staple' : 'Ignore from Alerts'}
          </button>
        </div>

        {/* Manual Remaining Override */}
        <div className="card card-stack">
          <label className="field-label" htmlFor="manual-stock-input">
            Set Exact Remaining Stock ({product.unit})
          </label>
          <div className="two-col-grid">
            <input
              id="manual-stock-input"
              type="number"
              min="0"
              step="0.25"
              value={manualStockInput}
              onChange={(e) => setManualStockInput(e.target.value)}
              data-testid="manual-stock-input"
            />
            <button
              type="button"
              className="btn-subtle"
              disabled={busy}
              onClick={() =>
                void runAction(() =>
                  onSetManualRemaining(
                    product.productKey,
                    Math.max(0, Number(manualStockInput) || 0),
                  ),
                )
              }
              data-testid="save-manual-stock-btn"
            >
              Update Stock
            </button>
          </div>
        </div>

        {/* Auto-Grouped Similar Variants */}
        {product.clusteredVariants.length > 1 && (
          <div className="card card-stack" data-testid="auto-cluster-section">
            <h3 className="section-title" style={{ fontSize: 15 }}>
              Grouped Variants ({product.clusteredVariants.length})
            </h3>
            <div className="history-list" data-testid="auto-cluster-variants-list">
              {product.clusteredVariants.map((variant) => (
                <div key={variant.productKey} className="history-row">
                  <div style={{ minWidth: 0 }}>
                    <div>
                      <strong>{variant.displayName}</strong>
                    </div>
                    <div className="muted-text">
                      {variant.purchaseCount}{' '}
                      {variant.purchaseCount === 1 ? 'buy' : 'buys'}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn-subtle btn-compact"
                    disabled={busy}
                    onClick={() =>
                      void runAction(() =>
                        onSetExcludeFromClustering(
                          variant.productKey,
                          true,
                          variant.displayName,
                          product.category,
                        ),
                      )
                    }
                    data-testid={`split-variant-${variant.productKey}`}
                  >
                    Keep Separate
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {product.excludeFromClustering && (
          <div className="banner banner-info" data-testid="cluster-excluded-banner">
            <span>Kept separate from automatic grouping.</span>
            <button
              type="button"
              className="btn-subtle btn-compact"
              disabled={busy}
              onClick={() =>
                void runAction(() =>
                  onSetExcludeFromClustering(
                    product.productKey,
                    false,
                    product.displayName,
                    product.category,
                  ),
                )
              }
              data-testid="reenable-clustering-btn"
            >
              Re-enable Grouping
            </button>
          </div>
        )}

        {/* Alias Merging (collapsed until needed unless aliases already exist) */}
        <div className="card">
          <button
            type="button"
            className="row-between disclosure-toggle"
            aria-expanded={mergeOpen}
            onClick={() => setMergeOpen((prev) => !prev)}
            data-testid="merge-sku-toggle"
          >
            <span className="section-title" style={{ fontSize: 15 }}>
              Merge Equivalent SKUs
              {incomingAliases.length > 0 ? ` (${incomingAliases.length})` : ''}
            </span>
            <span className="muted-text" aria-hidden="true">
              {mergeOpen ? 'Hide ▲' : 'Show ▼'}
            </span>
          </button>

          {mergeOpen && (
            <div className="card-stack disclosure-body" style={{ marginTop: 10 }}>
              {mergeCandidates.length > 0 && (
                <div className="card-stack">
                  <select
                    aria-label="Select product to merge into this staple"
                    value={mergeSourceKey}
                    onChange={(e) => setMergeSourceKey(e.target.value)}
                    data-testid="merge-alias-select"
                  >
                    <option value="">Choose another staple to merge…</option>
                    {mergeCandidates.map((cand) => (
                      <option key={cand.productKey} value={cand.productKey}>
                        {cand.displayName} ({cand.purchaseCount} buys)
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy || !mergeSourceKey}
                    onClick={() =>
                      void runAction(async () => {
                        await onMergeAlias(mergeSourceKey, product.productKey);
                        setMergeSourceKey('');
                      })
                    }
                    data-testid="merge-alias-btn"
                  >
                    Merge into {product.displayName}
                  </button>
                </div>
              )}

              {incomingAliases.length > 0 && (
                <div className="history-list" data-testid="merged-aliases-list">
                  {incomingAliases.map((alias) => (
                    <div key={alias.fromKey} className="history-row">
                      <span>Merged: {alias.fromKey}</span>
                      <button
                        type="button"
                        className="btn-subtle btn-compact"
                        onClick={() => void runAction(() => onRemoveAlias(alias.fromKey))}
                        data-testid={`unmerge-${alias.fromKey}`}
                      >
                        Unmerge
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Purchase History */}
        <div className="card-stack">
          <h3 className="section-title" style={{ fontSize: 15 }}>
            Purchase History
          </h3>
          <div className="history-list" data-testid="product-history-list">
            {product.history.map((obs, idx) => (
              <div key={`${obs.receiptId}-${idx}`} className="history-row">
                <div style={{ minWidth: 0 }}>
                  <div>
                    <strong>{obs.purchasedAt.slice(0, 10)}</strong> • {obs.baseQuantity}{' '}
                    {obs.unit}
                  </div>
                  <div className="muted-text">
                    {hasMultipleVariants
                      ? `${formatDisplayName(obs.rawName)} • ${obs.storeName}`
                      : obs.storeName}
                  </div>
                </div>
                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <div>{obs.lineTotal.toFixed(2)} RON</div>
                  <div className="muted-text">
                    {obs.unitPrice.toFixed(2)}/u
                    {obs.discount > 0 ? ` (-${obs.discount.toFixed(2)})` : ''}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Collapsible Forecast & Grouping Debug Info */}
        <div className="card card-stack">
          <div className="row-between">
            <h3 className="section-title" style={{ fontSize: 14 }}>
              Forecast &amp; Grouping Debug
            </h3>
            <button
              type="button"
              className="btn-subtle"
              style={{ minHeight: 36, padding: '4px 10px' }}
              aria-expanded={debugOpen}
              onClick={() => setDebugOpen((v) => !v)}
              data-testid="product-debug-toggle"
            >
              {debugOpen ? 'Hide ▲' : 'Inspect ▼'}
            </button>
          </div>
          {debugOpen && (
            <div className="card-stack" data-testid="product-debug-panel">
              <div className="muted-text" style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
                <div>Key: {product.productKey}</div>
                <div>
                  Grouping: {product.debug.clusterMethod}
                  {product.debug.clusterFamilyLabel ? ` (${product.debug.clusterFamilyLabel})` : ''}
                </div>
                {product.debug.llmModel && (
                  <div>AI Classifier: {product.debug.llmModel}</div>
                )}
                <div>
                  Urgency: {product.debug.baseUrgency} → {product.urgency}
                  {product.inactiveReason ? ` (${product.inactiveReason})` : ''}
                </div>
                <div>
                  Events: {product.debug.sameDayEventCount} • Last buy:{' '}
                  {product.debug.daysSinceLastPurchase}d ago • Avg cadence:{' '}
                  {product.avgIntervalDays === null ? '—' : `${product.avgIntervalDays}d`} (limit{' '}
                  {product.debug.maxCadenceDays}d)
                </div>
                <div>
                  Used intervals (d):{' '}
                  {product.debug.usedIntervalsDays.length > 0
                    ? product.debug.usedIntervalsDays.join(', ')
                    : 'none'}
                </div>
                {product.debug.skippedOutlierIntervalsDays.length > 0 && (
                  <div>
                    Trimmed outlier gaps (d):{' '}
                    {product.debug.skippedOutlierIntervalsDays.join(', ')}
                  </div>
                )}
              </div>
              <div className="row-between">
                <button
                  type="button"
                  className="btn-subtle"
                  style={{ minHeight: 36, padding: '4px 12px' }}
                  onClick={() => void handleCopyItemDebug()}
                  data-testid="copy-item-debug-btn"
                >
                  Copy Debug JSON
                </button>
                {debugCopyMsg && (
                  <span className="muted-text" data-testid="item-debug-feedback">
                    {debugCopyMsg}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}


