import { useState } from 'react';
import type { Receipt } from '../types/models';

export interface ReceiptDetailSheetProps {
  receipt: Receipt;
  onClose: () => void;
  onSaveNotes: (receiptId: string, notes: string) => Promise<void>;
  onDeleteReceipt: (receiptId: string) => Promise<void>;
}

export function ReceiptDetailSheet({
  receipt,
  onClose,
  onSaveNotes,
  onDeleteReceipt,
}: ReceiptDetailSheetProps) {
  const [notes, setNotes] = useState(receipt.notes ?? '');
  const [busy, setBusy] = useState(false);

  const handleSaveNotes = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onSaveNotes(receipt.id, notes.trim());
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onDeleteReceipt(receipt.id);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="sheet-backdrop"
      data-testid="receipt-detail-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="sheet-panel"
        role="dialog"
        aria-modal="true"
        aria-label={`Receipt from ${receipt.storeName}`}
        data-testid="receipt-detail-sheet"
      >
        <div className="row-between">
          <div style={{ minWidth: 0 }}>
            <h2 className="section-title">{receipt.storeName}</h2>
            <p className="muted-text">
              {receipt.purchasedAt.slice(0, 10)} • {receipt.totalAmount.toFixed(2)}{' '}
              {receipt.currency}
              {receipt.totalDiscount > 0
                ? ` • Saved ${receipt.totalDiscount.toFixed(2)} ${receipt.currency}`
                : ''}
            </p>
          </div>
          <button
            type="button"
            className="btn-subtle"
            onClick={onClose}
            data-testid="close-receipt-detail-btn"
          >
            Close
          </button>
        </div>

        {receipt.isNativeOnlySummary ? (
          <div className="banner banner-warning" data-testid="receipt-native-warning">
            <strong>Summary-only Romanian web receipt (type=0 / NATIVE)</strong>
            <span>
              Lidl Romania&apos;s web portal (<code>lidl.ro/mre</code>) omits itemized lines for
              this receipt ({receipt.articlesCount} articles). Sync with a Lidl Plus mobile token to
              upgrade it with full line items.
            </span>
          </div>
        ) : (
          <div className="history-list" data-testid="receipt-items-list">
            {receipt.items.map((item) => (
              <div key={item.id} className="history-row">
                <div style={{ minWidth: 0 }}>
                  <div>
                    <strong>{item.displayName}</strong>
                  </div>
                  <div className="muted-text">
                    {item.quantity} × {item.unitPrice.toFixed(2)} {receipt.currency}
                    {item.barcode ? ` • EAN ${item.barcode}` : ''}
                  </div>
                </div>
                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <div>
                    {item.lineTotal.toFixed(2)} {receipt.currency}
                  </div>
                  {item.discount > 0 && (
                    <div className="muted-text">-{item.discount.toFixed(2)}</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="card card-stack">
          <label className="field-label" htmlFor="receipt-notes-input">
            Receipt Notes
          </label>
          <input
            id="receipt-notes-input"
            type="text"
            placeholder="Optional household note…"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            data-testid="receipt-notes-input"
          />
          <button
            type="button"
            className="btn-subtle"
            disabled={busy}
            onClick={() => void handleSaveNotes()}
            data-testid="save-receipt-notes-btn"
          >
            Save Note
          </button>
        </div>

        <button
          type="button"
          className="btn-danger"
          disabled={busy}
          onClick={() => void handleDelete()}
          data-testid="delete-receipt-btn"
        >
          Delete Receipt
        </button>
      </div>
    </div>
  );
}
