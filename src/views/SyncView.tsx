import { useRef, useState } from 'react';
import type { LidlSyncMode, SyncCheckpoint } from '../types/models';
import {
  exchangePkceCodeWithProxy,
  generateLidlPlusPkceSession,
} from '../api/lidlProxyClient';
import { classifySyncStatus } from '../utils/statusClassifier';

export interface SyncViewProps {
  syncCheckpoint: SyncCheckpoint;
  isSyncBusy: boolean;
  syncErrorMessage: string | null;
  syncDiagnostics: string[];
  proxyUrl: string;
  proxyAccessKey: string;
  hasBundledAccessKey: boolean;
  syncMode: LidlSyncMode;
  country: string;
  refreshToken: string;
  mlaCookie: string;
  onProxyUrlChange: (url: string) => void;
  onProxyAccessKeyChange: (key: string) => void;
  onSyncModeChange: (mode: LidlSyncMode) => void;
  onCountryChange: (country: string) => void;
  onRefreshTokenChange: (token: string) => void;
  onMlaCookieChange: (cookie: string) => void;
  onTriggerSync: () => void;
  onCancelSync: () => void;
  onImportRawText: (rawText: string) => Promise<{
    addedCount: number;
    upgradedCount: number;
    skippedCount: number;
    nativeOnlyCount: number;
    warnings: string[];
  }>;
  onManualQuickLog: (name: string, qty: number, unitPrice: number) => Promise<void>;
  onLoadSampleData: () => Promise<void>;
  onClearAllData: () => Promise<void>;
}

