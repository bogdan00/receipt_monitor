/**
 * Synchronous Boot Preferences (`localStorage`).
 *
 * Kept intentionally tiny and synchronous so theme tokens (`data-theme`) and
 * `<meta name="theme-color">` apply BEFORE React's first paint (zero FOUC).
 * Never stores secrets like raw passwords.
 */

import type { AppThemeId, LidlSyncMode } from '../types/models';
import {
  decodeObfuscatedKey,
  encodeObfuscatedKey,
  type ObfuscatedKeyPayload,
} from '../utils/keyObfuscation';

const KEY_THEME = 'receipt_monitor.theme';
const KEY_HORIZON = 'receipt_monitor.horizon_days';
const KEY_INACTIVE_CUTOFF = 'receipt_monitor.inactive_cutoff_days';
const KEY_MAX_CADENCE = 'receipt_monitor.max_cadence_days';
const KEY_SMART_CLUSTERING = 'receipt_monitor.smart_clustering';
const KEY_AI_CATEGORIZATION = 'receipt_monitor.ai_categorization';
const KEY_PROXY_URL = 'receipt_monitor.proxy_url';
const KEY_PROXY_ACCESS_KEY = 'receipt_monitor.proxy_key_obf';
const KEY_LIDL_SESSION = 'receipt_monitor.lidl_session_obf';
const KEY_REMEMBER_SESSION = 'receipt_monitor.remember_session';
const KEY_SYNC_MODE = 'receipt_monitor.sync_mode';
const KEY_COUNTRY = 'receipt_monitor.country';

export const THEME_IDS: readonly AppThemeId[] = ['light', 'pitch-oled'];

export const THEME_META_COLORS: Record<AppThemeId, string> = {
  light: '#f6f8fa',
  'pitch-oled': '#000000',
};

function safeStorageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

export function loadThemePreference(): AppThemeId {
  const raw = safeStorageGet(KEY_THEME);
  // Backward-compatible migration if 'dark' is ever stored
  if (raw === 'dark' || raw === 'pitch-oled') return 'pitch-oled';
  return 'light';
}

export function saveThemePreference(theme: AppThemeId): void {
  safeStorageSet(KEY_THEME, theme);
  applyThemeToDocument(theme);
}

export function applyThemeToDocument(theme: AppThemeId = loadThemePreference()): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-theme', theme);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) {
    meta.content = THEME_META_COLORS[theme];
  }
}

export function loadShoppingHorizonDays(): number {
  const raw = Number(safeStorageGet(KEY_HORIZON));
  if (Number.isFinite(raw) && raw >= 1 && raw <= 14) {
    return Math.round(raw);
  }
  return 5;
}

export function saveShoppingHorizonDays(days: number): number {
  const clamped = Math.max(1, Math.min(14, Math.round(days)));
  safeStorageSet(KEY_HORIZON, String(clamped));
  return clamped;
}

export const DEFAULT_INACTIVE_CUTOFF_PREF_DAYS = 90;

export function clampInactiveCutoffPreference(days: number): number {
  if (!Number.isFinite(days)) return DEFAULT_INACTIVE_CUTOFF_PREF_DAYS;
  const rounded = Math.round(days);
  if (rounded <= 0) return 0;
  return Math.max(14, Math.min(365, rounded));
}

export function loadInactiveCutoffDays(): number {
  const raw = safeStorageGet(KEY_INACTIVE_CUTOFF);
  if (raw === null || raw.trim() === '') return DEFAULT_INACTIVE_CUTOFF_PREF_DAYS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_INACTIVE_CUTOFF_PREF_DAYS;
  return clampInactiveCutoffPreference(parsed);
}

export function saveInactiveCutoffDays(days: number): number {
  const clamped = clampInactiveCutoffPreference(days);
  safeStorageSet(KEY_INACTIVE_CUTOFF, String(clamped));
  return clamped;
}

export const DEFAULT_MAX_CADENCE_PREF_DAYS = 60;

export function clampMaxCadencePreference(days: number): number {
  if (!Number.isFinite(days)) return DEFAULT_MAX_CADENCE_PREF_DAYS;
  const rounded = Math.round(days);
  if (rounded <= 0) return 0;
  return Math.max(7, Math.min(180, rounded));
}

export function loadMaxCadenceDays(): number {
  const raw = safeStorageGet(KEY_MAX_CADENCE);
  if (raw === null || raw.trim() === '') return DEFAULT_MAX_CADENCE_PREF_DAYS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_MAX_CADENCE_PREF_DAYS;
  return clampMaxCadencePreference(parsed);
}

