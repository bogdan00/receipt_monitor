/**
 * Stateless Lidl Plus Active Weekly Offers & Personal Coupons Fetcher (`POST /offers`, ADR-01).
 *
 * Fetches:
 * 1. Public weekly store offers (`offers.lidlplus.com/app/api/v4/{country}/{storeKey}/offers`),
 *    auto-resolving a default Lidl Plus store key via `stores.lidlplus.com/api/v4/{country}`
 *    with in-memory caching per country.
 * 2. When a Lidl Plus `refreshToken` is supplied, also fetches personal Lidl Plus coupons
 *    from `coupons.lidlplus.com/app/api/v4/promotionslist` and `/v1/promotionslist`
 *    (deduplicated by promotion ID, flagging cart-wide vouchers vs product deals).
 */

import {
  executeWithRetryAndHysteresis,
  HysteresisCircuitBreaker,
  parseJsonBodySafe,
  type RetryPolicyConfig,
} from './retryPolicy.js';

export type LidlOfferSource = 'weekly_offer' | 'lidl_plus_coupon';

export interface NormalizedLidlOffer {
  id: string;
  source: LidlOfferSource;
  title: string;
  brand: string | null;
  discountLabel: string;
  discountPercent: number | null;
  price: number | null;
  oldPrice: number | null;
  currency: string;
  packaging: string | null;
  productIds: string[];
  startDate: string;
  endDate: string;
  imageUrl: string | null;
  isActivated: boolean | null;
  isCartWide: boolean;
}

export interface FetchOffersParams {
  country: string;
  languageCode: string;
  storeKey?: string;
  refreshToken?: string;
  timeoutMs: number;
  retryPolicy: RetryPolicyConfig;
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;
}

export interface FetchOffersOutcome {
  ok: true;
  offers: NormalizedLidlOffer[];
  storeKey: string;
  weeklyOfferCount: number;
  couponCount: number;
  rotatedRefreshToken?: string;
  diagnostics: string[];
  fetchedAt: number;
}

const LIDL_TOKEN_URL = 'https://accounts.lidl.com/connect/token';
const LIDL_NATIVE_BASIC_AUTH = 'Basic TGlkbFBsdXNOYXRpdmVDbGllbnQ6c2VjcmV0';
const APP_VERSION = '17.0.5';

const defaultStoreKeyCache = new Map<string, { storeKey: string; expiresAtMs: number }>();

/** Resets cached default store keys (for unit tests). */
export function resetStoreKeyCacheForTests(): void {
  defaultStoreKeyCache.clear();
}

async function boundedFetch(
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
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

function pickString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function pickFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(',', '.');
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function extractDiscountPercent(label: string, price: number | null, oldPrice: number | null): number | null {
  const match = label.match(/(\d{1,2})\s*%/);
  if (match) {
    const n = Number(match[1]);
    if (Number.isFinite(n) && n > 0 && n < 100) return n;
  }
  if (price !== null && oldPrice !== null && oldPrice > price && oldPrice > 0) {
    return Math.round(((oldPrice - price) / oldPrice) * 100);
  }
  return null;
}

function extractIsoDate(value: unknown): string {
  const str = pickString(value);
  if (str.length >= 10 && /^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }
  return '';
}

function extractStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) {
      out.push(item.trim());
    } else if (typeof item === 'number' && Number.isFinite(item)) {
      out.push(String(item));
    }
  }
  return out;
}