export function SyncView({
  syncCheckpoint,
  isSyncBusy,
  syncErrorMessage,
  syncDiagnostics,
  proxyUrl,
  proxyAccessKey,
  hasBundledAccessKey,
  syncMode,
  country,
  refreshToken,
  mlaCookie,
  onProxyUrlChange,
  onProxyAccessKeyChange,
  onSyncModeChange,
  onCountryChange,
  onRefreshTokenChange,
  onMlaCookieChange,
  onTriggerSync,
  onCancelSync,
  onImportRawText,
  onManualQuickLog,
  onLoadSampleData,
  onClearAllData,
}: SyncViewProps) {
  const [pkceAuthUrl, setPkceAuthUrl] = useState<string | null>(null);
  const [pkceVerifier, setPkceVerifier] = useState<string>('');
  const [callbackInput, setCallbackInput] = useState('');
  const [pkceFeedback, setPkceFeedback] = useState<string | null>(null);
  const [exchangingPkce, setExchangingPkce] = useState(false);

  const [importText, setImportText] = useState('');
  const [importFeedback, setImportFeedback] = useState<string | null>(null);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);

  const [manualName, setManualName] = useState('');
  const [manualQty, setManualQty] = useState('1');
  const [manualPrice, setManualPrice] = useState('6.99');
  const [manualFeedback, setManualFeedback] = useState<string | null>(null);

  const importInFlightRef = useRef(false);
  const manualInFlightRef = useRef(false);

  const statusBadge = classifySyncStatus(syncCheckpoint.status, isSyncBusy);

  const handleStartPkce = async () => {
    setPkceFeedback(null);
    const session = await generateLidlPlusPkceSession(country, `${country.toLowerCase()}-${country}`);
    setPkceAuthUrl(session.authUrl);
    setPkceVerifier(session.codeVerifier);
  };

  const handleExchangePkce = async () => {
    if (exchangingPkce) return;
    setExchangingPkce(true);
    setPkceFeedback(null);
    try {
      const result = await exchangePkceCodeWithProxy(
        proxyUrl,
        callbackInput,
        pkceVerifier,
        undefined,
        proxyAccessKey,
      );
      onRefreshTokenChange(result.refreshToken);
      setCallbackInput('');
      setPkceFeedback('Refresh token saved in session memory. Tap Sync Receipts now!');
    } catch (err) {
      setPkceFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setExchangingPkce(false);
    }
  };

  const handleImportSubmit = async () => {
    if (importInFlightRef.current) return;
    importInFlightRef.current = true;
    setImportFeedback(null);
    setImportWarnings([]);
    try {
      const res = await onImportRawText(importText);
      setImportWarnings(res.warnings);
      if (res.addedCount > 0 || res.upgradedCount > 0) {
        setImportFeedback(
          `Imported ${res.addedCount} new receipt(s)` +
            (res.upgradedCount > 0 ? `, upgraded ${res.upgradedCount}` : '') +
            (res.skippedCount > 0 ? `, skipped ${res.skippedCount} duplicate(s)` : '') +
            '.',
        );
        setImportText('');
      } else if (res.skippedCount > 0) {
        setImportFeedback(`All ${res.skippedCount} receipt(s) were already stored (0 duplicates added).`);
      } else if (res.warnings.length === 0) {
        setImportFeedback('No receipts found in the pasted input.');
      }
    } finally {
      importInFlightRef.current = false;
    }
  };

  const handleFileUpload = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    setImportText(text);
  };

  const handleQuickLogSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (manualInFlightRef.current) return;
    const trimmed = manualName.trim();
    if (!trimmed) return;
    manualInFlightRef.current = true;
    try {
      await onManualQuickLog(trimmed, Number(manualQty) || 1, Number(manualPrice) || 0);
      setManualFeedback(`Logged "${trimmed}" and updated pantry forecast.`);
      setManualName('');
    } finally {
      manualInFlightRef.current = false;
    }
  };

  return (
    <div className="card-stack" data-testid="sync-view">
      {/* Section 1: GCP Cloud Function Live Sync */}
      <section className="card card-stack">
        <div className="row-between">
          <h2 className="section-title">Lidl RO Cloud Proxy Sync</h2>
          <span className={`pill pill-${statusBadge.tone}`} data-testid="sync-status-badge">
            {statusBadge.label}
          </span>
        </div>

        <p className="muted-text">
          Connects through your stateless GCP Cloud Function (<code>gcp-function/</code>) to bypass
          browser CORS. For Romania (<code>RO</code>), <strong>Lidl Plus Mobile Token</strong>{' '}
          returns full itemized <code>itemsLine</code>; Lidl RO web (<code>lidl.ro/mre</code>)
          returns <code>NATIVE</code> summary-only receipts.
        </p>

        <div className="field-group">
          <label className="field-label" htmlFor="proxy-url-input">
            GCP Cloud Function URL
          </label>
          <input
            id="proxy-url-input"
            type="url"
            placeholder="https://europe-west1-project.cloudfunctions.net/lidlReceiptProxy"
            value={proxyUrl}
            onChange={(e) => onProxyUrlChange(e.target.value)}
            data-testid="proxy-url-input"
          />
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="proxy-access-key-input">
            Proxy Access Key {hasBundledAccessKey ? '(pre-configured — override optional)' : '(optional)'}
          </label>
          <input
            id="proxy-access-key-input"
            type="password"
            autoComplete="off"
            placeholder={
              hasBundledAccessKey
                ? 'Using built-in obfuscated key (enter to override)'
                : 'Enter household proxy key if enabled on GCP'
            }
            value={proxyAccessKey}
            onChange={(e) => onProxyAccessKeyChange(e.target.value)}
            data-testid="proxy-access-key-input"
          />
        </div>

        <div className="two-col-grid">
          <div className="field-group">
            <label className="field-label" htmlFor="sync-mode-select">
              API Mode
            </label>
            <select
              id="sync-mode-select"
              value={syncMode}
              onChange={(e) => onSyncModeChange(e.target.value as LidlSyncMode)}
              data-testid="sync-mode-select"
            >
              <option value="lidl_plus">Lidl Plus Token (Itemized RO)</option>
              <option value="mla_cookie">Lidl RO MLA Web Cookie</option>
            </select>
          </div>
          <div className="field-group">
            <label className="field-label" htmlFor="country-select">
              Country
            </label>
            <select
              id="country-select"
              value={country}
              onChange={(e) => onCountryChange(e.target.value)}
              data-testid="country-select"
            >
              <option value="RO">Romania (RO)</option>
              <option value="DE">Germany (DE)</option>
              <option value="GB">UK (GB)</option>
              <option value="PL">Poland (PL)</option>
              <option value="NL">Netherlands (NL)</option>
            </select>
          </div>
        </div>

        {syncMode === 'lidl_plus' ? (
          <div className="card-stack">
            <div className="field-group">
              <label className="field-label" htmlFor="refresh-token-input">
                Lidl Plus Refresh Token (kept in memory only)
              </label>
              <input
                id="refresh-token-input"
                type="password"
                placeholder="Paste 30-day refresh_token or exchange via PKCE below"
                value={refreshToken}
                onChange={(e) => onRefreshTokenChange(e.target.value)}
                data-testid="refresh-token-input"
              />
            </div>

            <div className="banner banner-info">
              <strong>Need a Lidl Plus Refresh Token?</strong>
              <span>
                1) Generate an OAuth PKCE link → 2) Sign in on <code>accounts.lidl.com</code> → 3)
                Copy the <code>com.lidlplus.app://callback?code=...</code> URL from DevTools Network
                tab and exchange it here.
              </span>
              <div className="row-between">
                <button
                  type="button"
                  className="btn-subtle"
                  onClick={() => void handleStartPkce()}
                  data-testid="generate-pkce-btn"
                >
                  Generate Lidl Plus Login Link
                </button>
                {pkceAuthUrl && (
                  <a
                    href={pkceAuthUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="pill pill-info"
                    data-testid="pkce-auth-link"
                  >
                    Open accounts.lidl.com ↗
                  </a>
                )}
              </div>
              {pkceAuthUrl && (
                <div className="card-stack" style={{ marginTop: 8 }}>
                  <input
                    type="text"
                    placeholder="Paste com.lidlplus.app://callback?code=..."
                    value={callbackInput}
                    onChange={(e) => setCallbackInput(e.target.value)}
                    data-testid="pkce-callback-input"
                  />
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={exchangingPkce || !callbackInput.trim()}
                    onClick={() => void handleExchangePkce()}
                    data-testid="exchange-pkce-btn"
                  >
                    {exchangingPkce ? 'Exchanging…' : 'Exchange Code for Refresh Token'}
                  </button>
                </div>
              )}
              {pkceFeedback && (
                <span data-testid="pkce-feedback">{pkceFeedback}</span>
              )}
            </div>
          </div>
        ) : (
          <div className="field-group">
            <label className="field-label" htmlFor="mla-cookie-input">
              www.lidl.ro Session Cookie Header (kept in memory only)
            </label>
            <textarea
              id="mla-cookie-input"
              rows={3}
              placeholder="Paste Cookie header from lidl.ro/mla/ (authToken=...; ldi-user-context=...)"
              value={mlaCookie}
              onChange={(e) => onMlaCookieChange(e.target.value)}
              data-testid="mla-cookie-input"
            />
          </div>
        )}

        <div className="row-between">
          <button
            type="button"
            className="btn-primary"
            disabled={isSyncBusy}
            onClick={onTriggerSync}
            data-testid="sync-now-btn"
          >
            {isSyncBusy ? 'Syncing…' : 'Sync Receipts'}
          </button>
          {isSyncBusy && (
            <button
              type="button"
              className="btn-subtle"
              onClick={onCancelSync}
              data-testid="cancel-sync-btn"
            >
              Cancel
            </button>
          )}
        </div>

        {(syncErrorMessage || syncCheckpoint.lastError) && (
          <div className="banner banner-danger" data-testid="sync-error-banner">
            <strong>Sync interrupted</strong>
            <span>{syncErrorMessage ?? syncCheckpoint.lastError}</span>
          </div>
        )}

        {syncDiagnostics.length > 0 && (
          <div className="banner banner-warning" data-testid="sync-diagnostics-banner">
            <strong>Lidl Romania API Notice</strong>
            {syncDiagnostics.map((msg, i) => (
              <span key={i}>{msg}</span>
            ))}
          </div>
        )}

        {syncCheckpoint.lastSyncedAt && !syncErrorMessage && (
          <div className="banner banner-success" data-testid="sync-success-banner">
            <span>
              Last sync imported {syncCheckpoint.lastImportedCount} new receipt(s) at{' '}
              {new Date(syncCheckpoint.lastSyncedAt).toLocaleTimeString()}.
            </span>
          </div>
        )}
      </section>

      {/* Section 2: Offline JSON / HTML Import */}
      <section className="card card-stack">
        <h2 className="section-title">Offline JSON / HTML Receipt Import</h2>
        <p className="muted-text">
          Paste Lidl Plus JSON receipts (<code>itemsLine</code>), Lidl RO MLA exports, HTML
          receipts, or a Receipt Monitor backup file.
        </p>
        <input
          type="file"
          accept=".json,.html,.txt"
          aria-label="Upload receipt JSON or HTML file"
          onChange={(e) => void handleFileUpload(e.target.files?.[0])}
          data-testid="import-file-input"
        />
        <textarea
          rows={4}
          aria-label="Paste receipt JSON or HTML"
          placeholder='[{"id":"...","date":"2026-12-07T10:00:00Z","itemsLine":[{"name":"PILOS LAPTE 3.5% 1L","quantity":2,"currentUnitPrice":6.69}]}]'
          value={importText}
          onChange={(e) => setImportText(e.target.value)}
          data-testid="import-json-textarea"
        />
        <button
          type="button"
          className="btn-primary"
          disabled={!importText.trim()}
          onClick={() => void handleImportSubmit()}
          data-testid="import-json-btn"
        >
          Import Pasted Receipts
        </button>
        {importFeedback && (
          <div className="banner banner-success" data-testid="import-feedback">
            {importFeedback}
          </div>
        )}
        {importWarnings.length > 0 && (
          <div className="banner banner-warning" data-testid="import-warnings">
            {importWarnings.map((w, i) => (
              <span key={i}>{w}</span>
            ))}
          </div>
        )}
      </section>

      {/* Section 3: Manual Quick-Log Purchase */}
      <section className="card card-stack">
        <h2 className="section-title">Quick-Log Purchase</h2>
        <p className="muted-text">
          Bought milk or bread at a corner store? Log it in 2 seconds so your forecast stays accurate.
        </p>
        <form className="card-stack" onSubmit={(e) => void handleQuickLogSubmit(e)}>
          <div className="field-group">
            <label className="field-label" htmlFor="manual-name-input">
              Product Name (include pack size like 1L or 500g)
            </label>
            <input
              id="manual-name-input"
              type="text"
              placeholder="e.g. Pilos Lapte 3.5% 1L"
              value={manualName}
              onChange={(e) => setManualName(e.target.value)}
              data-testid="manual-name-input"
            />
          </div>
          <div className="two-col-grid">
            <div className="field-group">
              <label className="field-label" htmlFor="manual-qty-input">
                Quantity
              </label>
              <input
                id="manual-qty-input"
                type="number"
                step="0.1"
                min="0.1"
                value={manualQty}
                onChange={(e) => setManualQty(e.target.value)}
                data-testid="manual-qty-input"
              />
            </div>
            <div className="field-group">
              <label className="field-label" htmlFor="manual-price-input">
                Unit Price (RON)
              </label>
              <input
                id="manual-price-input"
                type="number"
                step="0.01"
                min="0"
                value={manualPrice}
                onChange={(e) => setManualPrice(e.target.value)}
                data-testid="manual-price-input"
              />
            </div>
          </div>
          <button
            type="submit"
            className="btn-primary"
            disabled={!manualName.trim()}
            data-testid="manual-submit-btn"
          >
            Log Purchase
          </button>
          {manualFeedback && (
            <div className="banner banner-success" data-testid="manual-feedback">
              {manualFeedback}
            </div>
          )}
        </form>
      </section>

      {/* Section 4: Demo & Data Maintenance */}
      <section className="card card-stack">
        <h2 className="section-title">Demo &amp; Local Storage</h2>
        <div className="two-col-grid">
          <button
            type="button"
            className="btn-subtle"
            onClick={() => void onLoadSampleData()}
            data-testid="sync-load-sample-btn"
          >
            Load Sample Pantry
          </button>
          <button
            type="button"
            className="btn-danger"
            onClick={() => void onClearAllData()}
            data-testid="clear-all-data-btn"
          >
            Clear All Local Data
          </button>
        </div>
      </section>
    </div>
  );
}
