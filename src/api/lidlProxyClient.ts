/**
 * Lidl GCP Cloud Function Proxy Client (ADR-01).
 *
 * Invariants:
 * - Resolves runtime `window.__RECEIPT_MONITOR_PROXY_URL__` BEFORE
 *   `import.meta.env.VITE_LIDL_PROXY_URL` so CI builds with production env vars
 *   never leak live traffic into E2E tests.
 * - Routes 100% of HTTP calls through `fetchWithTimeout` (zero un-timeouted calls).
 */

import { OBFUSCATED_PROXY_KEY } from 'virtual:proxy-key';
import type { LidlSyncMode, Receipt } from '../types/models';
import {
  DEFAULT_AUTH_FETCH_TIMEOUT_MS,
  DEFAULT_METADATA_FETCH_TIMEOUT_MS,
  fetchWithTimeout,
} from '../utils/fetchWithTimeout';
import { decodeObfuscatedKey } from '../utils/keyObfuscation';
import { parseLidlMlaTicket, parseLidlPlusTicket } from '../domain/receiptParser';
import { loadSavedProxyAccessKey, loadSavedProxyUrl } from '../storage/prefs';

declare global {
  interface Window {
    __RECEIPT_MONITOR_PROXY_URL__?: string;
    __RECEIPT_MONITOR_PROXY_KEY__?: string;
  }
}

export function resolveProxyBaseUrl(explicitUrl?: string): string {
  if (explicitUrl !== undefined && explicitUrl.trim()) {
    return explicitUrl.trim().replace(/\/+$/, '');
  }
  const saved = loadSavedProxyUrl();
  if (saved) return saved.replace(/\/+$/, '');

  if (typeof window !== 'undefined' && window.__RECEIPT_MONITOR_PROXY_URL__ !== undefined) {
    return window.__RECEIPT_MONITOR_PROXY_URL__.trim().replace(/\/+$/, '');
  }

  const envUrl =
    typeof import.meta !== 'undefined' &&
    import.meta.env &&
    typeof import.meta.env.VITE_LIDL_PROXY_URL === 'string'
      ? import.meta.env.VITE_LIDL_PROXY_URL.trim()
      : '';
  return envUrl.replace(/\/+$/, '');
}

export function hasBundledProxyAccessKey(): boolean {
  if (typeof window !== 'undefined' && window.__RECEIPT_MONITOR_PROXY_KEY__ !== undefined) {
    return window.__RECEIPT_MONITOR_PROXY_KEY__.trim().length > 0;
  }
  return decodeObfuscatedKey(OBFUSCATED_PROXY_KEY).length > 0;
}

export function resolveProxyAccessKey(explicitKey?: string): string {
  if (explicitKey !== undefined && explicitKey.trim()) {
    return explicitKey.trim();
  }
  const saved = loadSavedProxyAccessKey();
  if (saved) return saved;

  if (typeof window !== 'undefined' && window.__RECEIPT_MONITOR_PROXY_KEY__ !== undefined) {
    return window.__RECEIPT_MONITOR_PROXY_KEY__.trim();
  }
  return decodeObfuscatedKey(OBFUSCATED_PROXY_KEY);
}

export interface ProxySyncBatchRequest {
  proxyUrl: string;
  proxyAccessKey?: string;
  mode: LidlSyncMode;
  country: string;
  languageCode: string;
  refreshToken?: string;
  cookie?: string;
  knownIds: string[];
  page: number;
  maxPagesPerBatch?: number;
  signal?: AbortSignal;
}

export interface ProxySyncBatchResponse {
  receipts: Receipt[];
  nativeOnlyCount: number;
  hasMore: boolean;
  nextPage: number | null;
  totalCount: number;
  rotatedRefreshToken?: string;
  diagnostics: string[];
}

