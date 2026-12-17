import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppThemeId,
  LidlOffer,
  LidlSyncMode,
  LlmProductClassification,
  ProductAlias,
  ProductForecast,
  Receipt,
  SyncCheckpoint,
  TrackedProduct,
} from './types/models';
import {
  clearAllData,
  clearLlmClassifications,
  createDefaultSyncCheckpoint,
  deleteProductAlias,
  deleteReceiptById,
  exportBackupPayload,
  importBackupBundle,
  loadAllData,
  PRIMARY_SYNC_CHECKPOINT_ID,
  recoverInterruptedSyncs,
  replaceOffersCache,
  saveProductAlias,
  saveReceipt,
  saveSyncCheckpoint,
  saveTrackedProduct,
  upsertLlmClassifications,
  upsertReceipts,
} from './storage/db';
import {
  clearConsumedPairingFingerprint,
  clearSavedRefreshToken,
  loadAiCategorizationEnabled,
  loadConsumedPairingFingerprint,
  loadCountryCode,
  loadInactiveCutoffDays,
  loadMaxCadenceDays,
  loadRememberSessionPref,
  loadSavedProxyAccessKey,
  loadSavedProxyUrl,
  loadSavedRefreshToken,
  loadShoppingHorizonDays,
  loadSmartClusteringEnabled,
  loadSyncMode,
  loadThemePreference,
  saveAiCategorizationEnabled,
  saveConsumedPairingFingerprint,
  saveCountryCode,
  saveInactiveCutoffDays,
  saveMaxCadenceDays,
  saveProxyAccessKey,
  saveProxyUrl,
  saveRefreshToken,
  saveRememberSessionPref,
  saveShoppingHorizonDays,
  saveSmartClusteringEnabled,
  saveSyncMode,
  saveThemePreference,
} from './storage/prefs';
import {
  collectUnclassifiedCatalogItems,
  computePantryForecasts,
} from './domain/forecast';
import {
  getOffersCacheUpdatedAt,
  matchOffersToForecasts,
  shouldAutoRefreshOffers,
} from './domain/offerMatching';
import {
  createDefaultTrackedProduct,
  patchReceiptNotes,
  patchTrackedProduct,
} from './domain/entityMutations';
import {
  buildManualPurchaseReceipt,
  parseReceiptImportText,
} from './domain/receiptParser';
import { generateSampleReceipts } from './domain/sampleData';
import {
  classifyProductsViaProxy,
  fetchOffersViaProxy,
  fetchProxySyncBatch,
  hasBundledProxyAccessKey,
  resolveProxyBaseUrl,
  type ClassifyCatalogProgress,
} from './api/lidlProxyClient';
import { useSyncCoordinator } from './sync/useSyncCoordinator';
import {
  computeSyncProgressPercent,
  createInitialSyncProgress,
  estimateSyncPages,
  type SyncProgressState,
} from './sync/syncProgress';
import { classifySyncStatus } from './utils/statusClassifier';
import { parsePairingFragment } from './utils/pairingLink';
import {
  disarmPwaInstallSession,
  isRunningAsInstalledPwa,
  type BeforeInstallPromptEvent,
} from './utils/pwaInstall';
import { buildAppDebugReport } from './utils/debugExport';
import { PantryView } from './views/PantryView';
import { ShoppingListView } from './views/ShoppingListView';
import { ReceiptsView } from './views/ReceiptsView';
import { SyncView } from './views/SyncView';
import { ProductDetailSheet } from './components/ProductDetailSheet';
import { ReceiptDetailSheet } from './components/ReceiptDetailSheet';

type TabId = 'pantry' | 'shop' | 'receipts' | 'sync';

