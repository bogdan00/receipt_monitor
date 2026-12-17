import { useRef, useState } from 'react';
import type { AppThemeId, LidlSyncMode, SyncCheckpoint } from '../types/models';
import {
  exchangePkceCodeWithProxy,
  generateLidlPlusPkceSession,
  loginLidlWithProxy,
  submitLidlMfaWithProxy,
  type ClassifyCatalogProgress,
} from '../api/lidlProxyClient';
import { classifySyncStatus } from '../utils/statusClassifier';
import { buildPairingUrl } from '../utils/pairingLink';
import {
  armPwaInstallWithSession,
  detectInstallPlatform,
  disarmPwaInstallSession,
  type PwaInstallPlatform,
} from '../utils/pwaInstall';
import {
  checkAndApplyAppUpdate,
  getCurrentAppVersion,
  type AppUpdateResult,
  type AppUpdateStatus,
} from '../utils/appUpdate';
import { CHANGELOG_ENTRIES } from '../utils/changelog';
import {
  createInitialSyncProgress,
  formatSyncProgressSummary,
  type SyncProgressState,
} from '../sync/syncProgress';

const SETTINGS_OVERDUE_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 30, label: 'Max 30 days overdue' },
  { value: 60, label: 'Max 60 days overdue' },
  { value: 90, label: 'Max 90 days overdue (Default)' },
  { value: 180, label: 'Max 180 days overdue' },
  { value: 365, label: 'Max 365 days overdue' },
  { value: 0, label: 'No limit (show all overdue)' },
];

const SETTINGS_CADENCE_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 14, label: 'Every 14 days or less (Weekly)' },
  { value: 30, label: 'Every 30 days or less (Monthly)' },
  { value: 45, label: 'Every 45 days or less' },
  { value: 60, label: 'Every 60 days or less (Default)' },
  { value: 90, label: 'Every 90 days or less (Quarterly)' },
  { value: 180, label: 'Every 180 days or less' },
  { value: 0, label: 'All frequencies (No limit)' },
];

function getUpdateBannerClass(status: AppUpdateStatus): string {
  if (status === 'updating') return 'banner banner-info';
  if (status === 'up_to_date') return 'banner banner-success';
  if (status === 'offline') return 'banner banner-warning';
  return 'banner banner-danger';
}

function getAiBannerClass(tone: 'success' | 'danger' | 'info'): string {
  if (tone === 'success') return 'banner banner-success';
  if (tone === 'danger') return 'banner banner-danger';
  return 'banner banner-info';
}

function getInstallPlatformInstructions(platform: PwaInstallPlatform, hasToken: boolean): string {
  const carryNote = hasToken
    ? ' Your Lidl Plus login is attached and will auto-sync on first launch.'
    : '';
  if (platform === 'ios_safari') {
    return `1. Tap Safari's Share button (⎋) below → 2. Tap "Add to Home Screen" (leave "Open as Web App" on).${carryNote}`;
  }
  if (platform === 'macos_safari') {
    return `1. Click File → "Add to Dock" (or Share ⎋ → "Add to Dock").${carryNote}`;
  }
  return `Open your browser menu and choose "Install App" or "Add to Home Screen".${carryNote}`;
}

export interface SyncViewProps {
  syncCheckpoint: SyncCheckpoint;
  isSyncBusy: boolean;
  syncProgress: SyncProgressState | null;
  syncErrorMessage: string | null;
  syncDiagnostics: string[];
  pairingNotice: string | null;
  theme: AppThemeId;
  horizonDays: number;
  inactiveCutoffDays: number;
  maxCadenceDays: number;
  smartClusteringEnabled: boolean;
  aiCategorizationEnabled: boolean;
  aiCatalogStats: { totalUnique: number; classifiedCount: number; pendingCount: number };
  aiClassifyBusy: boolean;
  aiClassifyProgress: ClassifyCatalogProgress | null;
  aiClassifyFeedback: { tone: 'success' | 'danger' | 'info'; text: string } | null;
  proxyUrl: string;
  proxyAccessKey: string;
  hasBundledAccessKey: boolean;
  syncMode: LidlSyncMode;
  country: string;
  refreshToken: string;
  rememberSession: boolean;
  mlaCookie: string;
  onToggleTheme: () => void;
  onHorizonChange: (days: number) => void;
  onInactiveCutoffChange: (days: number) => void;
  onMaxCadenceChange: (days: number) => void;
  onSmartClusteringChange: (enabled: boolean) => void;
  onAiCategorizationChange: (enabled: boolean) => void;
  onRunAiCategorization: (forceAll: boolean) => void;
  onExportBackup: () => Promise<string>;
  onExportDebugReport: () => Promise<string>;
  onProxyUrlChange: (url: string) => void;
  onProxyAccessKeyChange: (key: string) => void;
  onSyncModeChange: (mode: LidlSyncMode) => void;
  onCountryChange: (country: string) => void;
  onRefreshTokenChange: (token: string) => void;
  onRememberSessionChange: (remember: boolean) => void;
  onAuthenticatedAndSync: (refreshToken: string, remember: boolean) => void;
  onDisconnectLidl: () => void;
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
  isInstalledPwa: boolean;
  canNativeInstall: boolean;
  onTriggerNativeInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
}