export async function fetchProxySyncBatch(
  req: ProxySyncBatchRequest,
  now: number = Date.now(),
): Promise<ProxySyncBatchResponse> {
  const baseUrl = resolveProxyBaseUrl(req.proxyUrl);
  if (!baseUrl) {
    throw new Error('Configure a GCP Cloud Function proxy URL before syncing.');
  }

  const accessKey = resolveProxyAccessKey(req.proxyAccessKey);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (accessKey) {
    headers['X-Proxy-Access-Key'] = accessKey;
  }

  const endpoint = `${baseUrl}/sync`;
  const res = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        mode: req.mode,
        country: req.country,
        languageCode: req.languageCode,
        refreshToken: req.mode === 'lidl_plus' ? req.refreshToken : undefined,
        cookie: req.mode === 'mla_cookie' ? req.cookie : undefined,
        knownIds: req.knownIds,
        page: req.page,
        maxPages: req.maxPagesPerBatch ?? 1,
      }),
      signal: req.signal,
    },
    { timeoutMs: DEFAULT_METADATA_FETCH_TIMEOUT_MS, label: 'Lidl proxy sync' },
  );

  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const errBody = (await res.json()) as { error?: string; message?: string };
      detail = errBody.error || errBody.message || detail;
    } catch {
      // Ignore non-JSON error body
    }
    throw new Error(`Lidl proxy error (${res.status}): ${detail}`);
  }

  const data = (await res.json()) as {
    tickets?: Array<Record<string, unknown>>;
    mlaItems?: Array<{ summary: Record<string, unknown>; detail?: Record<string, unknown> }>;
    nativeOnlyCount?: number;
    hasMore?: boolean;
    nextPage?: number | null;
    totalCount?: number;
    refreshToken?: string;
    diagnostics?: string[];
  };

  const receipts: Receipt[] = [];
  if (Array.isArray(data.tickets)) {
    for (const rawTicket of data.tickets) {
      receipts.push(
        parseLidlPlusTicket(
          rawTicket,
          req.mode === 'lidl_plus' ? 'lidl_plus_api' : 'lidl_mla_web',
          now,
        ),
      );
    }
  }
  if (Array.isArray(data.mlaItems)) {
    for (const entry of data.mlaItems) {
      if (entry && typeof entry.summary === 'object' && entry.summary !== null) {
        receipts.push(parseLidlMlaTicket(entry.summary, entry.detail, now));
      }
    }
  }

  const nativeOnlyCount =
    typeof data.nativeOnlyCount === 'number'
      ? data.nativeOnlyCount
      : receipts.filter((r) => r.isNativeOnlySummary).length;

  return {
    receipts,
    nativeOnlyCount,
    hasMore: Boolean(data.hasMore),
    nextPage: typeof data.nextPage === 'number' ? data.nextPage : null,
    totalCount: typeof data.totalCount === 'number' ? data.totalCount : receipts.length,
    rotatedRefreshToken:
      typeof data.refreshToken === 'string' && data.refreshToken.trim()
        ? data.refreshToken.trim()
        : undefined,
    diagnostics: Array.isArray(data.diagnostics) ? data.diagnostics : [],
  };
}

export interface PkceExchangeResult {
  refreshToken: string;
  expiresIn?: number;
}

/**
 * Extracts `code` from either a raw code string or a full `com.lidlplus.app://callback?code=...` URL.
 */
export function extractOAuthCode(callbackInput: string): string {
  const trimmed = callbackInput.trim();
  if (!trimmed) return '';
  const codeParamMatch = trimmed.match(/[?&]code=([^&\s]+)/i);
  if (codeParamMatch) {
    return decodeURIComponent(codeParamMatch[1]);
  }
  return trimmed;
}

export async function exchangePkceCodeWithProxy(
  proxyUrl: string,
  callbackInput: string,
  codeVerifier: string,
  signal?: AbortSignal,
  proxyAccessKey?: string,
): Promise<PkceExchangeResult> {
  const baseUrl = resolveProxyBaseUrl(proxyUrl);
  if (!baseUrl) {
    throw new Error('Configure a GCP Cloud Function proxy URL first.');
  }
  const code = extractOAuthCode(callbackInput);
  if (!code) {
    throw new Error('Paste the com.lidlplus.app://callback?code=... URL or authorization code.');
  }

  const accessKey = resolveProxyAccessKey(proxyAccessKey);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (accessKey) {
    headers['X-Proxy-Access-Key'] = accessKey;
  }

  const res = await fetchWithTimeout(
    `${baseUrl}/oauth/exchange`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ code, codeVerifier }),
      signal,
    },
    { timeoutMs: DEFAULT_AUTH_FETCH_TIMEOUT_MS, label: 'Lidl OAuth exchange' },
  );

  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const errBody = (await res.json()) as { error?: string };
      detail = errBody.error || detail;
    } catch {
      // Ignore parse error
    }
    throw new Error(`OAuth code exchange failed: ${detail}`);
  }

  const body = (await res.json()) as { refresh_token?: string; refreshToken?: string; expires_in?: number };
  const refreshToken = (body.refreshToken ?? body.refresh_token ?? '').trim();
  if (!refreshToken) {
    throw new Error('OAuth exchange succeeded but no refresh_token was returned.');
  }
  return { refreshToken, expiresIn: body.expires_in };
}

export type LidlHeadlessAuthResult =
  | { status: 'authenticated'; refreshToken: string; expiresIn?: number }
  | {
      status: 'mfa_required';
      mfaSession: string;
      channel?: string;
      obfuscatedTarget?: string;
      message: string;
    }
  | { status: 'captcha_blocked'; error: string }
  | { status: 'invalid_credentials'; error: string }
  | { status: 'invalid_mfa_code'; error: string }
  | { status: 'error'; error: string };