function isCartWideCoupon(title: string, description: string, productIds: readonly string[]): boolean {
  const combined = `${title} ${description}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (
    /\b(bon de cumparaturi|cosul de cumparaturi|cos de cumparaturi|la cumparaturi de|reducere la un bon|reducere la cos)\b/.test(
      combined,
    )
  ) {
    return true;
  }
  return productIds.length === 0 && /\b(bon|cos|cart|basket)\b/.test(combined);
}

async function resolveStoreKey(
  country: string,
  languageCode: string,
  requestedStoreKey: string | undefined,
  timeoutMs: number,
  retryPolicy: RetryPolicyConfig,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  breaker: HysteresisCircuitBreaker,
): Promise<{ ok: true; storeKey: string } | { ok: false; error: string }> {
  const explicit = (requestedStoreKey ?? '').trim();
  if (explicit) return { ok: true, storeKey: explicit };

  const now = Date.now();
  const cached = defaultStoreKeyCache.get(country);
  if (cached && cached.expiresAtMs > now) {
    return { ok: true, storeKey: cached.storeKey };
  }

  const url = `https://stores.lidlplus.com/api/v4/${encodeURIComponent(country)}`;
  const outcome = await executeWithRetryAndHysteresis(
    () =>
      boundedFetch(
        fetchImpl,
        url,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'Accept-Language': languageCode,
            'User-Agent': `LidlPlus/${APP_VERSION} Android okhttp/4.12.0`,
            'X-Client-Version': APP_VERSION,
            'X-Client-Platform': 'android',
          },
        },
        timeoutMs,
      ),
    breaker,
    retryPolicy,
    `Lidl stores v4 (${country})`,
  );

  if (!outcome.ok) {
    return { ok: false, error: outcome.error };
  }

  const parsed = await parseJsonBodySafe<Array<Record<string, unknown>>>(
    outcome.response,
    `Lidl stores v4 (${country})`,
  );
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }

  const stores = Array.isArray(parsed.data) ? parsed.data : [];
  const preferred =
    stores.find((s) => s.isLidlPlus === true && pickString(s.storeKey)) ??
    stores.find((s) => pickString(s.storeKey));

  const storeKey = preferred ? pickString(preferred.storeKey) : '';
  if (!storeKey) {
    return { ok: false, error: `No Lidl Plus stores found for country ${country}.` };
  }

  defaultStoreKeyCache.set(country, { storeKey, expiresAtMs: now + 6 * 3_600_000 });
  return { ok: true, storeKey };
}

function normalizeWeeklyOffer(raw: Record<string, unknown>): NormalizedLidlOffer | null {
  const id = pickString(raw.id);
  const title = pickString(raw.title);
  if (!id || !title) return null;

  const priceBox =
    typeof raw.priceBox === 'object' && raw.priceBox !== null
      ? (raw.priceBox as Record<string, unknown>)
      : {};

  const price =
    pickFiniteNumber(priceBox.largePartNumeric) ?? pickFiniteNumber(priceBox.largePartString);
  const oldPrice =
    pickFiniteNumber(priceBox.smallPartNumeric) ?? pickFiniteNumber(priceBox.smallPartString);
  const currency = pickString(priceBox.priceSymbol) || 'lei';
  const rawDiscount = pickString(priceBox.discountMessage);
  const discountPercent = extractDiscountPercent(rawDiscount, price, oldPrice);

  let discountLabel = rawDiscount;
  if (!discountLabel && discountPercent !== null) {
    discountLabel = `-${discountPercent}%`;
  }

  const startDate =
    extractIsoDate(raw.startValidityDate) || extractIsoDate(raw.startValidityDateUTC);
  const endDate =
    extractIsoDate(raw.endValidityDate) || extractIsoDate(raw.endValidityDateUTC);

  return {
    id: `offer:${id}`,
    source: 'weekly_offer',
    title,
    brand: pickString(raw.brand) || null,
    discountLabel,
    discountPercent,
    price,
    oldPrice,
    currency,
    packaging: pickString(raw.packaging) || pickString(raw.pricePerUnit) || null,
    productIds: extractStringArray(raw.productIds),
    startDate,
    endDate,
    imageUrl: pickString(raw.imageUrl) || null,
    isActivated: null,
    isCartWide: false,
  };
}

