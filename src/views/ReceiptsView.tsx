import { useState } from 'react';
import type { Receipt } from '../types/models';

export interface ReceiptsViewProps {
  receipts: Receipt[];
  onSelectReceipt: (receiptId: string) => void;
  onExportBackup: () => Promise<string>;
}

const SOURCE_LABELS: Record<Receipt['source'], string> = {
  lidl_plus_api: 'Lidl Plus',
  lidl_mla_web: 'MLA Web',
  json_import: 'Imported',
  manual: 'Manual',
  sample: 'Sample',
};

export function ReceiptsView({
  receipts,
  onSelectReceipt,
  onExportBackup,
}: ReceiptsViewProps) {
  const [exportStatus, setExportStatus] = useState<string | null>(null);

  const totalSpend = receipts.reduce((acc, r) => acc + r.totalAmount, 0);
  const totalSavings = receipts.reduce((acc, r) => acc + r.totalDiscount, 0);

  const handleExport = async () => {
    const json = await onExportBackup();
    try {
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `receipt-monitor-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // Fallback for non-download environments
    }
    setExportStatus(`Exported ${receipts.length} receipt(s) (${json.length} bytes).`);
  };

  return (
    <div className="card-stack" data-testid="receipts-view">
      <section className="card card-stack">
        <div className="row-between">
          <div>
            <h2 className="section-title">Receipts Explorer</h2>
            <p className="muted-text" data-testid="receipts-summary">
              {receipts.length} stored • {totalSpend.toFixed(2)} RON spent
              {totalSavings > 0 ? ` • ${totalSavings.toFixed(2)} RON saved` : ''}
            </p>
          </div>
          <button
            type="button"
            className="btn-subtle"
            data-testid="export-backup-btn"
            onClick={() => void handleExport()}
          >
            Export JSON
          </button>
        </div>
        {exportStatus && (
          <div className="banner banner-success" data-testid="export-status">
            {exportStatus}
          </div>
        )}
      </section>

      <div className="card-stack" data-testid="receipts-list">
        {receipts.length === 0 ? (
          <div className="card">
            <p className="muted-text">No receipts saved yet. Sync or import from the Sync tab.</p>
          </div>
        ) : (
          receipts.map((rcpt) => (
            <button
              key={rcpt.id}
              type="button"
              className="product-card"
              data-testid={`receipt-row-${rcpt.id}`}
              onClick={() => onSelectReceipt(rcpt.id)}
            >
              <div className="product-card-top">
                <div style={{ minWidth: 0 }}>
                  <div className="product-name">{rcpt.storeName}</div>
                  <div className="product-meta">
                    <span>{rcpt.purchasedAt.slice(0, 10)}</span>
                    <span>
                      {rcpt.items.length > 0
                        ? `${rcpt.items.length} line items`
                        : `${rcpt.articlesCount} articles (summary only)`}
                    </span>
                  </div>
                </div>
                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <div className="product-name">
                    {rcpt.totalAmount.toFixed(2)} {rcpt.currency}
                  </div>
                  <span
                    className={`pill ${
                      rcpt.isNativeOnlySummary ? 'pill-warning' : 'pill-neutral'
                    }`}
                  >
                    {rcpt.isNativeOnlySummary ? 'NATIVE' : SOURCE_LABELS[rcpt.source]}
                  </span>
                </div>
              </div>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