async function parseHeadlessAuthResponse(res: Response): Promise<LidlHeadlessAuthResult> {
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    // Non-JSON response
  }

  const status = typeof body.status === 'string' ? body.status : '';
  const errorText = typeof body.error === 'string' ? body.error : `HTTP ${res.status}`;

  if (res.ok && status === 'authenticated' && typeof body.refreshToken === 'string' && body.refreshToken.trim()) {
    return {
      status: 'authenticated',
      refreshToken: body.refreshToken.trim(),
      expiresIn: typeof body.expiresIn === 'number' ? body.expiresIn : undefined,
    };
  }

  if (res.ok && status === 'mfa_required' && typeof body.mfaSession === 'string' && body.mfaSession.trim()) {
    return {
      status: 'mfa_required',
      mfaSession: body.mfaSession.trim(),
      channel: typeof body.channel === 'string' ? body.channel : undefined,
      obfuscatedTarget: typeof body.obfuscatedTarget === 'string' ? body.obfuscatedTarget : undefined,
      message:
        typeof body.message === 'string' && body.message
          ? body.message
          : 'Enter the 6-digit verification code Lidl sent to your phone or email.',
    };
  }

  if (status === 'captcha_blocked' || res.status === 422) {
    return {
      status: 'captcha_blocked',
      error: errorText,
    };
  }

  if (status === 'invalid_credentials') {
    return {
      status: 'invalid_credentials',
      error: errorText,
    };
  }

  if (status === 'invalid_mfa_code') {
    return {
      status: 'invalid_mfa_code',
      error: errorText,
    };
  }

  return {
    status: 'error',
    error: errorText,
  };
}

export async function loginLidlWithProxy(req: {
  proxyUrl: string;
  proxyAccessKey?: string;
  email: string;
  password: string;
  country: string;
  languageCode?: string;
  signal?: AbortSignal;
}): Promise<LidlHeadlessAuthResult> {
  const baseUrl = resolveProxyBaseUrl(req.proxyUrl);
  if (!baseUrl) {
    return {
      status: 'error',
      error: 'Sync service URL is not configured. Open Advanced Settings to set it.',
    };
  }

  const accessKey = resolveProxyAccessKey(req.proxyAccessKey);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (accessKey) {
    headers['X-Proxy-Access-Key'] = accessKey;
  }

  const res = await fetchWithTimeout(
    `${baseUrl}/auth/login`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        email: req.email.trim(),
        password: req.password,
        country: req.country,
        languageCode: req.languageCode ?? `${req.country.toLowerCase()}-${req.country}`,
      }),
      signal: req.signal,
    },
    { timeoutMs: DEFAULT_AUTH_FETCH_TIMEOUT_MS, label: 'Lidl Plus sign-in' },
  );

  return parseHeadlessAuthResponse(res);
}

export async function submitLidlMfaWithProxy(req: {
  proxyUrl: string;
  proxyAccessKey?: string;
  mfaSession: string;
  verificationCode: string;
  signal?: AbortSignal;
}): Promise<LidlHeadlessAuthResult> {
  const baseUrl = resolveProxyBaseUrl(req.proxyUrl);
  if (!baseUrl) {
    return {
      status: 'error',
      error: 'Sync service URL is not configured. Open Advanced Settings to set it.',
    };
  }

  const accessKey = resolveProxyAccessKey(req.proxyAccessKey);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (accessKey) {
    headers['X-Proxy-Access-Key'] = accessKey;
  }

  const res = await fetchWithTimeout(
    `${baseUrl}/auth/mfa`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        mfaSession: req.mfaSession,
        verificationCode: req.verificationCode.trim(),
      }),
      signal: req.signal,
    },
    { timeoutMs: DEFAULT_AUTH_FETCH_TIMEOUT_MS, label: 'Lidl Plus verification' },
  );

  return parseHeadlessAuthResponse(res);
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Generates an OAuth2 PKCE S256 authorization URL for `LidlPlusNativeClient`
 * (`accounts.lidl.com/connect/authorize`) so the user can sign in interactively
 * with full reCAPTCHA/MFA support and paste the resulting callback URL into the proxy exchanger.
 */
export async function generateLidlPlusPkceSession(
  country: string = 'RO',
  language: string = 'ro-RO',
): Promise<{ authUrl: string; codeVerifier: string }> {
  const randomBytes = new Uint8Array(32);
  crypto.getRandomValues(randomBytes);
  const codeVerifier = base64UrlEncode(randomBytes);

  const encoded = new TextEncoder().encode(codeVerifier);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoded));
  const codeChallenge = base64UrlEncode(digest);

  const params = new URLSearchParams({
    client_id: 'LidlPlusNativeClient',
    response_type: 'code',
    scope: 'openid profile offline_access lpprofile lpapis',
    redirect_uri: 'com.lidlplus.app://callback',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    country_code: country.toUpperCase(),
    language,
  });

  return {
    authUrl: `https://accounts.lidl.com/connect/authorize?${params.toString()}`,
    codeVerifier,
  };
}