export function saveMaxCadenceDays(days: number): number {
  const clamped = clampMaxCadencePreference(days);
  safeStorageSet(KEY_MAX_CADENCE, String(clamped));
  return clamped;
}

export function loadSmartClusteringEnabled(): boolean {
  const raw = safeStorageGet(KEY_SMART_CLUSTERING);
  return raw !== 'false';
}

export function saveSmartClusteringEnabled(enabled: boolean): boolean {
  safeStorageSet(KEY_SMART_CLUSTERING, enabled ? 'true' : 'false');
  return enabled;
}

export function loadAiCategorizationEnabled(): boolean {
  const raw = safeStorageGet(KEY_AI_CATEGORIZATION);
  return raw !== 'false';
}

export function saveAiCategorizationEnabled(enabled: boolean): boolean {
  safeStorageSet(KEY_AI_CATEGORIZATION, enabled ? 'true' : 'false');
  return enabled;
}

export function loadSavedProxyUrl(): string {
  return (safeStorageGet(KEY_PROXY_URL) ?? '').trim();
}

export function saveProxyUrl(url: string): void {
  safeStorageSet(KEY_PROXY_URL, url.trim());
}

export function loadSyncMode(): LidlSyncMode {
  return safeStorageGet(KEY_SYNC_MODE) === 'mla_cookie' ? 'mla_cookie' : 'lidl_plus';
}

export function saveSyncMode(mode: LidlSyncMode): void {
  safeStorageSet(KEY_SYNC_MODE, mode);
}

export function loadCountryCode(): string {
  const raw = (safeStorageGet(KEY_COUNTRY) ?? 'RO').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(raw) ? raw : 'RO';
}

export function saveCountryCode(code: string): void {
  const clean = code.trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(clean)) {
    safeStorageSet(KEY_COUNTRY, clean);
  }
}

export function loadSavedProxyAccessKey(): string {
  const raw = safeStorageGet(KEY_PROXY_ACCESS_KEY);
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw) as ObfuscatedKeyPayload;
    return decodeObfuscatedKey(parsed);
  } catch {
    return '';
  }
}

export function saveProxyAccessKey(key: string): void {
  const clean = key.trim();
  if (!clean) {
    try {
      window.localStorage.removeItem(KEY_PROXY_ACCESS_KEY);
    } catch {
      // Ignore storage restrictions
    }
    return;
  }
  const encoded = encodeObfuscatedKey(clean);
  safeStorageSet(KEY_PROXY_ACCESS_KEY, JSON.stringify(encoded));
}

export function loadRememberSessionPref(): boolean {
  const raw = safeStorageGet(KEY_REMEMBER_SESSION);
  return raw !== 'false';
}

export function saveRememberSessionPref(remember: boolean): void {
  safeStorageSet(KEY_REMEMBER_SESSION, remember ? 'true' : 'false');
  if (!remember) {
    clearSavedRefreshToken();
  }
}

export function loadSavedRefreshToken(): string {
  const raw = safeStorageGet(KEY_LIDL_SESSION);
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw) as ObfuscatedKeyPayload;
    return decodeObfuscatedKey(parsed);
  } catch {
    return '';
  }
}

export function saveRefreshToken(token: string): void {
  const clean = token.trim();
  if (!clean) {
    clearSavedRefreshToken();
    return;
  }
  const encoded = encodeObfuscatedKey(clean);
  safeStorageSet(KEY_LIDL_SESSION, JSON.stringify(encoded));
}

export function clearSavedRefreshToken(): void {
  try {
    window.localStorage.removeItem(KEY_LIDL_SESSION);
  } catch {
    // Ignore storage restrictions
  }
}

const KEY_CONSUMED_PAIR_FINGERPRINT = 'receipt_monitor.consumed_pair_fp';

export function loadConsumedPairingFingerprint(): string {
  return safeStorageGet(KEY_CONSUMED_PAIR_FINGERPRINT) ?? '';
}

export function saveConsumedPairingFingerprint(rawEncoded: string): void {
  const clean = rawEncoded.trim();
  if (!clean) return;
  safeStorageSet(KEY_CONSUMED_PAIR_FINGERPRINT, clean);
}

export function clearConsumedPairingFingerprint(): void {
  try {
    window.localStorage.removeItem(KEY_CONSUMED_PAIR_FINGERPRINT);
  } catch {
    // Ignore storage restrictions
  }
}
