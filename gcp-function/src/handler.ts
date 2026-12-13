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
      },
    };
  }

  if (req.method.toUpperCase() !== 'POST') {
    return {
      status: 405,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: { error: 'Method not allowed. Use POST /sync, /auth/login, /auth/mfa, or /oauth/exchange.' },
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

    const tokenRes = await boundedFetch(
      fetchImpl,
      LIDL_TOKEN_URL,
      {
        method: 'POST',
        headers: {
          Authorization: LIDL_NATIVE_BASIC_AUTH,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      },
      timeoutMs,
    );

    if (!tokenRes.ok) {
      return {
        status: 502,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: { error: `Lidl OAuth token exchange rejected with HTTP ${tokenRes.status}.` },
      };
    }

    const tokenJson = (await tokenRes.json()) as {
      refresh_token?: string;
      expires_in?: number;
    };
    return {
      status: 200,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        refreshToken: tokenJson.refresh_token ?? '',
        expires_in: tokenJson.expires_in,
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
        { country, languageCode, refreshToken, page, knownIds, timeoutMs },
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
      { country, languageCode, cookie, page, knownIds, timeoutMs },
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
  },
): Promise<ProxyHttpResponse> {
  // Step 1: Exchange refresh_token for short-lived access_token
  const tokenRes = await boundedFetch(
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
  );

  if (!tokenRes.ok) {
    let oauthReason = '';
    try {
      const errJson = (await tokenRes.json()) as { error?: string; error_description?: string };
      oauthReason = errJson.error_description || errJson.error || '';
    } catch {
      // Ignore non-JSON body
    }
    return {
      status: 401,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        error: `Lidl Plus refresh_token rejected (HTTP ${tokenRes.status}${oauthReason ? `: ${oauthReason}` : ''}). Re-authenticate via PKCE login.`,
      },
    };
  }

  const tokenData = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
  };
  const accessToken = tokenData.access_token;
  if (!accessToken) {
    return {
      status: 502,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: { error: 'Lidl token endpoint did not return an access_token.' },
    };
  }

  const apiHeaders: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    Country: opts.country,
    'Accept-Language': opts.languageCode,
    'App-Version': '17.0.5',
    'Operating-System': 'Android',
    App: 'com.lidlplus.app',
    Accept: 'application/json',
    'User-Agent': 'LidlPlus/17.0.5 Android okhttp/4.12.0',
  };

  // Step 2: Fetch one page of receipt summaries
  const listUrl = `https://tickets.lidlplus.com/api/v2/${opts.country}/tickets?pageNumber=${opts.page}&onlyFavorite=false`;
  const listRes = await boundedFetch(fetchImpl, listUrl, { method: 'GET', headers: apiHeaders }, opts.timeoutMs);
  if (!listRes.ok) {
    let snippet = '';
    try {
      snippet = (await listRes.text()).replace(/\s+/g, ' ').trim().slice(0, 140);
    } catch {
      // Ignore body read error
    }
    return {
      status: 502,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: {
        error: `Lidl Plus ticket list returned HTTP ${listRes.status}${snippet ? ` (${snippet})` : ''}.`,
      },
    };
  }

  const listJson = (await listRes.json()) as {
    tickets?: Array<{ id?: string }>;
    records?: Array<{ id?: string }>;
    items?: Array<{ id?: string }>;
    totalCount?: number;
    size?: number;
  };
  const records = listJson.tickets ?? listJson.records ?? listJson.items ?? [];
  const totalCount = listJson.totalCount ?? records.length;

  // Step 3: Fetch itemized details ONLY for unknown ticket IDs (bounded concurrency = 5)
  const tickets: Array<Record<string, unknown>> = [];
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

  const fetchSingleDetail = async (id: string, rec: Record<string, unknown>) => {
    try {
      const encodedId = encodeURIComponent(id);
      const v3Url = `https://tickets.lidlplus.com/api/v3/${opts.country}/tickets/${encodedId}`;
      let detailRes = await boundedFetch(
        fetchImpl,
        v3Url,
        { method: 'GET', headers: apiHeaders },
        opts.timeoutMs,
      );
      if (!detailRes.ok) {
        const v2Url = `https://tickets.lidlplus.com/api/v2/${opts.country}/tickets/${encodedId}`;
        detailRes = await boundedFetch(
          fetchImpl,
          v2Url,
          { method: 'GET', headers: apiHeaders },
          opts.timeoutMs,
        );
      }
      if (detailRes.ok) {
        const detailJson = (await detailRes.json()) as Record<string, unknown>;
        return { ...rec, ...detailJson, id };
      }
    } catch {
      // Keep summary record if detail endpoint fails transiently so receipt is not silently lost
    }
    return { ...rec, id };
  };

  const CONCURRENCY = 5;
  for (let i = 0; i < unknownRecords.length; i += CONCURRENCY) {
    const chunk = unknownRecords.slice(i, i + CONCURRENCY);
    const resolved = await Promise.all(chunk.map((item) => fetchSingleDetail(item.id, item.rec)));
    tickets.push(...resolved);
  }

  const pageSize = listJson.size ?? (records.length || 25);
  const hasMore = !hitKnown && records.length > 0 && opts.page * pageSize < totalCount;

  return {
    status: 200,
    headers: { ...cors, 'Content-Type': 'application/json' },
    body: {
      tickets,
      nativeOnlyCount: 0,
      totalCount,
      hasMore,
      nextPage: hasMore ? opts.page + 1 : null,
      refreshToken: tokenData.refresh_token ?? opts.refreshToken,
      diagnostics: [],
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
  },
): Promise<ProxyHttpResponse> {
  const domain = COUNTRY_DOMAIN_MAP[opts.country] ?? 'https://www.lidl.ro';
  const headers: Record<string, string> = {
    Accept: 'application/json, */*',
    'Accept-Language': opts.languageCode,
    Cookie: opts.cookie,
    Referer: `${domain}/mre/`,
    'User-Agent': 'Mozilla/5.0 (compatible; ReceiptMonitorProxy/1.0)',
  };

  const listUrl = `${domain}/mre/api/v1/tickets?country=${opts.country}&page=${opts.page}`;
  const listRes = await boundedFetch(fetchImpl, listUrl, { method: 'GET', headers }, opts.timeoutMs);
  if (listRes.status === 401 || listRes.status === 403) {
    return {
      status: 401,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: { error: 'Lidl MLA web session cookie expired. Copy a fresh cookie from lidl.ro/mla/.' },
    };
  }
  if (!listRes.ok) {
    return {
      status: 502,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: { error: `Lidl MLA /mre/api/v1/tickets returned HTTP ${listRes.status}.` },
    };
  }

  const listJson = (await listRes.json()) as {
    items?: Array<Record<string, unknown>>;
    totalCount?: number;
    size?: number;
  };
  const items = listJson.items ?? [];
  const totalCount = listJson.totalCount ?? items.length;
  const pageSize = listJson.size ?? 10;

  const mlaItems: Array<{ summary: Record<string, unknown>; detail?: Record<string, unknown> }> = [];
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
    const detailRes = await boundedFetch(fetchImpl, detailUrl, { method: 'GET', headers }, opts.timeoutMs);
    if (detailRes.ok) {
      const detail = (await detailRes.json()) as Record<string, unknown>;
      if (detail.type === 0) nativeOnlyCount += 1;
      mlaItems.push({ summary, detail });
    } else {
      mlaItems.push({ summary });
    }
  }

  const diagnostics: string[] = [];
  if (nativeOnlyCount > 0) {
    diagnostics.push(
      `Lidl ${opts.country} web portal (/mre/api/v1/tickets) marks ${nativeOnlyCount} receipt(s) as NATIVE-only (isHtml=false) without line items. Switch to Lidl Plus Mobile Token mode for itemized pantry depletion forecasting.`,
    );
  }

  const hasMore = !hitKnown && items.length > 0 && opts.page * pageSize < totalCount;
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
