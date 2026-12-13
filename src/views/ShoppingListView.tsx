import { useMemo, useState } from 'react';
import type { ProductForecast } from '../types/models';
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
  onHorizonChange: (days: number) => void;
  onInactiveCutoffChange: (days: number) => void;
  onMaxCadenceChange: (days: number) => void;
  onToggleChecked: (productKey: string, checked: boolean) => Promise<void>;
  onSelectProduct: (productKey: string) => void;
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

export function ShoppingListView({
  forecasts,
  horizonDays,
  inactiveCutoffDays,
  maxCadenceDays,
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

  const inactiveCount = useMemo(
    () => forecasts.filter((item) => !item.ignored && isInactiveUrgency(item.urgency)).length,
    [forecasts],
  );

  const uncheckedCount = dueItems.filter((i) => !i.checkedOnShoppingList).length;

  const handleCopy = async () => {
    const lines = dueItems
      .filter((i) => !i.checkedOnShoppingList)
      .map(
        (i) =>
          `- ${i.displayName} (buy ~${Math.round(i.lastPurchaseQty * 100) / 100} ${i.unit}${
            i.predictedRunoutDate ? `, out ${i.predictedRunoutDate}` : ''
          })`,
      );
    const text = lines.length > 0 ? lines.join('\n') : 'Pantry is stocked!';
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMsg('Copied to clipboard');
    } catch {
      setCopiedMsg(text);
    }
  };

  return (
    <div className="card-stack" data-testid="shopping-list-view">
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
            return (
              <div
                key={item.productKey}
                className={`shopping-row ${item.checkedOnShoppingList ? 'checked' : ''}`}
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
                  </div>
                </button>
                <span className={`pill pill-${meta.tone}`}>{meta.shortLabel}</span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