interface ActiveMfaPrompt {
  mfaSession: string;
  message: string;
  obfuscatedTarget?: string;
}

export function SyncView({
  syncCheckpoint,
  isSyncBusy,
  syncProgress,
  syncErrorMessage,
  syncDiagnostics,
  pairingNotice,
  theme,
  horizonDays,
  inactiveCutoffDays,
  maxCadenceDays,
  smartClusteringEnabled,
  aiCategorizationEnabled,
  aiCatalogStats,
  aiClassifyBusy,
  aiClassifyProgress,
  aiClassifyFeedback,
  proxyUrl,
  proxyAccessKey,
  hasBundledAccessKey,
  syncMode,
  country,
  refreshToken,
  rememberSession,
  mlaCookie,
  onToggleTheme,
  onHorizonChange,
  onInactiveCutoffChange,
  onMaxCadenceChange,
  onSmartClusteringChange,
  onAiCategorizationChange,
  onRunAiCategorization,
  onExportBackup,
  onExportDebugReport,
  onProxyUrlChange,
  onProxyAccessKeyChange,
  onSyncModeChange,
  onCountryChange,
  onRefreshTokenChange,
  onRememberSessionChange,
  onAuthenticatedAndSync,
  onDisconnectLidl,
  onMlaCookieChange,
  onTriggerSync,
  onCancelSync,
  onImportRawText,
  onManualQuickLog,
  onLoadSampleData,
  onClearAllData,
  isInstalledPwa,
  canNativeInstall,
  onTriggerNativeInstall,
}: SyncViewProps) {
  // Mobile-first non-technical Lidl Plus sign-in state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [captchaBlockedMsg, setCaptchaBlockedMsg] = useState<string | null>(null);
  const [mfaPrompt, setMfaPrompt] = useState<ActiveMfaPrompt | null>(null);
  const [mfaCode, setMfaCode] = useState('');

  // Household device pairing feedback
  const [pairFeedback, setPairFeedback] = useState<string | null>(null);

  // Collapsed Advanced / Developer and Quick-Log drawers
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [quickLogOpen, setQuickLogOpen] = useState(false);

  // App Updates, Changelog & PWA Install state
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<AppUpdateResult | null>(null);
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [backupFeedback, setBackupFeedback] = useState<string | null>(null);
  const [installGuide, setInstallGuide] = useState<{
    armedUrl: string;
    hasToken: boolean;
    copied: boolean;
  } | null>(null);
  const [installNotice, setInstallNotice] = useState<string | null>(null);

  // Advanced manual PKCE state
  const [pkceAuthUrl, setPkceAuthUrl] = useState<string | null>(null);
  const [pkceVerifier, setPkceVerifier] = useState<string>('');
  const [callbackInput, setCallbackInput] = useState('');
  const [pkceFeedback, setPkceFeedback] = useState<string | null>(null);
  const [exchangingPkce, setExchangingPkce] = useState(false);

  // Offline JSON / HTML import state
  const [importText, setImportText] = useState('');
  const [importFeedback, setImportFeedback] = useState<string | null>(null);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);

  // Quick-Log state
  const [manualName, setManualName] = useState('');
  const [manualQty, setManualQty] = useState('1');
  const [manualPrice, setManualPrice] = useState('6.99');
  const [manualFeedback, setManualFeedback] = useState<string | null>(null);

  // Synchronous double-tap guards
  const appVersionInfo = getCurrentAppVersion();
  const authInFlightRef = useRef(false);
  const importInFlightRef = useRef(false);
  const manualInFlightRef = useRef(false);
  const advancedSectionRef = useRef<HTMLElement | null>(null);
  const manualFallbackRef = useRef<HTMLDivElement | null>(null);

  const handleOpenManualFallback = () => {
    setAdvancedOpen(true);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const target = manualFallbackRef.current ?? advancedSectionRef.current;
        target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  };

  const statusBadge = classifySyncStatus(syncCheckpoint.status, isSyncBusy);
  const isConnectedLidlPlus = syncMode === 'lidl_plus' && refreshToken.trim().length > 0;
  const canTriggerSync =
    (syncMode === 'lidl_plus' && refreshToken.trim().length > 0) ||
    (syncMode === 'mla_cookie' && mlaCookie.trim().length > 0);

  const handleMobileLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (authInFlightRef.current) return;
    if (!email.trim() || !password) return;

    authInFlightRef.current = true;
    setSigningIn(true);
    setAuthError(null);
    setCaptchaBlockedMsg(null);

    try {
      const result = await loginLidlWithProxy({
        proxyUrl,
        proxyAccessKey,
        email: email.trim(),
        password,
        country,
      });

      // Clear password from memory immediately after submitting
      setPassword('');

      if (result.status === 'authenticated') {
        setMfaPrompt(null);
        setMfaCode('');
        onAuthenticatedAndSync(result.refreshToken, rememberSession);
      } else if (result.status === 'mfa_required') {
        setMfaPrompt({
          mfaSession: result.mfaSession,
          message: result.message,
          obfuscatedTarget: result.obfuscatedTarget,
        });
        setMfaCode('');
      } else if (result.status === 'captcha_blocked') {
        setCaptchaBlockedMsg(result.error);
      } else {
        setAuthError(result.error);
      }
    } catch (err) {
      setPassword('');
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      authInFlightRef.current = false;
      setSigningIn(false);
    }
  };

  const handleMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (authInFlightRef.current || !mfaPrompt || !mfaCode.trim()) return;

    authInFlightRef.current = true;
    setSigningIn(true);
    setAuthError(null);
    setCaptchaBlockedMsg(null);

    try {
      const result = await submitLidlMfaWithProxy({
        proxyUrl,
        proxyAccessKey,
        mfaSession: mfaPrompt.mfaSession,
        verificationCode: mfaCode.trim(),
      });

      if (result.status === 'authenticated') {
        setMfaPrompt(null);
        setMfaCode('');
        onAuthenticatedAndSync(result.refreshToken, rememberSession);
      } else if (result.status === 'mfa_required') {
        setMfaPrompt({
          mfaSession: result.mfaSession,
          message: result.message,
          obfuscatedTarget: result.obfuscatedTarget,
        });
        setMfaCode('');
      } else if (result.status === 'captcha_blocked') {
        setMfaPrompt(null);
        setMfaCode('');
        setCaptchaBlockedMsg(result.error);
      } else {
        setAuthError(result.error);
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      authInFlightRef.current = false;
      setSigningIn(false);
    }
  };

  const handlePairAnotherPhone = async () => {
    const baseUrl = `${window.location.origin}${window.location.pathname}`;
    const url = buildPairingUrl(baseUrl, refreshToken, country);
    if (!url) return;

    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share({
          title: 'Pair Receipt Monitor with Lidl Plus',
          text: 'Open this private household link on your phone to connect Receipt Monitor.',
          url,
        });
        setPairFeedback('Pairing link shared! Only share this with your own household devices.');
        return;
      }
    } catch {
      // Fall through to clipboard copy if user dismissed native share sheet
    }

    try {
      await navigator.clipboard.writeText(url);
      setPairFeedback(
        'Private pairing link copied! Send it to your phone (never share outside your household).',
      );
    } catch {
      setPairFeedback(url);
    }
  };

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
      onAuthenticatedAndSync(result.refreshToken, rememberSession);
      setCallbackInput('');
      setPkceFeedback('Connected to Lidl Plus! Syncing your receipts now.');
      setAdvancedOpen(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setPkceFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setExchangingPkce(false);
    }
  };

  const runImportText = async (raw: string) => {
    if (importInFlightRef.current || !raw.trim()) return;
    importInFlightRef.current = true;
    setImportFeedback(null);
    setImportWarnings([]);
    try {
      const res = await onImportRawText(raw);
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
        setImportFeedback('No receipts found in the selected input.');
      }
    } finally {
      importInFlightRef.current = false;
    }
  };

  const handleImportSubmit = async () => {
    await runImportText(importText);
  };

  const handleFileUpload = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    await runImportText(text);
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

  const handleUpdateNow = async (forceReload = false) => {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    setUpdateResult(null);
    try {
      const res = await checkAndApplyAppUpdate({ forceReload });
      setUpdateResult(res);
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleSaveBackup = async () => {
    const json = await onExportBackup();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `receipt-monitor-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setBackupFeedback(`Backup saved (${Math.round(json.length / 1024)} KB).`);
  };

  const handleExportDebug = async () => {
    const json = await onExportDebugReport();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `receipt-monitor-debug-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setBackupFeedback(`Debug report exported (${Math.max(1, Math.round(json.length / 1024))} KB, secrets excluded).`);
  };

  const handleInstallPwa = async () => {
    setInstallNotice(null);
    const activeToken = isConnectedLidlPlus ? refreshToken.trim() : '';
    const armed = armPwaInstallWithSession({
      refreshToken: activeToken,
      country,
      themeColor: theme === 'pitch-oled' ? '#000000' : '#0050aa',
    });

    if (canNativeInstall) {
      const outcome = await onTriggerNativeInstall();
      if (outcome === 'accepted') {
        setInstallGuide(null);
        setInstallNotice(
          armed.hasToken
            ? 'Installing Receipt Monitor with your Lidl Plus session attached.'
            : 'Installing Receipt Monitor as an app.',
        );
        return;
      }
      if (outcome === 'dismissed') {
        disarmPwaInstallSession();
        setInstallGuide(null);
        return;
      }
    }

    setInstallGuide({
      armedUrl: armed.armedUrl,
      hasToken: armed.hasToken,
      copied: false,
    });
  };

  const handleCopyInstallLink = async () => {
    if (!installGuide?.armedUrl) return;
    try {
      await navigator.clipboard.writeText(installGuide.armedUrl);
      setInstallGuide((prev) => (prev ? { ...prev, copied: true } : prev));
    } catch {
      setInstallNotice('Unable to access clipboard — you can still use Share → Add to Home Screen directly.');
    }
  };

  const handleDisarmInstall = () => {
    disarmPwaInstallSession();
    setInstallGuide(null);
    setInstallNotice(null);
  };

  const renderConnectionBody = () => {
    if (isConnectedLidlPlus) {
      return (
        <div className="card-stack">
          <div className="banner banner-success" data-testid="lidl-connected-banner">
            <strong>Connected to Lidl Plus ({country})</strong>
            <span>
              {rememberSession
                ? 'Your session is saved privately on this device and renews automatically when you sync.'
                : 'Connected for this session only.'}
            </span>
          </div>

          <div className="row-between">
            <button
              type="button"
              className="btn-primary"
              style={{ flex: 1 }}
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

          <div className="two-col-grid">
            <button
              type="button"
              className="btn-subtle"
              onClick={() => void handlePairAnotherPhone()}
              data-testid="pair-device-btn"
            >
              Pair Another Phone
            </button>
            <button
              type="button"
              className="btn-subtle"
              onClick={() => {
                setPairFeedback(null);
                setInstallGuide(null);
                setInstallNotice(null);
                onDisconnectLidl();
              }}
              data-testid="disconnect-lidl-btn"
            >
              Disconnect
            </button>
          </div>

          {pairFeedback && (
            <div className="banner banner-info" data-testid="pair-feedback">
              <span>{pairFeedback}</span>
            </div>
          )}
        </div>
      );
    }

    if (mfaPrompt) {
      return (
        <form
          className="card-stack"
          onSubmit={(e) => void handleMfaSubmit(e)}
          data-testid="lidl-mfa-step"
        >
          <div className="banner banner-info">
            <strong>2-Step Verification</strong>
            <span>{mfaPrompt.message}</span>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="lidl-mfa-input">
              Verification Code
            </label>
            <input
              id="lidl-mfa-input"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="6-digit code"
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value)}
              data-testid="lidl-mfa-input"
            />
          </div>

          <div className="two-col-grid">
            <button
              type="submit"
              className="btn-primary"
              disabled={signingIn || !mfaCode.trim()}
              data-testid="lidl-mfa-submit-btn"
            >
              {signingIn ? 'Verifying…' : 'Verify & Sync'}
            </button>
            <button
              type="button"
              className="btn-subtle"
              disabled={signingIn}
              onClick={() => {
                setMfaPrompt(null);
                setMfaCode('');
                setAuthError(null);
              }}
              data-testid="lidl-mfa-cancel-btn"
            >
              Start Over
            </button>
          </div>
        </form>
      );
    }

    if (syncMode === 'mla_cookie') {
      return (
        <div className="card-stack">
          <p className="muted-text">
            Using Lidl RO Web Cookie mode (configured in Advanced Settings below).
          </p>
          <div className="row-between">
            <button
              type="button"
              className="btn-primary"
              disabled={isSyncBusy || !canTriggerSync}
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
        </div>
      );
    }

    return (
      <form className="card-stack" onSubmit={(e) => void handleMobileLoginSubmit(e)}>
        <p className="muted-text">
          Sign in with your Lidl Plus account to pull your digital receipts automatically. Your
          password is sent directly to Lidl once and is never saved.
        </p>

        <div className="field-group">
          <label className="field-label" htmlFor="lidl-email-input">
            Lidl Plus Email or Phone
          </label>
          <input
            id="lidl-email-input"
            type="text"
            autoComplete="username"
            placeholder="name@example.com or 07xx..."
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            data-testid="lidl-email-input"
          />
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="lidl-password-input">
            Password
          </label>
          <input
            id="lidl-password-input"
            type="password"
            autoComplete="current-password"
            placeholder="Your Lidl Plus password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            data-testid="lidl-password-input"
          />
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

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={rememberSession}
            onChange={(e) => onRememberSessionChange(e.target.checked)}
            data-testid="remember-session-checkbox"
          />
          <span>Keep me signed in on this phone</span>
        </label>

        <button
          type="submit"
          className="btn-primary"
          disabled={signingIn || !email.trim() || !password}
          data-testid="lidl-login-btn"
        >
          {signingIn ? 'Signing in…' : 'Sign In & Sync'}
        </button>
      </form>
    );
  };

  return (
    <div className="card-stack" data-testid="sync-view">
      {/* Group 1: Account & Lidl Plus Sync */}
      <div className="settings-group-label">Account &amp; Sync</div>
      <section className="card card-stack">
        <div className="row-between">
          <h2 className="section-title">Lidl Plus Sync</h2>
          <span className={`pill pill-${statusBadge.tone}`} data-testid="sync-status-badge">
            {statusBadge.label}
          </span>
        </div>

        {pairingNotice && (
          <div className="banner banner-success" data-testid="pairing-notice-banner">
            <strong>Device paired</strong>
            <span>{pairingNotice}</span>
          </div>
        )}

        {renderConnectionBody()}

        {isSyncBusy && (() => {
          const activeProgress = syncProgress ?? createInitialSyncProgress();
          const hasDeterminatePct = activeProgress.percent !== null;
          return (
            <div className="sync-progress-panel" data-testid="sync-progress-panel">
              <div className="sync-progress-header">
                <span data-testid="sync-progress-label">
                  {formatSyncProgressSummary(activeProgress)}
                </span>
                <span data-testid="sync-progress-percent">
                  {hasDeterminatePct ? `${activeProgress.percent}%` : '…'}
                </span>
              </div>
              <div
                className="sync-progress-track"
                role="progressbar"
                aria-label="Receipt sync progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={activeProgress.percent ?? undefined}
                data-testid="sync-progress-bar"
              >
                <div
                  className={
                    hasDeterminatePct
                      ? 'sync-progress-fill'
                      : 'sync-progress-fill indeterminate'
                  }
                  style={hasDeterminatePct ? { width: `${activeProgress.percent}%` } : undefined}
                />
              </div>
            </div>
          );
        })()}

        {authError && (
          <div className="banner banner-danger" data-testid="lidl-auth-error">
            <strong>Could not sign in</strong>
            <span>{authError}</span>
          </div>
        )}

        {captchaBlockedMsg && (
          <div className="banner banner-warning" data-testid="captcha-fallback-banner">
            <strong>Lidl asked for a browser security check</strong>
            <span>{captchaBlockedMsg}</span>
            <span>
              Use Quick-Log below, import a receipt file, or sign in once from a desktop and pair
              this phone.
            </span>
            <button
              type="button"
              className="btn-subtle"
              onClick={handleOpenManualFallback}
              data-testid="open-manual-fallback-btn"
            >
              Open Manual / Desktop Sign-In
            </button>
          </div>
        )}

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

      {/* Group 2: Forecast & Appearance Preferences */}
      <div className="settings-group-label">Preferences</div>
      <section className="card card-stack" data-testid="settings-preferences-card">
        <h2 className="section-title">Forecast &amp; Appearance</h2>

        <div className="field-group">
          <span className="field-label">Theme</span>
          <div className="two-col-grid">
            <button
              type="button"
              className={theme === 'light' ? 'btn-primary' : 'btn-subtle'}
              aria-pressed={theme === 'light'}
              onClick={() => {
                if (theme !== 'light') onToggleTheme();
              }}
              data-testid="settings-theme-light-btn"
            >
              Light
            </button>
            <button
              type="button"
              className={theme === 'pitch-oled' ? 'btn-primary' : 'btn-subtle'}
              aria-pressed={theme === 'pitch-oled'}
              onClick={() => {
                if (theme !== 'pitch-oled') onToggleTheme();
              }}
              data-testid="settings-theme-oled-btn"
            >
              Pitch OLED
            </button>
          </div>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="settings-horizon-select">
            Shopping Horizon
          </label>
          <select
            id="settings-horizon-select"
            value={horizonDays}
            onChange={(e) => onHorizonChange(Number(e.target.value))}
            data-testid="settings-horizon-select"
          >
            {[1, 2, 3, 5, 7, 10, 14].map((d) => (
              <option key={d} value={d}>
                Next {d} {d === 1 ? 'day' : 'days'}
              </option>
            ))}
          </select>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="settings-cadence-select">
            Regular Staples (Max Days Between Buys)
          </label>
          <select
            id="settings-cadence-select"
            value={maxCadenceDays}
            onChange={(e) => onMaxCadenceChange(Number(e.target.value))}
            data-testid="settings-cadence-select"
          >
            {SETTINGS_CADENCE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="settings-cutoff-select">
            Max Overdue Limit
          </label>
          <select
            id="settings-cutoff-select"
            value={inactiveCutoffDays}
            onChange={(e) => onInactiveCutoffChange(Number(e.target.value))}
            data-testid="settings-cutoff-select"
          >
            {SETTINGS_OVERDUE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="settings-clustering-select">
            Similar-Item Grouping
          </label>
          <select
            id="settings-clustering-select"
            value={smartClusteringEnabled ? 'on' : 'off'}
            onChange={(e) => onSmartClusteringChange(e.target.value === 'on')}
            data-testid="settings-clustering-select"
          >
            <option value="on">On — Auto-group similar varieties (Default)</option>
            <option value="off">Off — Keep every Lidl barcode separate</option>
          </select>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="settings-ai-categorization-select">
            AI Categorization (Gemini)
          </label>
          <select
            id="settings-ai-categorization-select"
            value={aiCategorizationEnabled ? 'on' : 'off'}
            onChange={(e) => onAiCategorizationChange(e.target.value === 'on')}
            data-testid="settings-ai-categorization-select"
          >
            <option value="on">On — Classify unseen items &amp; cache locally</option>
            <option value="off">Off — Local offline rules only</option>
          </select>
          <p className="muted-text" data-testid="ai-catalog-status">
            {aiCatalogStats.totalUnique === 0
              ? 'Only anonymized product names are sent and cached locally.'
              : `AI cache: ${aiCatalogStats.classifiedCount} / ${aiCatalogStats.totalUnique} unique items classified.`}
          </p>
          {aiCategorizationEnabled && aiCatalogStats.totalUnique > 0 && (
            <div className="card-stack">
              {aiClassifyBusy && aiClassifyProgress && (
                <div className="sync-progress-box" data-testid="ai-classify-progress">
                  <div className="row-between">
                    <span className="sync-progress-label">
                      Classifying {aiClassifyProgress.completed} / {aiClassifyProgress.total}…
                    </span>
                    <span className="sync-progress-pct">
                      {aiClassifyProgress.total > 0
                        ? Math.round((aiClassifyProgress.completed / aiClassifyProgress.total) * 100)
                        : 0}
                      %
                    </span>
                  </div>
                  <div className="sync-progress-track">
                    <div
                      className="sync-progress-fill"
                      style={{
                        width: `${
                          aiClassifyProgress.total > 0
                            ? Math.round(
                                (aiClassifyProgress.completed / aiClassifyProgress.total) * 100,
                              )
                            : 0
                        }%`,
                      }}
                    />
                  </div>
                </div>
              )}
              <div className="two-col-grid">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={aiClassifyBusy || aiCatalogStats.pendingCount === 0}
                  onClick={() => onRunAiCategorization(false)}
                  data-testid="run-ai-categorize-btn"
                >
                  {aiCatalogStats.pendingCount > 0
                    ? `Categorize (${aiCatalogStats.pendingCount} new)`
                    : 'All Classified ✓'}
                </button>
                <button
                  type="button"
                  className="btn-subtle"
                  disabled={aiClassifyBusy}
                  onClick={() => onRunAiCategorization(true)}
                  data-testid="reclassify-all-ai-btn"
                >
                  Re-classify All
                </button>
              </div>
            </div>
          )}
          {aiClassifyFeedback && (
            <div
              className={getAiBannerClass(aiClassifyFeedback.tone)}
              data-testid="ai-classify-feedback"
            >
              {aiClassifyFeedback.text}
            </div>
          )}
        </div>

        {(isConnectedLidlPlus || syncMode === 'mla_cookie') && (
          <div className="field-group">
            <label className="field-label" htmlFor="settings-country-select">
              Lidl Store Country
            </label>
            <select
              id="settings-country-select"
              value={country}
              onChange={(e) => onCountryChange(e.target.value)}
              data-testid="settings-country-select"
            >
              <option value="RO">Romania (RO)</option>
              <option value="DE">Germany (DE)</option>
              <option value="GB">UK (GB)</option>
              <option value="PL">Poland (PL)</option>
              <option value="NL">Netherlands (NL)</option>
            </select>
          </div>
        )}
      </section>

      {/* Group 3: Data & Manual Entry */}
      <div className="settings-group-label">Data</div>
      <section className="card">
        <button
          type="button"
          className="row-between disclosure-toggle"
          aria-expanded={quickLogOpen}
          onClick={() => setQuickLogOpen((prev) => !prev)}
          data-testid="quick-log-toggle"
        >
          <span className="section-title">Quick-Log Purchase</span>
          <span className="muted-text" aria-hidden="true">
            {quickLogOpen ? 'Hide ▲' : '+ Log ▼'}
          </span>
        </button>

        {quickLogOpen && (
          <form
            className="card-stack disclosure-body"
            style={{ marginTop: 10 }}
            onSubmit={(e) => void handleQuickLogSubmit(e)}
          >
            <div className="field-group">
              <label className="field-label" htmlFor="manual-name-input">
                Product Name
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
        )}
      </section>

      <section className="card card-stack">
        <h2 className="section-title">Backup &amp; Reset</h2>
        <div className="two-col-grid">
          <button
            type="button"
            className="btn-subtle"
            onClick={() => void handleSaveBackup()}
            data-testid="settings-export-backup-btn"
          >
            Save Backup
          </button>
          <label
            className="btn-subtle"
            style={{
              textAlign: 'center',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              minHeight: 44,
              padding: '8px 14px',
              borderRadius: 8,
              border: '1px solid var(--border-subtle)',
              fontWeight: 600,
              fontSize: 14,
            }}
          >
            <span>Restore Backup</span>
            <input
              type="file"
              accept=".json,.html,.txt"
              aria-label="Restore backup or receipt file"
              style={{ display: 'none' }}
              onChange={(e) => {
                void handleFileUpload(e.target.files?.[0]);
                e.target.value = '';
              }}
              data-testid="import-file-input"
            />
          </label>
        </div>
        {backupFeedback && (
          <div className="banner banner-success" data-testid="settings-backup-feedback">
            {backupFeedback}
          </div>
        )}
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
        <button
          type="button"
          className="btn-danger"
          onClick={() => void onClearAllData()}
          data-testid="clear-all-data-btn"
        >
          Clear All Local Data
        </button>
      </section>

      {/* Group 4: App Version, Install App, Update Now & Changelog */}
      <div className="settings-group-label">App &amp; Updates</div>
      <section className="card card-stack" data-testid="app-updates-card">
        <div className="version-row">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h2 className="section-title">Receipt Monitor</h2>
            {isInstalledPwa && (
              <span className="pill pill-success" data-testid="pwa-installed-badge">
                Installed App ✓
              </span>
            )}
          </div>
          <span className="version-badge" data-testid="app-version-string">
            {appVersionInfo.displayLabel}
          </span>
        </div>

        {!isInstalledPwa && (
          <button
            type="button"
            className="btn-primary"
            onClick={() => void handleInstallPwa()}
            data-testid="install-pwa-btn"
          >
            {isConnectedLidlPlus ? 'Install App (Keep Login)' : 'Install App'}
          </button>
        )}

        {installNotice && (
          <div className="banner banner-success" data-testid="pwa-install-notice">
            {installNotice}
          </div>
        )}

        {installGuide && (
          <div className="banner banner-info card-stack" data-testid="pwa-install-guide">
            <strong>
              {installGuide.hasToken
                ? 'Ready to Install (Login Attached ✓)'
                : 'Add to Home Screen / Dock'}
            </strong>
            <span>
              {getInstallPlatformInstructions(detectInstallPlatform(), installGuide.hasToken)}
            </span>
            <div className="two-col-grid">
              {installGuide.hasToken && (
                <button
                  type="button"
                  className="btn-subtle"
                  onClick={() => void handleCopyInstallLink()}
                  data-testid="pwa-install-copy-btn"
                >
                  {installGuide.copied ? 'Link Copied ✓' : 'Copy Transfer Link'}
                </button>
              )}
              <button
                type="button"
                className="btn-subtle"
                onClick={handleDisarmInstall}
                data-testid="pwa-install-disarm-btn"
              >
                Done / Clear URL
              </button>
            </div>
          </div>
        )}

        <div className="two-col-grid">
          <button
            type="button"
            className="btn-subtle"
            disabled={checkingUpdate}
            onClick={() => void handleUpdateNow(false)}
            data-testid="update-now-btn"
          >
            {checkingUpdate ? 'Checking…' : 'Update Now'}
          </button>
          <button
            type="button"
            className="btn-subtle"
            aria-expanded={changelogOpen}
            onClick={() => setChangelogOpen((prev) => !prev)}
            data-testid="changelog-toggle"
          >
            {changelogOpen ? 'Hide Changelog ▲' : `Changelog (${CHANGELOG_ENTRIES.length}) ▼`}
          </button>
        </div>

        {updateResult && (
          <div
            className={getUpdateBannerClass(updateResult.status)}
            data-testid="update-status-feedback"
          >
            <span>{updateResult.message}</span>
            {updateResult.status === 'up_to_date' && (
              <button
                type="button"
                className="btn-subtle"
                onClick={() => void handleUpdateNow(true)}
                data-testid="force-refresh-btn"
              >
                Force Reload App Cache
              </button>
            )}
          </div>
        )}

        {changelogOpen && (
          <div className="changelog-list" data-testid="changelog-list">
            {CHANGELOG_ENTRIES.map((entry) => (
              <article key={entry.id} className="changelog-entry">
                <div className="changelog-entry-header">
                  <span className="changelog-entry-title">{entry.title}</span>
                  <span className="changelog-entry-date">{entry.date}</span>
                </div>
                <ul className="changelog-bullets">
                  {entry.highlights.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Group 5: Collapsed Advanced & Developer Settings */}
      <div className="settings-group-label">Developer</div>
      <section
        ref={advancedSectionRef}
        className="card"
        data-open={advancedOpen ? 'true' : 'false'}
        data-testid="advanced-sync-details"
      >
        <button
          type="button"
          className="row-between disclosure-toggle"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((prev) => !prev)}
          data-testid="advanced-sync-toggle"
        >
          <span className="section-title">Advanced &amp; Manual Setup</span>
          <span className="muted-text" aria-hidden="true">
            {advancedOpen ? 'Hide ▲' : 'Show ▼'}
          </span>
        </button>

        {advancedOpen && (
          <div className="card-stack disclosure-body" style={{ marginTop: 10 }}>
            <div className="two-col-grid">
              <button
                type="button"
                className="btn-subtle"
                onClick={() => void handleExportDebug()}
                data-testid="settings-export-debug-btn"
              >
                Export Debug JSON
              </button>
              <button
                type="button"
                className="btn-subtle"
                onClick={() => void onLoadSampleData()}
                data-testid="sync-load-sample-btn"
              >
                Load Sample Pantry
              </button>
            </div>
            {backupFeedback && backupFeedback.startsWith('Debug') && (
              <div className="banner banner-success" data-testid="settings-debug-feedback">
                {backupFeedback}
              </div>
            )}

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
                Proxy Access Key{' '}
                {hasBundledAccessKey ? '(pre-configured — override optional)' : '(optional)'}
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

            {syncMode === 'lidl_plus' ? (
              <div className="card-stack" ref={manualFallbackRef}>
                <div className="field-group">
                  <label className="field-label" htmlFor="refresh-token-input">
                    Manual Lidl Plus Refresh Token
                  </label>
                  <input
                    id="refresh-token-input"
                    type="password"
                    placeholder="Paste 30-day refresh_token directly"
                    value={refreshToken}
                    onChange={(e) => onRefreshTokenChange(e.target.value)}
                    data-testid="refresh-token-input"
                  />
                </div>

                <div className="banner banner-info">
                  <strong>Desktop OAuth PKCE Sign-In (Fallback)</strong>
                  <span>
                    On a computer: 1) Generate a login link → 2) Sign in on{' '}
                    <code>accounts.lidl.com</code> → 3) Copy the{' '}
                    <code>com.lidlplus.app://callback?code=...</code> URL from DevTools Network tab
                    and paste it here, then tap <strong>Pair Another Phone</strong>.
                  </span>
                  <div className="row-between">
                    <button
                      type="button"
                      className="btn-subtle"
                      onClick={() => void handleStartPkce()}
                      data-testid="generate-pkce-btn"
                    >
                      Generate Login Link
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
                        {exchangingPkce ? 'Connecting…' : 'Exchange Code & Connect'}
                      </button>
                    </div>
                  )}
                  {pkceFeedback && <span data-testid="pkce-feedback">{pkceFeedback}</span>}
                </div>
              </div>
            ) : (
              <div className="field-group" ref={manualFallbackRef}>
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

            <div className="field-group">
              <label className="field-label" htmlFor="import-json-textarea">
                Paste Raw Receipt JSON / HTML
              </label>
              <textarea
                id="import-json-textarea"
                rows={3}
                aria-label="Paste receipt JSON or HTML"
                placeholder='[{"id":"...","itemsLine":[{"name":"PILOS LAPTE 3.5% 1L","quantity":2,"currentUnitPrice":6.69}]}]'
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                data-testid="import-json-textarea"
              />
              <button
                type="button"
                className="btn-subtle"
                disabled={!importText.trim()}
                onClick={() => void handleImportSubmit()}
                data-testid="import-json-btn"
              >
                Import Pasted JSON / HTML
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