function normalizeCouponPromotion(
  raw: Record<string, unknown>,
  sectionName: string,
): NormalizedLidlOffer | null {
  const id = pickString(raw.id) || pickString(raw.promotionId);
  const title = pickString(raw.title);
  if (!id || !title) return null;

  const isOnline =
    raw.isOnlineShop === true ||
    sectionName.toLowerCase() === 'onlineshop' ||
    sectionName.toLowerCase() === 'online';
  if (isOnline) return null;

  const availability =
    typeof raw.availability === 'object' && raw.availability !== null
      ? (raw.availability as Record<string, unknown>)
      : null;
  if (raw.apologizeStatus === true || availability?.apologizeStatus === true) {
    return null;
  }

  const discountObj =
    typeof raw.discount === 'object' && raw.discount !== null
      ? (raw.discount as Record<string, unknown>)
      : null;
  const rawDiscountTitle =
    (discountObj ? pickString(discountObj.title) : pickString(raw.discount)) ||
    pickString(raw.discountTitle) ||
    pickString(raw.offerTitle);
  const description =
    pickString(raw.description) || (discountObj ? pickString(discountObj.description) : '');

  const validity =
    typeof raw.validity === 'object' && raw.validity !== null
      ? (raw.validity as Record<string, unknown>)
      : null;
  const startDate =
    (validity ? extractIsoDate(validity.start) : '') ||
    extractIsoDate(raw.startValidityDate) ||
    extractIsoDate(raw.startDate);
  const endDate =
    (validity ? extractIsoDate(validity.end) : '') ||
    extractIsoDate(raw.endValidityDate) ||
    extractIsoDate(raw.endDate);

  const imageObj =
    typeof raw.image === 'object' && raw.image !== null
      ? (raw.image as Record<string, unknown>)
      : null;
  const imageUrl =
    (imageObj ? pickString(imageObj.url) : pickString(raw.image)) ||
    pickString(raw.imageUrl) ||
    null;

  const productIds = [
    ...extractStringArray(raw.articleIds),
    ...extractStringArray(raw.productIds),
  ];
  const discountPercent = extractDiscountPercent(rawDiscountTitle, null, null);
  let discountLabel = rawDiscountTitle;
  if (discountPercent !== null && !discountLabel.startsWith('-') && /^\d+\s*%$/.test(discountLabel)) {
    discountLabel = `-${discountPercent}%`;
  }

  const isActivated = raw.isActivated === true || raw.activated === true;
  const cartWide = isCartWideCoupon(title, description, productIds);

  return {
    id: `coupon:${id}`,
    source: 'lidl_plus_coupon',
    title,
    brand: pickString(raw.brand) || null,
    discountLabel: discountLabel || 'Coupon',
    discountPercent,
    price: null,
    oldPrice: null,
    currency: 'lei',
    packaging: description || null,
    productIds: Array.from(new Set(productIds)),
    startDate,
    endDate,
    imageUrl,
    isActivated,
    isCartWide: cartWide,
  };
}

function extractSectionPromotions(secObj: Record<string, unknown>): unknown[] {
  if (Array.isArray(secObj.promotions)) return secObj.promotions;
  if (Array.isArray(secObj.coupons)) return secObj.coupons;
  return [];
}

function collectCouponsFromSections(
  payload: Record<string, unknown>,
  targetMap: Map<string, NormalizedLidlOffer>,
): void {
  const sections = Array.isArray(payload.sections) ? payload.sections : [];
  for (const sec of sections) {
    if (typeof sec !== 'object' || sec === null) continue;
    const secObj = sec as Record<string, unknown>;
    const secName = pickString(secObj.name);
    const promos = extractSectionPromotions(secObj);
    for (const item of promos) {
      if (typeof item !== 'object' || item === null) continue;
      const normalized = normalizeCouponPromotion(item as Record<string, unknown>, secName);
      if (normalized && !targetMap.has(normalized.id)) {
        targetMap.set(normalized.id, normalized);
      }
    }
  }
}