type OverlayState =
  | { kind: 'none' }
  | { kind: 'product'; productKey: string }
  | { kind: 'receipt'; receiptId: string };

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>('pantry');
  const [overlay, setOverlay] = useState<OverlayState>({ kind: 'none' });
  const overlayPushedRef = useRef(false);

  const [theme, setTheme] = useState<AppThemeId>(() => loadThemePreference());
  const [horizonDays, setHorizonDays] = useState<number>(() => loadShoppingHorizonDays());
  const [inactiveCutoffDays, setInactiveCutoffDays] = useState<number>(() =>
    loadInactiveCutoffDays(),
  );
  const [maxCadenceDays, setMaxCadenceDays] = useState<number>(() => loadMaxCadenceDays());
  const [smartClusteringEnabled, setSmartClusteringEnabled] = useState<boolean>(() =>
    loadSmartClusteringEnabled(),
  );
  const [aiCategorizationEnabled, setAiCategorizationEnabled] = useState<boolean>(() =>
    loadAiCategorizationEnabled(),
  );
  const [proxyUrl, setProxyUrl] = useState<string>(() => resolveProxyBaseUrl(loadSavedProxyUrl()));
  const [proxyAccessKey, setProxyAccessKey] = useState<string>(() => loadSavedProxyAccessKey());
  const [syncMode, setSyncMode] = useState<LidlSyncMode>(() => loadSyncMode());
  const [country, setCountry] = useState<string>(() => loadCountryCode());

  const [rememberSession, setRememberSession] = useState<boolean>(() => loadRememberSessionPref());
  const [refreshToken, setRefreshToken] = useState<string>(() =>
    loadRememberSessionPref() ? loadSavedRefreshToken() : '',
  );
  const [mlaCookie, setMlaCookie] = useState('');
  const [syncDiagnostics, setSyncDiagnostics] = useState<string[]>([]);
  const [syncProgress, setSyncProgress] = useState<SyncProgressState | null>(null);
  const [pairingNotice, setPairingNotice] = useState<string | null>(null);
  const [aiClassifyBusy, setAiClassifyBusy] = useState(false);
  const [aiClassifyProgress, setAiClassifyProgress] = useState<ClassifyCatalogProgress | null>(
    null,
  );
  const [aiClassifyFeedback, setAiClassifyFeedback] = useState<{
    tone: 'success' | 'danger' | 'info';
    text: string;
  } | null>(null);
  const [offersBusy, setOffersBusy] = useState(false);
  const [offersError, setOffersError] = useState<string | null>(null);
  const [isInstalledPwa, setIsInstalledPwa] = useState<boolean>(() => isRunningAsInstalledPwa());
  const [deferredInstallPrompt, setDeferredInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);

  // Synchronous refs eliminate stale-closure races when auto-syncing immediately after sign-in or pairing
  const refreshTokenRef = useRef(refreshToken);
  const rememberSessionRef = useRef(rememberSession);
  const countryRef = useRef(country);
  const syncModeRef = useRef(syncMode);
  const aiCategorizationEnabledRef = useRef(aiCategorizationEnabled);
  const aiClassifyInFlightRef = useRef(false);
  const offersInFlightRef = useRef(false);
  const pendingAutoSyncAfterInstallRef = useRef(false);
  refreshTokenRef.current = refreshToken;
  rememberSessionRef.current = rememberSession;
  countryRef.current = country;
  syncModeRef.current = syncMode;
  aiCategorizationEnabledRef.current = aiCategorizationEnabled;

  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [products, setProducts] = useState<TrackedProduct[]>([]);
  const [aliases, setAliases] = useState<ProductAlias[]>([]);
  const [llmCatalog, setLlmCatalog] = useState<LlmProductClassification[]>([]);
  const [offers, setOffers] = useState<LidlOffer[]>([]);
  const [syncCheckpoint, setSyncCheckpoint] = useState<SyncCheckpoint>(() =>
    createDefaultSyncCheckpoint(),
  );
  const [bootReady, setBootReady] = useState(false);

  // Monotonic stale-read guard (ADR-03 / Guide 04)
  const reloadSeqRef = useRef(0);

  const reloadFromDb = useCallback(async () => {
    const seq = ++reloadSeqRef.current;
    const snapshot = await loadAllData();
    if (seq !== reloadSeqRef.current) return;
    setReceipts(snapshot.receipts);
    setProducts(snapshot.products);
    setAliases(snapshot.aliases);
    setLlmCatalog(snapshot.llmCatalog);
    setOffers(snapshot.offers);
    setSyncCheckpoint(snapshot.syncCheckpoint);
  }, []);

  // Capture Chromium beforeinstallprompt & appinstalled lifecycle events globally
  useEffect(() => {
    const onBeforeInstallPrompt = (ev: Event) => {
      ev.preventDefault();
      setDeferredInstallPrompt(ev as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setIsInstalledPwa(true);
      setDeferredInstallPrompt(null);
      disarmPwaInstallSession();
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, []);

  // Boot: run idempotent crash recovery BEFORE loading UI data, and consume any #pair= fragment
  useEffect(() => {
    let active = true;
    const consumePairingHash = () => {
      const paired = parsePairingFragment(window.location.hash);
      if (!paired) return;
      try {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
      } catch {
        // Ignore history restriction
      }

      // On iOS/macOS Safari, cold-launching an installed PWA re-opens its bookmarked start_url
      // containing the original #pair= fragment. Ignore it if already consumed so Lidl's newer
      // rotated refresh_token is never overwritten!
      const alreadyConsumed =
        loadConsumedPairingFingerprint() === paired.rawEncoded &&
        loadSavedRefreshToken().trim().length > 0;
      if (alreadyConsumed) {
        return;
      }

      refreshTokenRef.current = paired.refreshToken;
      countryRef.current = paired.country;
      syncModeRef.current = 'lidl_plus';
      setRefreshToken(paired.refreshToken);
      setCountry(paired.country);
      saveCountryCode(paired.country);
      setSyncMode('lidl_plus');
      saveSyncMode('lidl_plus');
      setRememberSession(true);
      rememberSessionRef.current = true;
      saveRememberSessionPref(true);
      saveRefreshToken(paired.refreshToken);
      saveConsumedPairingFingerprint(paired.rawEncoded);

      if (paired.autoSync) {
        pendingAutoSyncAfterInstallRef.current = true;
        setPairingNotice('Session carried over — syncing your Lidl receipts now.');
      } else {
        setPairingNotice('Phone paired with Lidl Plus! Tap Sync Receipts to import your history.');
        setActiveTab('sync');
      }
    };

    consumePairingHash();
    window.addEventListener('hashchange', consumePairingHash);

    void (async () => {
      await recoverInterruptedSyncs();
      await reloadFromDb();
      if (active) setBootReady(true);
    })();
    return () => {
      active = false;
      window.removeEventListener('hashchange', consumePairingHash);
    };
  }, [reloadFromDb]);

  // History-backed overlay dismissal so mobile/browser Back closes sheets cleanly
  useEffect(() => {
    const onPopState = (ev: PopStateEvent) => {
      const st = ev.state as { overlay?: OverlayState } | null;
      if (st?.overlay) {
        overlayPushedRef.current = true;
        setOverlay(st.overlay);
      } else {
        overlayPushedRef.current = false;
        setOverlay({ kind: 'none' });
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const openOverlay = useCallback((next: Exclude<OverlayState, { kind: 'none' }>) => {
    setOverlay(next);
    try {
      if (overlayPushedRef.current) {
        window.history.replaceState({ overlay: next }, '');
      } else {
        window.history.pushState({ overlay: next }, '');
        overlayPushedRef.current = true;
      }
    } catch {
      // Fallback if History API is restricted
    }
  }, []);

  const closeOverlay = useCallback(() => {
    setOverlay({ kind: 'none' });
    if (overlayPushedRef.current) {
      overlayPushedRef.current = false;
      try {
        window.history.back();
      } catch {
        // Ignore history restriction
      }
    }
  }, []);

  const runAiCategorization = useCallback(
    async (opts: { forceAll?: boolean; silentIfUnavailable?: boolean } = {}) => {
      if (aiClassifyInFlightRef.current) return;
      const baseUrl = resolveProxyBaseUrl(proxyUrl);
      if (!baseUrl) {
        if (!opts.silentIfUnavailable) {
          setAiClassifyFeedback({
            tone: 'danger',
            text: 'Configure a Sync Service URL under Advanced Settings before running AI categorization.',
          });
        }
        return;
      }

      aiClassifyInFlightRef.current = true;
      setAiClassifyBusy(true);
      setAiClassifyProgress(null);
      if (!opts.silentIfUnavailable) {
        setAiClassifyFeedback(null);
      }

      try {
        if (opts.forceAll) {
          await clearLlmClassifications();
          await reloadFromDb();
        }

        const fresh = await loadAllData();
        const catalogPlan = collectUnclassifiedCatalogItems(
          fresh.receipts,
          fresh.aliases,
          fresh.llmCatalog,
          false,
        );

        if (catalogPlan.pending.length === 0) {
          if (!opts.silentIfUnavailable) {
            setAiClassifyFeedback({
              tone: 'info',
              text: `All ${catalogPlan.totalUnique} unique items are already classified and cached locally.`,
            });
          }
          return;
        }

        setAiClassifyProgress({
          completed: 0,
          total: catalogPlan.pending.length,
          batchIndex: 0,
          totalBatches: Math.ceil(catalogPlan.pending.length / 50),
        });

        const result = await classifyProductsViaProxy({
          proxyUrl: baseUrl,
          proxyAccessKey,
          items: catalogPlan.pending,
          onBatchComplete: async (batchEntries, progress) => {
            if (batchEntries.length > 0) {
              await upsertLlmClassifications(batchEntries);
              await reloadFromDb();
            }
            setAiClassifyProgress(progress);
          },
        });

        setAiClassifyFeedback({
          tone: 'success',
          text: `Classified ${result.classified.length} item(s) with ${result.model} and cached locally.`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!opts.silentIfUnavailable) {
          setAiClassifyFeedback({
            tone: 'danger',
            text: `${msg} Local offline categorization remains active.`,
          });
        }
      } finally {
        aiClassifyInFlightRef.current = false;
        setAiClassifyBusy(false);
        setAiClassifyProgress(null);
        await reloadFromDb();
      }
    },
    [proxyAccessKey, proxyUrl, reloadFromDb],
  );

  const handleRefreshOffers = useCallback(
    async (opts: { silentIfUnavailable?: boolean } = {}) => {
      if (offersInFlightRef.current) return;
      const baseUrl = resolveProxyBaseUrl(proxyUrl);
      if (!baseUrl) {
        if (!opts.silentIfUnavailable) {
          setOffersError('Configure a Sync Service URL under Settings → Advanced to check live deals.');
        }
        return;
      }

      offersInFlightRef.current = true;
      setOffersBusy(true);
      if (!opts.silentIfUnavailable) {
        setOffersError(null);
      }

      try {
        const activeCountry = countryRef.current;
        const result = await fetchOffersViaProxy({
          proxyUrl: baseUrl,
          proxyAccessKey,
          country: activeCountry,
          languageCode: `${activeCountry.toLowerCase()}-${activeCountry}`,
          refreshToken: refreshTokenRef.current || undefined,
        });

        if (result.rotatedRefreshToken) {
          refreshTokenRef.current = result.rotatedRefreshToken;
          setRefreshToken(result.rotatedRefreshToken);
          if (rememberSessionRef.current) {
            saveRefreshToken(result.rotatedRefreshToken);
          }
        }

        await replaceOffersCache(result.offers);
        await reloadFromDb();

        if (!opts.silentIfUnavailable && result.diagnostics.length > 0) {
          setOffersError(result.diagnostics[0]);
        } else {
          setOffersError(null);
        }
      } catch (err) {
        if (!opts.silentIfUnavailable) {
          setOffersError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        offersInFlightRef.current = false;
        setOffersBusy(false);
        await reloadFromDb();
      }
    },
    [proxyAccessKey, proxyUrl, reloadFromDb],
  );

  // Multi-batch incremental sync executor with fresh DB checkpoint reads & phase-split safety
  const executeSync = useCallback(
    async ({ signal }: { signal: AbortSignal }) => {
      const activeMode = syncModeRef.current;
      const activeCountry = countryRef.current;
      const now = Date.now();
      const checkpointStart: SyncCheckpoint = {
        ...syncCheckpoint,
        id: PRIMARY_SYNC_CHECKPOINT_ID,
        status: 'syncing',
        lastMode: activeMode,
        lastError: undefined,
        updatedAt: now,
      };
      await saveSyncCheckpoint(checkpointStart);
      await reloadFromDb();

      let totalAdded = 0;
      let totalNativeOnly = 0;
      let proxySupportsAi = false;
      let proxySupportsOffers = false;
      const allDiagnostics: string[] = [];
      let currentPage = 1;
      let currentRefresh = refreshTokenRef.current;
      let hasMore = true;
      const MAX_PAGES = 10;

      setSyncProgress(createInitialSyncProgress());

      try {
        while (hasMore && currentPage <= MAX_PAGES) {
          // Always re-read fresh known IDs from IndexedDB before each batch/retry.
          // In lidl_plus mode, only skip receipts that already have parsed line items so
          // previously summary-only receipts automatically upgrade on the next sync.
          const freshSnapshot = await loadAllData();
          const knownIds = freshSnapshot.receipts
            .filter((r) => activeMode !== 'lidl_plus' || r.items.length > 0)
            .flatMap((r) => (r.sourceId ? [r.sourceId, r.id] : [r.id]));

          const batch = await fetchProxySyncBatch(
            {
              proxyUrl,
              proxyAccessKey,
              mode: activeMode,
              country: activeCountry,
              languageCode: `${activeCountry.toLowerCase()}-${activeCountry}`,
              refreshToken: currentRefresh,
              cookie: mlaCookie,
              knownIds,
              page: currentPage,
              signal,
            },
            Date.now(),
          );

          if (batch.supportsAiClassify) {
            proxySupportsAi = true;
          }
          if (batch.supportsOffers) {
            proxySupportsOffers = true;
          }

          if (batch.rotatedRefreshToken) {
            currentRefresh = batch.rotatedRefreshToken;
            refreshTokenRef.current = batch.rotatedRefreshToken;
            setRefreshToken(batch.rotatedRefreshToken);
            if (rememberSessionRef.current) {
              saveRefreshToken(batch.rotatedRefreshToken);
            }
          }

          if (batch.receipts.length > 0) {
            const upsertRes = await upsertReceipts(batch.receipts, Date.now());
            totalAdded += upsertRes.addedCount + upsertRes.upgradedCount;
            // Live progressive in-place refresh after each batch persists
            await reloadFromDb();
          }

          totalNativeOnly += batch.nativeOnlyCount;
          allDiagnostics.push(...batch.diagnostics);
          const nextHasMore = batch.hasMore && batch.nextPage !== null && currentPage < MAX_PAGES;
          const estimatedPages = estimateSyncPages({
            completedPages: currentPage,
            batchReceiptCount: batch.receipts.length,
            totalCount: batch.totalCount,
            hasMore: nextHasMore,
            maxPages: MAX_PAGES,
          });
          const nextPage = batch.nextPage ?? currentPage + 1;

          setSyncProgress({
            phase: nextHasMore ? 'fetching' : 'saving',
            currentPage: nextHasMore ? nextPage : currentPage,
            completedPages: currentPage,
            estimatedPages,
            importedReceipts: totalAdded,
            percent: computeSyncProgressPercent({
              completedPages: currentPage,
              estimatedPages,
              hasMore: nextHasMore,
            }),
          });

          hasMore = batch.hasMore && batch.nextPage !== null;
          currentPage = nextPage;
        }

        setSyncDiagnostics(Array.from(new Set(allDiagnostics)));
        await saveSyncCheckpoint({
          id: PRIMARY_SYNC_CHECKPOINT_ID,
          status: 'synced',
          lastSyncedAt: Date.now(),
          lastMode: activeMode,
          nativeOnlyCount: totalNativeOnly,
          lastImportedCount: totalAdded,
          lastError: undefined,
          updatedAt: Date.now(),
        });

        if (proxySupportsOffers) {
          void handleRefreshOffers({ silentIfUnavailable: true });
        }
        if (proxySupportsAi && aiCategorizationEnabledRef.current) {
          void runAiCategorization({ forceAll: false, silentIfUnavailable: true });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await saveSyncCheckpoint({
          ...checkpointStart,
          status: totalAdded > 0 ? 'partial_error' : 'error',
          nativeOnlyCount: totalNativeOnly,
          lastImportedCount: totalAdded,
          lastError: msg,
          updatedAt: Date.now(),
        });
        throw err;
      } finally {
        setSyncProgress(null);
      }
    },
    [
      handleRefreshOffers,
      mlaCookie,
      proxyAccessKey,
      proxyUrl,
      reloadFromDb,
      runAiCategorization,
      syncCheckpoint,
    ],
  );

  const coordinator = useSyncCoordinator({
    executeSync,
    onDataChanged: reloadFromDb,
  });

  // When launched for the first time as an installed PWA carrying a #pair= session (autoSync=true),
  // automatically start syncing receipts + active deals right after boot completes.
  useEffect(() => {
    if (!bootReady || !pendingAutoSyncAfterInstallRef.current) return;
    pendingAutoSyncAfterInstallRef.current = false;
    if (!resolveProxyBaseUrl(proxyUrl) || !refreshTokenRef.current.trim()) return;
    coordinator.triggerSync('user');
  }, [bootReady, refreshToken, coordinator, proxyUrl]);

  const aiCatalogStats = useMemo(() => {
    const plan = collectUnclassifiedCatalogItems(receipts, aliases, llmCatalog, false);
    return {
      totalUnique: plan.totalUnique,
      classifiedCount: plan.classifiedCount,
      pendingCount: plan.pending.length,
    };
  }, [receipts, aliases, llmCatalog]);

  const forecasts = useMemo(
    () =>
      computePantryForecasts(receipts, products, aliases, {
        horizonDays,
        inactiveCutoffDays,
        maxCadenceDays,
        enableSmartClustering: smartClusteringEnabled,
        llmCatalog,
        enableLlmClassification: aiCategorizationEnabled,
      }),
    [
      receipts,
      products,
      aliases,
      horizonDays,
      inactiveCutoffDays,
      maxCadenceDays,
      smartClusteringEnabled,
      llmCatalog,
      aiCategorizationEnabled,
    ],
  );

  const offerMatches = useMemo(
    () => matchOffersToForecasts(forecasts, offers),
    [forecasts, offers],
  );
  const offersUpdatedAt = useMemo(() => getOffersCacheUpdatedAt(offers), [offers]);
  const canRefreshOffers = Boolean(resolveProxyBaseUrl(proxyUrl));

  const offersRef = useRef(offers);
  const receiptsCountRef = useRef(receipts.length);
  const lastAutoOffersKeyRef = useRef('');
  offersRef.current = offers;
  receiptsCountRef.current = receipts.length;

  // Automatically check active Lidl weekly offers & personal coupons when opening the app
  // if the cache is empty, older than 6h, from a previous calendar day, or newly paired with Lidl Plus.
  useEffect(() => {
    if (!bootReady || receipts.length === 0 || !canRefreshOffers) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const now = Date.now();
    const todayKey = new Date(now).toLocaleDateString('en-CA');
    const hasAuthToken = refreshToken.trim().length > 0;
    const needsPersonalCoupons =
      hasAuthToken && !offers.some((offer) => offer.source === 'lidl_plus_coupon');
    const isStale = shouldAutoRefreshOffers(offers, now);

    if (!isStale && !needsPersonalCoupons) return;

    const autoKey = `${resolveProxyBaseUrl(proxyUrl)}|${country}|${hasAuthToken ? 'auth' : 'pub'}|${todayKey}`;
    if (lastAutoOffersKeyRef.current === autoKey) return;
    lastAutoOffersKeyRef.current = autoKey;

    void handleRefreshOffers({ silentIfUnavailable: true });
  }, [bootReady, receipts.length, canRefreshOffers, proxyUrl, country, refreshToken, offers, handleRefreshOffers]);

  // Also silently refresh stale deals when the PWA returns to foreground or regains connectivity
  useEffect(() => {
    if (!bootReady || !canRefreshOffers) return;
    const maybeRefreshStaleDeals = () => {
      if (document.visibilityState !== 'visible') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (receiptsCountRef.current === 0) return;
      if (!shouldAutoRefreshOffers(offersRef.current, Date.now())) return;
      void handleRefreshOffers({ silentIfUnavailable: true });
    };

    document.addEventListener('visibilitychange', maybeRefreshStaleDeals);
    window.addEventListener('online', maybeRefreshStaleDeals);
    return () => {
      document.removeEventListener('visibilitychange', maybeRefreshStaleDeals);
      window.removeEventListener('online', maybeRefreshStaleDeals);
    };
  }, [bootReady, canRefreshOffers, handleRefreshOffers]);

  const selectedProduct: ProductForecast | undefined =
    overlay.kind === 'product'
      ? forecasts.find((f) => f.productKey === overlay.productKey)
      : undefined;

  const selectedReceipt: Receipt | undefined =
    overlay.kind === 'receipt'
      ? receipts.find((r) => r.id === overlay.receiptId)
      : undefined;

  const handleToggleTheme = () => {
    const next: AppThemeId = theme === 'light' ? 'pitch-oled' : 'light';
    saveThemePreference(next);
    setTheme(next);
  };

  const handleHorizonChange = (days: number) => {
    const saved = saveShoppingHorizonDays(days);
    setHorizonDays(saved);
  };

  const handleInactiveCutoffChange = (days: number) => {
    const saved = saveInactiveCutoffDays(days);
    setInactiveCutoffDays(saved);
  };

  const handleMaxCadenceChange = (days: number) => {
    const saved = saveMaxCadenceDays(days);
    setMaxCadenceDays(saved);
  };

  const handleSmartClusteringChange = (enabled: boolean) => {
    const saved = saveSmartClusteringEnabled(enabled);
    setSmartClusteringEnabled(saved);
  };

  const handleAiCategorizationChange = (enabled: boolean) => {
    const saved = saveAiCategorizationEnabled(enabled);
    aiCategorizationEnabledRef.current = saved;
    setAiCategorizationEnabled(saved);
  };

  const handleProxyUrlChange = (url: string) => {
    setProxyUrl(url);
    saveProxyUrl(url);
  };

  const handleProxyAccessKeyChange = (key: string) => {
    setProxyAccessKey(key);
    saveProxyAccessKey(key);
  };

  const handleSyncModeChange = (mode: LidlSyncMode) => {
    syncModeRef.current = mode;
    setSyncMode(mode);
    saveSyncMode(mode);
  };

  const handleCountryChange = (nextCountry: string) => {
    countryRef.current = nextCountry;
    setCountry(nextCountry);
    saveCountryCode(nextCountry);
  };

  const handleRefreshTokenChange = (token: string) => {
    refreshTokenRef.current = token;
    setRefreshToken(token);
    if (rememberSessionRef.current) {
      saveRefreshToken(token);
    }
  };

  const handleRememberSessionChange = (remember: boolean) => {
    rememberSessionRef.current = remember;
    setRememberSession(remember);
    saveRememberSessionPref(remember);
    if (remember && refreshTokenRef.current.trim()) {
      saveRefreshToken(refreshTokenRef.current);
    }
  };

  const handleAuthenticatedAndSync = (token: string, shouldRemember: boolean) => {
    rememberSessionRef.current = shouldRemember;
    setRememberSession(shouldRemember);
    saveRememberSessionPref(shouldRemember);

    syncModeRef.current = 'lidl_plus';
    setSyncMode('lidl_plus');
    saveSyncMode('lidl_plus');

    refreshTokenRef.current = token;
    setRefreshToken(token);
    if (shouldRemember) {
      saveRefreshToken(token);
    } else {
      clearSavedRefreshToken();
    }
    setPairingNotice(null);
    coordinator.triggerSync('user');
  };

  const handleDisconnectLidl = () => {
    refreshTokenRef.current = '';
    setRefreshToken('');
    clearSavedRefreshToken();
    clearConsumedPairingFingerprint();
    disarmPwaInstallSession();
    setPairingNotice(null);
  };

  const handleTriggerNativeInstall = async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    if (!deferredInstallPrompt) return 'unavailable';
    try {
      await deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      setDeferredInstallPrompt(null);
      if (choice.outcome === 'accepted') {
        setIsInstalledPwa(true);
      }
      return choice.outcome;
    } catch {
      setDeferredInstallPrompt(null);
      return 'unavailable';
    }
  };

  const getOrCreateProduct = (
    productKey: string,
    now: number,
    fallbackDisplayName?: string,
    fallbackCategory?: string,
  ): TrackedProduct => {
    const existing = products.find((p) => p.productKey === productKey);
    if (existing) return existing;
    const f = forecasts.find((item) => item.productKey === productKey);
    const displayName = fallbackDisplayName || f?.displayName || productKey;
    const category = fallbackCategory || f?.category || 'Pantry';
    return createDefaultTrackedProduct(productKey, displayName, category, now);
  };

  const handleUpdateProduct = async (
    productKey: string,
    patch: Partial<Omit<TrackedProduct, 'productKey'>>,
    fallbackDisplayName?: string,
    fallbackCategory?: string,
  ) => {
    const now = Date.now();
    const base = getOrCreateProduct(productKey, now, fallbackDisplayName, fallbackCategory);
    const updated = patchTrackedProduct(base, patch, now);
    setProducts((prev) => {
      const idx = prev.findIndex((p) => p.productKey === productKey);
      if (idx === -1) return [...prev, updated];
      const next = prev.slice();
      next[idx] = updated;
      return next;
    });
    await saveTrackedProduct(updated);
    await reloadFromDb();
  };

  const handleSetExcludeFromClustering = async (
    productKey: string,
    exclude: boolean,
    fallbackDisplayName: string,
    fallbackCategory: string,
  ) => {
    await handleUpdateProduct(
      productKey,
      { excludeFromClustering: exclude },
      fallbackDisplayName,
      fallbackCategory,
    );
    if (!exclude && overlay.kind === 'product' && overlay.productKey === productKey) {
      closeOverlay();
    }
  };

  const handleMarkOutNow = async (productKey: string) => {
    const now = Date.now();
    await handleUpdateProduct(productKey, {
      markedOutAt: now,
      manualRemainingQty: 0,
      manualRemainingUpdatedAt: now,
      checkedOnShoppingList: false,
    });
  };

  const handleRestockToday = async (product: ProductForecast) => {
    const now = Date.now();
    const receipt = buildManualPurchaseReceipt(
      product.displayName,
      Math.max(1, product.lastPurchaseQty),
      product.lastUnitPrice,
      new Date(now).toISOString(),
      now,
    );
    // Align item's productKey to the canonical staple so forecast updates immediately
    if (receipt.items[0]) {
      receipt.items[0].productKey = product.productKey;
      receipt.items[0].unit = product.unit;
      receipt.items[0].packSize = 1;
    }
    await upsertReceipts([receipt], now);
    await handleUpdateProduct(product.productKey, {
      markedOutAt: undefined,
      manualRemainingQty: undefined,
      manualRemainingUpdatedAt: undefined,
      checkedOnShoppingList: false,
    });
  };

  const handleSetManualRemaining = async (productKey: string, qty: number) => {
    const now = Date.now();
    await handleUpdateProduct(productKey, {
      manualRemainingQty: Math.max(0, qty),
      manualRemainingUpdatedAt: now,
      markedOutAt: qty <= 0 ? now : undefined,
    });
  };

  const handleMergeAlias = async (fromKey: string, intoKey: string) => {
    if (!fromKey || !intoKey || fromKey === intoKey) return;
    const alias: ProductAlias = {
      fromKey,
      intoKey,
      mergedAt: Date.now(),
    };
    await saveProductAlias(alias);
    await reloadFromDb();
  };

  const handleRemoveAlias = async (fromKey: string) => {
    await deleteProductAlias(fromKey);
    await reloadFromDb();
  };

  const handleLoadSampleData = async () => {
    const sample = generateSampleReceipts(Date.now());
    await upsertReceipts(sample, Date.now());
    await reloadFromDb();
  };

  const handleImportRawText = async (rawText: string) => {
    const now = Date.now();
    const parsed = parseReceiptImportText(rawText, now);
    const res = await importBackupBundle(
      parsed.receipts,
      parsed.products,
      parsed.aliases,
      now,
    );
    await reloadFromDb();
    return {
      ...res,
      nativeOnlyCount: parsed.nativeOnlyCount,
      warnings: parsed.warnings,
    };
  };

  const handleManualQuickLog = async (name: string, qty: number, unitPrice: number) => {
    const now = Date.now();
    const receipt = buildManualPurchaseReceipt(name, qty, unitPrice, new Date(now).toISOString(), now);
    await upsertReceipts([receipt], now);
    await reloadFromDb();
  };

  const handleSaveReceiptNotes = async (receiptId: string, notes: string) => {
    const existing = receipts.find((r) => r.id === receiptId);
    if (!existing) return;
    const updated = patchReceiptNotes(existing, notes || undefined, Date.now());
    await saveReceipt(updated);
    await reloadFromDb();
  };

  const handleDeleteReceipt = async (receiptId: string) => {
    await deleteReceiptById(receiptId);
    closeOverlay();
    await reloadFromDb();
  };

  const handleExportBackup = async (): Promise<string> => {
    const payload = await exportBackupPayload(Date.now());
    return JSON.stringify(payload, null, 2);
  };

  const handleExportDebugReport = async (): Promise<string> => {
    const report = buildAppDebugReport({
      receipts,
      forecasts,
      aliases,
      preferences: {
        theme,
        horizonDays,
        inactiveCutoffDays,
        maxCadenceDays,
        smartClusteringEnabled,
        aiCategorizationEnabled,
        country,
      },
    });
    return JSON.stringify(report, null, 2);
  };

  const handleClearAllData = async () => {
    await clearAllData();
    setSyncDiagnostics([]);
    setAiClassifyFeedback(null);
    setProxyAccessKey('');
    saveProxyAccessKey('');
    refreshTokenRef.current = '';
    setRefreshToken('');
    clearSavedRefreshToken();
    clearConsumedPairingFingerprint();
    disarmPwaInstallSession();
    setPairingNotice(null);
    closeOverlay();
    await reloadFromDb();
  };

  const headerSyncBadge = classifySyncStatus(syncCheckpoint.status, coordinator.isBusy);
  const headerSyncLabel =
    coordinator.isBusy && syncProgress?.percent !== null && syncProgress?.percent !== undefined
      ? `Syncing ${syncProgress.percent}%`
      : headerSyncBadge.label;

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header-inner">
          <div className="brand-group">
            <div className="brand-mark" aria-hidden="true">
              L
            </div>
            <h1 className="brand-title">Receipt Monitor</h1>
          </div>
          <div className="header-actions">
            <button
              type="button"
              className={`pill pill-${headerSyncBadge.tone}`}
              style={{ minHeight: 36 }}
              onClick={() => setActiveTab('sync')}
              data-testid="header-sync-pill"
            >
              {headerSyncLabel}
            </button>
            <button
              type="button"
              className="header-icon-btn"
              onClick={handleToggleTheme}
              aria-label={`Switch to ${theme === 'light' ? 'Pitch OLED dark' : 'Light'} theme`}
              data-testid="theme-toggle-btn"
            >
              {theme === 'light' ? 'OLED' : 'Light'}
            </button>
          </div>
        </div>
        {coordinator.isBusy && (
          <div
            className="global-sync-bar"
            role="progressbar"
            aria-label="Syncing Lidl receipts"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={syncProgress?.percent ?? undefined}
            data-testid="global-sync-progress"
          >
            <div
              className={
                syncProgress?.percent !== null && syncProgress?.percent !== undefined
                  ? 'global-sync-bar-fill'
                  : 'global-sync-bar-fill indeterminate'
              }
              style={
                syncProgress?.percent !== null && syncProgress?.percent !== undefined
                  ? { width: `${syncProgress.percent}%` }
                  : undefined
              }
            />
          </div>
        )}
      </header>

      <main className="app-main">
        {!bootReady ? (
          <div className="card">
            <p className="muted-text">Loading pantry…</p>
          </div>
        ) : (
          <>
            {activeTab === 'pantry' && (
              <PantryView
                forecasts={forecasts}
                receiptCount={receipts.length}
                shoppingHorizonDays={horizonDays}
                inactiveCutoffDays={inactiveCutoffDays}
                maxCadenceDays={maxCadenceDays}
                offerMatches={offerMatches}
                offersUpdatedAt={offersUpdatedAt}
                offersBusy={offersBusy}
                offersError={offersError}
                canRefreshOffers={canRefreshOffers}
                onRefreshOffers={() => void handleRefreshOffers({ silentIfUnavailable: false })}
                onSelectProduct={(productKey) =>
                  openOverlay({ kind: 'product', productKey })
                }
                onLoadSampleData={handleLoadSampleData}
                onGoToSync={() => setActiveTab('sync')}
              />
            )}

            {activeTab === 'shop' && (
              <ShoppingListView
                forecasts={forecasts}
                horizonDays={horizonDays}
                inactiveCutoffDays={inactiveCutoffDays}
                maxCadenceDays={maxCadenceDays}
                offerMatches={offerMatches}
                offersUpdatedAt={offersUpdatedAt}
                offersBusy={offersBusy}
                offersError={offersError}
                canRefreshOffers={canRefreshOffers}
                onRefreshOffers={() => void handleRefreshOffers({ silentIfUnavailable: false })}
                onHorizonChange={handleHorizonChange}
                onInactiveCutoffChange={handleInactiveCutoffChange}
                onMaxCadenceChange={handleMaxCadenceChange}
                onToggleChecked={(key, checked) =>
                  handleUpdateProduct(key, { checkedOnShoppingList: checked })
                }
                onSelectProduct={(productKey) =>
                  openOverlay({ kind: 'product', productKey })
                }
              />
            )}

            {activeTab === 'receipts' && (
              <ReceiptsView
                receipts={receipts}
                onSelectReceipt={(receiptId) =>
                  openOverlay({ kind: 'receipt', receiptId })
                }
                onExportBackup={handleExportBackup}
              />
            )}

            {activeTab === 'sync' && (
              <SyncView
                syncCheckpoint={syncCheckpoint}
                isSyncBusy={coordinator.isBusy}
                syncProgress={syncProgress}
                syncErrorMessage={coordinator.lastErrorMessage}
                syncDiagnostics={syncDiagnostics}
                pairingNotice={pairingNotice}
                theme={theme}
                horizonDays={horizonDays}
                inactiveCutoffDays={inactiveCutoffDays}
                maxCadenceDays={maxCadenceDays}
                smartClusteringEnabled={smartClusteringEnabled}
                aiCategorizationEnabled={aiCategorizationEnabled}
                aiCatalogStats={aiCatalogStats}
                aiClassifyBusy={aiClassifyBusy}
                aiClassifyProgress={aiClassifyProgress}
                aiClassifyFeedback={aiClassifyFeedback}
                proxyUrl={proxyUrl}
                proxyAccessKey={proxyAccessKey}
                hasBundledAccessKey={hasBundledProxyAccessKey()}
                syncMode={syncMode}
                country={country}
                refreshToken={refreshToken}
                rememberSession={rememberSession}
                mlaCookie={mlaCookie}
                onToggleTheme={handleToggleTheme}
                onHorizonChange={handleHorizonChange}
                onInactiveCutoffChange={handleInactiveCutoffChange}
                onMaxCadenceChange={handleMaxCadenceChange}
                onSmartClusteringChange={handleSmartClusteringChange}
                onAiCategorizationChange={handleAiCategorizationChange}
                onRunAiCategorization={(forceAll) =>
                  void runAiCategorization({ forceAll, silentIfUnavailable: false })
                }
                onExportBackup={handleExportBackup}
                onExportDebugReport={handleExportDebugReport}
                onProxyUrlChange={handleProxyUrlChange}
                onProxyAccessKeyChange={handleProxyAccessKeyChange}
                onSyncModeChange={handleSyncModeChange}
                onCountryChange={handleCountryChange}
                onRefreshTokenChange={handleRefreshTokenChange}
                onRememberSessionChange={handleRememberSessionChange}
                onAuthenticatedAndSync={handleAuthenticatedAndSync}
                onDisconnectLidl={handleDisconnectLidl}
                onMlaCookieChange={setMlaCookie}
                onTriggerSync={() => coordinator.triggerSync('user')}
                onCancelSync={() => coordinator.cancelSync()}
                onImportRawText={handleImportRawText}
                onManualQuickLog={handleManualQuickLog}
                onLoadSampleData={handleLoadSampleData}
                onClearAllData={handleClearAllData}
                isInstalledPwa={isInstalledPwa}
                canNativeInstall={deferredInstallPrompt !== null}
                onTriggerNativeInstall={handleTriggerNativeInstall}
              />
            )}
          </>
        )}
      </main>

      <nav className="app-tabbar" aria-label="Primary navigation">
        <div className="app-tabbar-inner">
          {(
            [
              ['pantry', 'Pantry'],
              ['shop', 'Shop'],
              ['receipts', 'Receipts'],
              ['sync', 'Settings'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="tab-btn"
              aria-current={activeTab === id ? 'page' : undefined}
              data-testid={`tab-${id}`}
              onClick={() => setActiveTab(id)}
            >
              <span>{label}</span>
            </button>
          ))}
        </div>
      </nav>

      {selectedProduct && (
        <ProductDetailSheet
          product={selectedProduct}
          allForecasts={forecasts}
          aliases={aliases}
          matchedOffers={offerMatches.matchesByProductKey.get(selectedProduct.productKey) ?? []}
          onClose={closeOverlay}
          onMarkOutNow={handleMarkOutNow}
          onRestockToday={handleRestockToday}
          onSetManualRemaining={handleSetManualRemaining}
          onTogglePin={(key, pinned) => handleUpdateProduct(key, { pinned })}
          onToggleIgnore={(key, ignored) => handleUpdateProduct(key, { ignored })}
          onSetExcludeFromClustering={handleSetExcludeFromClustering}
          onMergeAlias={handleMergeAlias}
          onRemoveAlias={handleRemoveAlias}
        />
      )}

      {selectedReceipt && (
        <ReceiptDetailSheet
          receipt={selectedReceipt}
          onClose={closeOverlay}
          onSaveNotes={handleSaveReceiptNotes}
          onDeleteReceipt={handleDeleteReceipt}
        />
      )}
    </div>
  );
}

export default App;
