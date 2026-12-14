/**
 * Deployable Google Cloud Function (2nd Gen / Node 22) Stateless CORS Proxy
 * for Lidl Plus Mobile API (`tickets.lidlplus.com`) & Lidl RO MLA Web API
 * (`www.lidl.ro/mre/api/v1/tickets`).
 *
 * Zero server-side credential persistence: refresh tokens and session cookies
 * are accepted strictly per-request over HTTPS POST body and never logged or written to disk.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { handleLidlHeadlessLogin, handleLidlHeadlessMfa } from './authFlow.js';
import {
  executeWithRetryAndHysteresis,
  HysteresisCircuitBreaker,
  parseJsonBodySafe,
  resolveRetryPolicy,
  type HysteresisConfig,
  type RetryPolicyConfig,
} from './retryPolicy.js';
import {
  classifyProductsWithVertexAi,
  validateClassifyInputs,
} from './vertexClassifier.js';
import { fetchLidlActiveOffers } from './lidlOffers.js';

export interface ProxyHttpRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}

export interface ProxyHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

export interface ProxyFetchFn {
  (url: string, init?: RequestInit): Promise<Response>;
}

export interface HandlerConfig {
  allowedOrigins?: string[];
  accessKey?: string;
  timeoutMs?: number;
  fetchImpl?: ProxyFetchFn;
  vertexAi?: {
    projectId?: string;
    location?: string;
    model?: string;
    getAccessToken?: () => Promise<string>;
  };
  retryPolicy?: Partial<Omit<RetryPolicyConfig, 'hysteresis'>> & {
    hysteresis?: Partial<HysteresisConfig>;
  };
}

const LIDL_TOKEN_URL = 'https://accounts.lidl.com/connect/token';
const LIDL_NATIVE_BASIC_AUTH = 'Basic TGlkbFBsdXNOYXRpdmVDbGllbnQ6c2VjcmV0';
const LIDL_REDIRECT_URI = 'com.lidlplus.app://callback';

const COUNTRY_DOMAIN_MAP: Record<string, string> = {
  RO: 'https://www.lidl.ro',
  DE: 'https://www.lidl.de',
  GB: 'https://www.lidl.co.uk',
  PL: 'https://www.lidl.pl',
  ES: 'https://www.lidl.es',
  FR: 'https://www.lidl.fr',
  IT: 'https://www.lidl.it',
  NL: 'https://www.lidl.nl',
  BE: 'https://www.lidl.be',
  AT: 'https://www.lidl.at',
  CZ: 'https://www.lidl.cz',
  HU: 'https://www.lidl.hu',
  SK: 'https://www.lidl.sk',
};

function getHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return undefined;
}

function timingSafeSecretEqual(expected: string, provided: string): boolean {
  const a = createHash('sha256').update(expected, 'utf8').digest();
  const b = createHash('sha256').update(provided, 'utf8').digest();
  return timingSafeEqual(a, b);
}

function buildCorsHeaders(
  origin: string | undefined,
  allowedOrigins?: string[],
): Record<string, string> {
  const allowAll = !allowedOrigins || allowedOrigins.length === 0 || allowedOrigins.includes('*');
  let allowOrigin = '*';
  if (!allowAll) {
    allowOrigin = origin && allowedOrigins.includes(origin) ? origin : allowedOrigins[0];
  } else if (origin) {
    allowOrigin = origin;
  }
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, X-Proxy-Access-Key',
    'Access-Control-Max-Age': '3600',
    Vary: 'Origin',
    'Cache-Control': 'no-store',
  };
}

async function boundedFetch(
  fetchImpl: ProxyFetchFn,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function handleProxyRequest(
  req: ProxyHttpRequest,
  config: HandlerConfig = {},
): Promise<ProxyHttpResponse> {
  const origin = getHeader(req.headers, 'origin');
  const cors = buildCorsHeaders(origin, config.allowedOrigins);
  const timeoutMs = config.timeoutMs ?? 20_000;
  const fetchImpl = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const retryPolicy = resolveRetryPolicy(config.retryPolicy);
  const expectedKey = (config.accessKey ?? '').trim();

  if (req.method.toUpperCase() === 'OPTIONS') {
    return { status: 204, headers: cors, body: '' };
  }

  const normalizedPath = (req.path || '/').replace(/\/+$/, '') || '/';

  if (req.method.toUpperCase() === 'GET' && (normalizedPath === '/' || normalizedPath === '/health')) {
    return {
      status: 200,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        ok: true,
        service: 'receipt-monitor-lidl-proxy',
        modes: ['lidl_plus', 'mla_cookie'],
        authRequired: expectedKey.length > 0,
        supportsHeadlessLogin: true,
        supportsAiClassify: true,
        supportsOffers: true,
      },
    };
  }

  if (req.method.toUpperCase() !== 'POST') {
    return {
      status: 405,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        error:
          'Method not allowed. Use POST /sync, /offers, /classify, /auth/login, /auth/mfa, or /oauth/exchange.',
      },
    };
  }

  if (expectedKey.length > 0) {
    const providedKey = (getHeader(req.headers, 'x-proxy-access-key') ?? '').trim();
    if (!providedKey || !timingSafeSecretEqual(expectedKey, providedKey)) {
      return {
        status: 401,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: { error: 'Unauthorized: invalid or missing X-Proxy-Access-Key header.' },
      };
    }
  }

  const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<
    string,
    unknown
  >;

  // Endpoint 0-Offers: Active weekly store offers + optional personal Lidl Plus coupons
  if (normalizedPath.endsWith('/offers')) {
    const country =
      typeof body.country === 'string' && /^[A-Za-z]{2}$/.test(body.country.trim())
        ? body.country.trim().toUpperCase()
        : 'RO';
    const languageCode =
      typeof body.languageCode === 'string' && body.languageCode.trim()
        ? body.languageCode.trim()
        : `${country.toLowerCase()}-${country}`;
    const storeKey = typeof body.storeKey === 'string' ? body.storeKey.trim() : undefined;
    const refreshToken =
      typeof body.refreshToken === 'string' ? body.refreshToken.trim() : undefined;

    const outcome = await fetchLidlActiveOffers({
      country,
      languageCode,
      storeKey,
      refreshToken,
      timeoutMs,
      retryPolicy,
      fetchImpl,
    });

    if (!outcome.ok) {
      return {
        status: outcome.status,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: { error: outcome.error },
      };
    }

    return {
      status: 200,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        offers: outcome.offers,
        storeKey: outcome.storeKey,
        weeklyOfferCount: outcome.weeklyOfferCount,
        couponCount: outcome.couponCount,
        refreshToken: outcome.rotatedRefreshToken,
        diagnostics: outcome.diagnostics,
        fetchedAt: outcome.fetchedAt,
      },
    };
  }

  // Endpoint 0: Stateless Vertex AI Gemini product categorization & staple grouping (product names only)
  if (normalizedPath.endsWith('/classify')) {
    const validated = validateClassifyInputs(body.items);
    if (!validated.ok) {
      return {
        status: 400,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: { error: validated.error },
      };
    }

    const aiTimeoutMs = Math.max(timeoutMs, 35_000);
    const outcome = await classifyProductsWithVertexAi(validated.items, {
      projectId: config.vertexAi?.projectId,
      location: config.vertexAi?.location,
      model: config.vertexAi?.model,
      getAccessToken: config.vertexAi?.getAccessToken,
      timeoutMs: aiTimeoutMs,
      retryPolicy,
      fetchImpl,
    });

    if (!outcome.ok) {
      return {
        status: outcome.status,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: { error: outcome.error },
      };
    }

    return {
      status: 200,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        model: outcome.model,
        location: outcome.location,
        schemaVersion: outcome.schemaVersion,
        items: outcome.results,
      },
    };
  }

  // Endpoint 0A: Headless Lidl Plus Email/Phone + Password Login (stateless, fail-closed on CAPTCHA)
  if (normalizedPath.endsWith('/auth/login')) {
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password) {
      return {
        status: 400,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: { status: 'error', error: 'Enter both your Lidl Plus email/phone and password.' },
      };
    }
    const country =
      typeof body.country === 'string' && /^[A-Za-z]{2}$/.test(body.country.trim())
        ? body.country.trim().toUpperCase()
        : 'RO';
    const languageCode =
      typeof body.languageCode === 'string' && body.languageCode.trim()
        ? body.languageCode.trim()
        : `${country.toLowerCase()}-${country}`;

    return handleLidlHeadlessLogin(fetchImpl, cors, {
      email,
      password,
      country,
      languageCode,
      timeoutMs,
    });
  }

  // Endpoint 0B: Headless Lidl Plus 2-Step Verification (stateless via ephemeral mfaSession)
  if (normalizedPath.endsWith('/auth/mfa')) {
    const mfaSession = typeof body.mfaSession === 'string' ? body.mfaSession.trim() : '';
    const verificationCode =
      typeof body.verificationCode === 'string' ? body.verificationCode.trim() : '';
    if (!mfaSession || !verificationCode) {
      return {
        status: 400,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: { status: 'error', error: 'Missing verification session or code.' },
      };
    }
    return handleLidlHeadlessMfa(fetchImpl, cors, {
      mfaSession,
      verificationCode,
      timeoutMs,
    });
  }

  // Endpoint 1: Exchange Lidl Plus PKCE authorization code for 30-day refresh_token
  if (normalizedPath.endsWith('/oauth/exchange')) {
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const codeVerifier = typeof body.codeVerifier === 'string' ? body.codeVerifier.trim() : '';
    if (!code || !codeVerifier) {
      return {
        status: 400,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: { error: 'Missing required fields: code and codeVerifier.' },
      };
    }

    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: LIDL_REDIRECT_URI,
      code_verifier: codeVerifier,
    });

    const breaker = new HysteresisCircuitBreaker(retryPolicy.hysteresis);
    const tokenOutcome = await executeWithRetryAndHysteresis(
      () =>
        boundedFetch(
          fetchImpl,
          LIDL_TOKEN_URL,
          {
            method: 'POST',
            headers: {
              Authorization: LIDL_NATIVE_BASIC_AUTH,
              'Content-Type': 'application/x-www-form-urlencoded',
              Accept: 'application/json',
              'User-Agent': 'LidlPlus/17.0.5 Android okhttp/4.12.0',
            },
            body: form.toString(),
          },
          timeoutMs,
        ),
      breaker,
      retryPolicy,
      'Lidl OAuth token exchange',
    );

    if (!tokenOutcome.ok) {
      return {
        status: tokenOutcome.retryable ? 503 : 502,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: { error: tokenOutcome.error },
      };
    }

    const parsedToken = await parseJsonBodySafe<{
      refresh_token?: string;
      expires_in?: number;
    }>(tokenOutcome.response, 'Lidl OAuth token exchange');
    if (!parsedToken.ok) {
      return {
        status: 502,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: { error: parsedToken.error },
      };
    }

    return {
      status: 200,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        refreshToken: parsedToken.data.refresh_token ?? '',
        expires_in: parsedToken.data.expires_in,
      },
    };
  }

  // Endpoint 2: Incremental Receipt Sync (`lidl_plus` or `mla_cookie`)
  if (normalizedPath.endsWith('/sync') || normalizedPath === '/') {
    const mode = body.mode === 'mla_cookie' ? 'mla_cookie' : 'lidl_plus';
    const country =
      typeof body.country === 'string' && /^[A-Za-z]{2}$/.test(body.country.trim())
        ? body.country.trim().toUpperCase()
        : 'RO';
    const languageCode =
      typeof body.languageCode === 'string' && body.languageCode.trim()
        ? body.languageCode.trim()
        : 'ro-RO';
    const page = typeof body.page === 'number' && body.page >= 1 ? Math.floor(body.page) : 1;
    const knownIds = new Set<string>(
      Array.isArray(body.knownIds)
        ? body.knownIds.filter((x): x is string => typeof x === 'string')
        : [],
    );

    if (mode === 'lidl_plus') {
      const refreshToken = typeof body.refreshToken === 'string' ? body.refreshToken.trim() : '';
      if (!refreshToken) {
        return {
          status: 400,
          headers: { ...cors, 'Content-Type': 'application/json' },
          body: { error: 'Missing refreshToken for lidl_plus sync mode.' },
        };
      }
      return handleLidlPlusSync(
        fetchImpl,
        cors,
        { country, languageCode, refreshToken, page, knownIds, timeoutMs, retryPolicy },
      );
    }

    const cookie = typeof body.cookie === 'string' ? body.cookie.trim() : '';
    if (!cookie) {
      return {
        status: 400,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: { error: 'Missing cookie header for mla_cookie sync mode.' },
      };
    }
    return handleMlaCookieSync(
      fetchImpl,
      cors,
      { country, languageCode, cookie, page, knownIds, timeoutMs, retryPolicy },
    );
  }

  return {
    status: 404,
    headers: { ...cors, 'Content-Type': 'application/json' },
    body: { error: `Unknown endpoint: ${normalizedPath}` },
  };
}

async function handleLidlPlusSync(
  fetchImpl: ProxyFetchFn,
  cors: Record<string, string>,
  opts: {
    country: string;
    languageCode: string;
    refreshToken: string;
    page: number;
    knownIds: Set<string>;
    timeoutMs: number;
    retryPolicy: RetryPolicyConfig;
  },
): Promise<ProxyHttpResponse> {
  const breaker = new HysteresisCircuitBreaker(opts.retryPolicy.hysteresis);

  // Step 1: Exchange refresh_token for short-lived access_token (with retry + backoff on 5xx/429)
  const tokenOutcome = await executeWithRetryAndHysteresis(
    () =>
      boundedFetch(
        fetchImpl,
        LIDL_TOKEN_URL,
        {
          method: 'POST',
          headers: {
            Authorization: LIDL_NATIVE_BASIC_AUTH,
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
            'User-Agent': 'LidlPlus/17.0.5 Android okhttp/4.12.0',
          },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: opts.refreshToken,
          }).toString(),
        },
        opts.timeoutMs,
      ),
    breaker,
    opts.retryPolicy,
    'Lidl Plus token refresh',
  );

  if (!tokenOutcome.ok) {
    const httpStatus = tokenOutcome.response?.status;
    const isAuthRejection = httpStatus === 400 || httpStatus === 401 || httpStatus === 403;
    let status = 502;
    if (isAuthRejection) {
      status = 401;
    } else if (tokenOutcome.retryable) {
      status = 503;
    }
    return {
      status,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        error: isAuthRejection
          ? `${tokenOutcome.error}. Re-authenticate via PKCE login.`
          : tokenOutcome.error,
      },
    };
  }

  const parsedToken = await parseJsonBodySafe<{
    access_token?: string;
    refresh_token?: string;
  }>(tokenOutcome.response, 'Lidl Plus token refresh');
  if (!parsedToken.ok) {
    return {
      status: 502,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: { error: parsedToken.error },
    };
  }

  const accessToken = parsedToken.data.access_token;
  if (!accessToken) {
    return {
      status: 502,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: { error: 'Lidl token endpoint did not return an access_token.' },
    };
  }

  // tickets.lidlplus.com validates LanguageCode length <= 2 chars (e.g. "ro", not "ro-RO")
  const shortLanguageCode =
    opts.languageCode.split(/[-_]/)[0].trim().toLowerCase().slice(0, 2) || 'en';

  const apiHeaders: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    Country: opts.country,
    'Accept-Language': shortLanguageCode,
    'App-Version': '17.0.5',
    'Operating-System': 'Android',
    App: 'com.lidlplus.app',
    Accept: 'application/json',
    'User-Agent': 'LidlPlus/17.0.5 Android okhttp/4.12.0',
  };

  // Step 2: Fetch one page of receipt summaries (with retry + backoff + hysteresis)
  const listUrl = `https://tickets.lidlplus.com/api/v2/${opts.country}/tickets?pageNumber=${opts.page}&onlyFavorite=false`;
  const listOutcome = await executeWithRetryAndHysteresis(
    () => boundedFetch(fetchImpl, listUrl, { method: 'GET', headers: apiHeaders }, opts.timeoutMs),
    breaker,
    opts.retryPolicy,
    'Lidl Plus ticket list',
  );

  if (!listOutcome.ok) {
    return {
      status: listOutcome.retryable ? 503 : 502,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: { error: listOutcome.error },
    };
  }

  const parsedList = await parseJsonBodySafe<{
    tickets?: Array<{ id?: string }>;
    records?: Array<{ id?: string }>;
    items?: Array<{ id?: string }>;
    totalCount?: number;
    size?: number;
  }>(listOutcome.response, 'Lidl Plus ticket list');
  if (!parsedList.ok) {
    return {
      status: 502,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: { error: parsedList.error },
    };
  }

  const listJson = parsedList.data;
  const records = listJson.tickets ?? listJson.records ?? listJson.items ?? [];
  const totalCount = listJson.totalCount ?? records.length;

  // Step 3: Fetch itemized details ONLY for unknown ticket IDs with retry + backoff + hysteresis
  const tickets: Array<Record<string, unknown>> = [];
  const failedDetails: Array<{ id: string; reason: string; circuitOpen: boolean }> = [];
  let hitKnown = false;
  const unknownRecords: Array<{ id: string; rec: Record<string, unknown> }> = [];

  for (const rec of records) {
    const id = rec.id;
    if (!id) continue;
    if (opts.knownIds.has(id) || opts.knownIds.has(`lidl-${id}`)) {
      hitKnown = true;
      continue;
    }
    unknownRecords.push({ id, rec: rec as Record<string, unknown> });
  }

  const hasReceiptContent = (obj: Record<string, unknown> | null | undefined): boolean => {
    if (!obj || typeof obj !== 'object') return false;
    const nested =
      typeof obj.ticket === 'object' && obj.ticket !== null
        ? (obj.ticket as Record<string, unknown>)
        : null;
    const candidates = nested ? [obj, nested] : [obj];
    for (const c of candidates) {
      for (const key of ['itemsLine', 'items', 'lines', 'articles', 'products', 'ticketLines']) {
        const val = c[key];
        if (Array.isArray(val) && val.length > 0) return true;
      }
      for (const htmlKey of ['htmlPrintedReceipt', 'html', 'printedReceipt']) {
        const val = c[htmlKey];
        if (typeof val === 'string' && val.trim().length > 0) return true;
      }
    }
    return false;
  };

  const schemaDiagnostics: string[] = [];

  const fetchSingleDetail = async (
    id: string,
    rec: Record<string, unknown>,
  ): Promise<
    | { ok: true; ticket: Record<string, unknown> }
    | { ok: false; id: string; reason: string; circuitOpen: boolean }
  > => {
    const encodedId = encodeURIComponent(id);
    const v3Url = `https://tickets.lidlplus.com/api/v3/${opts.country}/tickets/${encodedId}`;
    const v2Url = `https://tickets.lidlplus.com/api/v2/${opts.country}/tickets/${encodedId}`;

    // Try v3 first (live-verified 200 OK with structured itemsLine[] on RO 2023–2026 receipts,
    // while v2 returns HTTP 400), then fall back to v2 if v3 fails OR returns no items/HTML.
    let bestData: Record<string, unknown> | null = null;
    let lastError = '';
    let lastCircuitOpen = false;
    let v3Status: number | string = 'none';
    let v2Status: number | string = 'skipped';

    const v3Outcome = await executeWithRetryAndHysteresis(
      () => boundedFetch(fetchImpl, v3Url, { method: 'GET', headers: apiHeaders }, opts.timeoutMs),
      breaker,
      opts.retryPolicy,
      `Lidl ticket v3 (${id})`,
    );

    if (v3Outcome.ok) {
      v3Status = v3Outcome.response.status;
      const parsedV3 = await parseJsonBodySafe<Record<string, unknown>>(
        v3Outcome.response,
        `Lidl ticket v3 (${id})`,
      );
      if (parsedV3.ok) {
        bestData = parsedV3.data;
        if (hasReceiptContent(bestData)) {
          return { ok: true, ticket: { ...rec, ...bestData, id } };
        }
      } else {
        lastError = parsedV3.error;
      }
    } else {
      v3Status = v3Outcome.response?.status ?? 'err';
      lastError = v3Outcome.error;
      lastCircuitOpen = v3Outcome.circuitOpen;
      if (v3Outcome.circuitOpen) {
        return { ok: false, id, reason: lastError, circuitOpen: true };
      }
    }

    const v2Outcome = await executeWithRetryAndHysteresis(
      () => boundedFetch(fetchImpl, v2Url, { method: 'GET', headers: apiHeaders }, opts.timeoutMs),
      breaker,
      opts.retryPolicy,
      `Lidl ticket v2 (${id})`,
    );

    if (v2Outcome.ok) {
      v2Status = v2Outcome.response.status;
      const parsedV2 = await parseJsonBodySafe<Record<string, unknown>>(
        v2Outcome.response,
        `Lidl ticket v2 (${id})`,
      );
      if (parsedV2.ok) {
        if (hasReceiptContent(parsedV2.data) || !bestData) {
          bestData = parsedV2.data;
        }
      } else {
        lastError = parsedV2.error;
      }
    } else {
      v2Status = v2Outcome.response?.status ?? 'err';
      if (!bestData) {
        lastError = v2Outcome.error;
        lastCircuitOpen = v2Outcome.circuitOpen;
      }
    }

    if (bestData) {
      if (!hasReceiptContent(bestData) && schemaDiagnostics.length === 0) {
        const keys = Object.keys(bestData).slice(0, 15).join(', ');
        schemaDiagnostics.push(
          `Lidl ${opts.country} ticket detail (v3=${v3Status}, v2=${v2Status}) returned keys [${keys}] without itemsLine or htmlPrintedReceipt.`,
        );
      }
      return { ok: true, ticket: { ...rec, ...bestData, id } };
    }

    return {
      ok: false,
      id,
      reason: lastError || `Lidl ticket detail failed (v3=${v3Status}, v2=${v2Status})`,
      circuitOpen: lastCircuitOpen,
    };
  };

  // Adaptive concurrency with hysteresis: 5 when closed, 1 probe at a time when half_open
  let idx = 0;
  while (idx < unknownRecords.length) {
    const circuitState = breaker.getState(opts.retryPolicy.nowImpl());
    if (circuitState === 'open') {
      // Wait one cooldown window to transition to half_open probe; if still failing, stop cleanly
      if (opts.retryPolicy.hysteresis.cooldownMs > 0) {
        await opts.retryPolicy.sleepImpl(opts.retryPolicy.hysteresis.cooldownMs);
      }
      if (!breaker.canExecute(opts.retryPolicy.nowImpl())) {
        for (let k = idx; k < unknownRecords.length; k += 1) {
          failedDetails.push({
            id: unknownRecords[k].id,
            reason: 'Paused by circuit breaker after repeated Lidl upstream failures.',
            circuitOpen: true,
          });
        }
        break;
      }
    }

    const activeState = breaker.getState(opts.retryPolicy.nowImpl());
    const batchWidth = activeState === 'closed' ? 5 : 1;
    const chunk = unknownRecords.slice(idx, idx + batchWidth);
    idx += chunk.length;

    const results = await Promise.all(chunk.map((item) => fetchSingleDetail(item.id, item.rec)));
    let trippedOpenInChunk = false;
    for (const res of results) {
      if (res.ok) {
        tickets.push(res.ticket);
      } else {
        failedDetails.push({ id: res.id, reason: res.reason, circuitOpen: res.circuitOpen });
        if (res.circuitOpen) {
          trippedOpenInChunk = true;
        }
      }
    }

    // If a half-open probe tripped the circuit back open, halt immediately (hysteresis guard)
    if (trippedOpenInChunk && activeState === 'half_open') {
      for (let k = idx; k < unknownRecords.length; k += 1) {
        failedDetails.push({
          id: unknownRecords[k].id,
          reason: 'Circuit breaker remained open after probe failure.',
          circuitOpen: true,
        });
      }
      break;
    }
  }

  // If every unknown ticket failed to fetch details, surface 503 explicitly instead of silent 0-ticket 200
  if (unknownRecords.length > 0 && tickets.length === 0 && failedDetails.length > 0) {
    return {
      status: 503,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        error: `Failed to fetch receipt details after retries (${failedDetails[0].reason}). Tap Sync Receipts to retry.`,
      },
    };
  }

  const diagnostics: string[] = [...schemaDiagnostics];
  if (failedDetails.length > 0) {
    diagnostics.push(
      `${failedDetails.length} receipt(s) could not be fetched due to temporary Lidl API errors (${failedDetails[0].reason}). Tap Sync Receipts again to retry the remaining receipts.`,
    );
  }

  const pageSize = listJson.size ?? (records.length || 25);
  const hasMore =
    failedDetails.length === 0 && !hitKnown && records.length > 0 && opts.page * pageSize < totalCount;

  return {
    status: 200,
    headers: { ...cors, 'Content-Type': 'application/json' },
    body: {
      tickets,
      nativeOnlyCount: 0,
      totalCount,
      hasMore,
      nextPage: hasMore ? opts.page + 1 : null,
      refreshToken: parsedToken.data.refresh_token ?? opts.refreshToken,
      diagnostics,
      failedDetailCount: failedDetails.length,
      supportsAiClassify: true,
      supportsOffers: true,
    },
  };
}

async function handleMlaCookieSync(
  fetchImpl: ProxyFetchFn,
  cors: Record<string, string>,
  opts: {
    country: string;
    languageCode: string;
    cookie: string;
    page: number;
    knownIds: Set<string>;
    timeoutMs: number;
    retryPolicy: RetryPolicyConfig;
  },
): Promise<ProxyHttpResponse> {
  const breaker = new HysteresisCircuitBreaker(opts.retryPolicy.hysteresis);
  const domain = COUNTRY_DOMAIN_MAP[opts.country] ?? 'https://www.lidl.ro';
  const headers: Record<string, string> = {
    Accept: 'application/json, */*',
    'Accept-Language': opts.languageCode,
    Cookie: opts.cookie,
    Referer: `${domain}/mre/`,
    'User-Agent': 'Mozilla/5.0 (compatible; ReceiptMonitorProxy/1.0)',
  };

  const listUrl = `${domain}/mre/api/v1/tickets?country=${opts.country}&page=${opts.page}`;
  const listOutcome = await executeWithRetryAndHysteresis(
    () => boundedFetch(fetchImpl, listUrl, { method: 'GET', headers }, opts.timeoutMs),
    breaker,
    opts.retryPolicy,
    'Lidl MLA /mre/api/v1/tickets',
  );
  if (!listOutcome.ok) {
    const status = listOutcome.response?.status;
    if (status === 401 || status === 403) {
      return {
        status: 401,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: { error: 'Lidl MLA web session cookie expired. Copy a fresh cookie from lidl.ro/mla/.' },
      };
    }
    return {
      status: listOutcome.retryable ? 503 : 502,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: { error: listOutcome.error },
    };
  }

  const parsedList = await parseJsonBodySafe<{
    items?: Array<Record<string, unknown>>;
    totalCount?: number;
    size?: number;
  }>(listOutcome.response, 'Lidl MLA /mre/api/v1/tickets');
  if (!parsedList.ok) {
    return {
      status: 502,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: { error: parsedList.error },
    };
  }

  const listJson = parsedList.data;
  const items = listJson.items ?? [];
  const totalCount = listJson.totalCount ?? items.length;
  const pageSize = listJson.size ?? 10;

  const mlaItems: Array<{ summary: Record<string, unknown>; detail?: Record<string, unknown> }> = [];
  const detailFailures: string[] = [];
  let nativeOnlyCount = 0;
  let hitKnown = false;

  for (const summary of items) {
    const id = typeof summary.id === 'string' ? summary.id : '';
    if (!id) continue;
    if (opts.knownIds.has(id) || opts.knownIds.has(`lidl-${id}`)) {
      hitKnown = true;
      continue;
    }

    if (summary.isHtml === false) {
      // Verified for Romania (RO): /mre/api/v1/tickets/{id} returns type: 0 (NATIVE) with null HTML.
      nativeOnlyCount += 1;
      mlaItems.push({ summary, detail: { type: 0, ticket: { id: null, htmlPrintedReceipt: null } } });
      continue;
    }

    const detailUrl = `${domain}/mre/api/v1/tickets/${encodeURIComponent(id)}?country=${opts.country}&languageCode=${encodeURIComponent(opts.languageCode)}`;
    const detailOutcome = await executeWithRetryAndHysteresis(
      () => boundedFetch(fetchImpl, detailUrl, { method: 'GET', headers }, opts.timeoutMs),
      breaker,
      opts.retryPolicy,
      `Lidl MLA ticket (${id})`,
    );
    if (!detailOutcome.ok) {
      detailFailures.push(detailOutcome.error);
      if (detailOutcome.circuitOpen) break;
      continue;
    }

    const parsedDetail = await parseJsonBodySafe<Record<string, unknown>>(
      detailOutcome.response,
      `Lidl MLA ticket (${id})`,
    );
    if (!parsedDetail.ok) {
      detailFailures.push(parsedDetail.error);
      continue;
    }

    if (parsedDetail.data.type === 0) nativeOnlyCount += 1;
    mlaItems.push({ summary, detail: parsedDetail.data });
  }

  const diagnostics: string[] = [];
  if (nativeOnlyCount > 0) {
    diagnostics.push(
      `Lidl ${opts.country} web portal (/mre/api/v1/tickets) marks ${nativeOnlyCount} receipt(s) as NATIVE-only (isHtml=false) without line items. Switch to Lidl Plus Mobile Token mode for itemized pantry depletion forecasting.`,
    );
  }
  if (detailFailures.length > 0) {
    diagnostics.push(
      `${detailFailures.length} MLA receipt detail(s) failed after retries (${detailFailures[0]}). Tap Sync Receipts again to retry.`,
    );
  }

  const hasMore =
    detailFailures.length === 0 && !hitKnown && items.length > 0 && opts.page * pageSize < totalCount;
  return {
    status: 200,
    headers: { ...cors, 'Content-Type': 'application/json' },
    body: {
      mlaItems,
      nativeOnlyCount,
      totalCount,
      hasMore,
      nextPage: hasMore ? opts.page + 1 : null,
      diagnostics,
    },
  };
}