export async function fetchLidlActiveOffers(
  params: FetchOffersParams,
): Promise<FetchOffersOutcome | { ok: false; status: number; error: string }> {
  const breaker = new HysteresisCircuitBreaker(params.retryPolicy.hysteresis);
  const diagnostics: string[] = [];

  const storeRes = await resolveStoreKey(
    params.country,
    params.languageCode,
    params.storeKey,
    params.timeoutMs,
    params.retryPolicy,
    params.fetchImpl,
    breaker,
  );
  if (!storeRes.ok) {
    return { ok: false, status: 503, error: storeRes.error };
  }
  const storeKey = storeRes.storeKey;

  // 1. Fetch public weekly store offers
  const weeklyOffers: NormalizedLidlOffer[] = [];
  const offersUrl = `https://offers.lidlplus.com/app/api/v4/${encodeURIComponent(params.country)}/${encodeURIComponent(storeKey)}/offers`;
  const offersOutcome = await executeWithRetryAndHysteresis(
    () =>
      boundedFetch(
        params.fetchImpl,
        offersUrl,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'Accept-Language': params.languageCode,
            'User-Agent': `LidlPlus/${APP_VERSION} Android okhttp/4.12.0`,
            'X-Client-Version': APP_VERSION,
            'X-Client-Platform': 'android',
          },
        },
        params.timeoutMs,
      ),
    breaker,
    params.retryPolicy,
    `Lidl offers v4 (${params.country}/${storeKey})`,
  );

  if (offersOutcome.ok) {
    const parsedOffers = await parseJsonBodySafe<{ offers?: Array<Record<string, unknown>> }>(
      offersOutcome.response,
      `Lidl offers v4 (${params.country})`,
    );
    if (parsedOffers.ok) {
      const rawList = Array.isArray(parsedOffers.data.offers) ? parsedOffers.data.offers : [];
      for (const raw of rawList) {
        if (typeof raw !== 'object' || raw === null) continue;
        const normalized = normalizeWeeklyOffer(raw);
        if (normalized) weeklyOffers.push(normalized);
      }
    } else {
      diagnostics.push(parsedOffers.error);
    }
  } else {
    diagnostics.push(`Weekly offers temporarily unavailable: ${offersOutcome.error}`);
  }

  // 2. Optionally fetch personal Lidl Plus coupons when refreshToken is provided
  const couponMap = new Map<string, NormalizedLidlOffer>();
  let rotatedRefreshToken: string | undefined;
  const rt = (params.refreshToken ?? '').trim();

  if (rt) {
    const tokenForm = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: rt,
    });
    const tokenOutcome = await executeWithRetryAndHysteresis(
      () =>
        boundedFetch(
          params.fetchImpl,
          LIDL_TOKEN_URL,
          {
            method: 'POST',
            headers: {
              Authorization: LIDL_NATIVE_BASIC_AUTH,
              'Content-Type': 'application/x-www-form-urlencoded',
              Accept: 'application/json',
              'User-Agent': `LidlPlus/${APP_VERSION} Android okhttp/4.12.0`,
            },
            body: tokenForm.toString(),
          },
          params.timeoutMs,
        ),
      breaker,
      params.retryPolicy,
      'Lidl Plus OAuth refresh (offers)',
    );

    if (tokenOutcome.ok) {
      const parsedToken = await parseJsonBodySafe<{
        access_token?: string;
        refresh_token?: string;
      }>(tokenOutcome.response, 'Lidl Plus OAuth refresh (offers)');

      if (parsedToken.ok && parsedToken.data.access_token) {
        if (parsedToken.data.refresh_token) {
          rotatedRefreshToken = parsedToken.data.refresh_token;
        }
        const couponHeaders: Record<string, string> = {
          Authorization: `Bearer ${parsedToken.data.access_token}`,
          Country: params.country,
          'Accept-Language': params.languageCode,
          'store-id': storeKey,
          'action-location': 'app_couponslist',
          'App-Version': APP_VERSION,
          'Operating-System': 'Android',
          App: 'com.lidlplus.app',
          Accept: 'application/json',
        };

        const couponEndpoints = [
          {
            label: 'Lidl Plus coupons v4',
            url: 'https://coupons.lidlplus.com/app/api/v4/promotionslist',
          },
          {
            label: 'Lidl Plus coupons v1',
            url: 'https://coupons.lidlplus.com/app/api/v1/promotionslist',
          },
        ];

        for (const ep of couponEndpoints) {
          const epOutcome = await executeWithRetryAndHysteresis(
            () => boundedFetch(params.fetchImpl, ep.url, { method: 'GET', headers: couponHeaders }, params.timeoutMs),
            breaker,
            params.retryPolicy,
            ep.label,
          );
          if (!epOutcome.ok) {
            diagnostics.push(`${ep.label} unavailable: ${epOutcome.error}`);
            continue;
          }
          const parsedEp = await parseJsonBodySafe<Record<string, unknown>>(
            epOutcome.response,
            ep.label,
          );
          if (parsedEp.ok) {
            collectCouponsFromSections(parsedEp.data, couponMap);
          } else {
            diagnostics.push(parsedEp.error);
          }
        }
      } else {
        diagnostics.push('Could not refresh Lidl Plus token for personal coupons; showing public weekly offers.');
      }
    } else {
      diagnostics.push(
        `Personal Lidl Plus coupons skipped (${tokenOutcome.error}); showing public weekly offers.`,
      );
    }
  }

  const coupons = Array.from(couponMap.values());
  if (weeklyOffers.length === 0 && coupons.length === 0 && diagnostics.length > 0) {
    return { ok: false, status: 503, error: diagnostics[0] };
  }

  return {
    ok: true,
    offers: [...weeklyOffers, ...coupons],
    storeKey,
    weeklyOfferCount: weeklyOffers.length,
    couponCount: coupons.length,
    rotatedRefreshToken,
    diagnostics,
    fetchedAt: Date.now(),
  };
}
