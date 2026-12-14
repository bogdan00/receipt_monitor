/**
 * Deterministic Lidl Active Offer & Coupon Matcher (CUJ-01 / ADR-03).
 *
 * Matches active and upcoming Lidl weekly store offers & personal Lidl Plus coupons
 * against tracked household staples using three precision tiers:
 * 1. Exact Lidl article / barcode match (`productIds` vs `barcodes`)
 * 2. Shared household staple family (`matchStapleFamily` + core dairy/oil staple families)
 * 3. Same-category normalized token profile similarity (`areTokenProfilesSimilar`)
 *
 * Strictly filters out expired offers and culinary mismatches (e.g., pickled cucumbers
 * vs fresh cucumbers, Kinder chocolate eggs vs eggs, Mascarpone vs sliced cheese).
 */

import type {
  LidlOffer,
  MatchedLidlOffer,
  OfferValidityState,
  ProductForecast,
} from '../types/models';
import { inferCategory, normalizeTextKey } from './normalization';
import {
  areTokenProfilesSimilar,
  extractTokenProfile,
  matchStapleFamily,
  type TokenProfile,
} from './productClustering';

const MS_PER_DAY = 86_400_000;
const UPCOMING_PREVIEW_WINDOW_DAYS = 5;
export const OFFERS_AUTO_REFRESH_TTL_MS = 6 * 3_600_000;

export interface OfferMatchSummary {
  /** Matched active/upcoming offers keyed by ProductForecast.productKey */
  matchesByProductKey: Map<string, MatchedLidlOffer[]>;
  /** Product keys that currently have at least one ACTIVE (valid today) offer or coupon */
  activeDealProductKeys: Set<string>;
  /** Product keys with any active OR upcoming matched offer */
  anyDealProductKeys: Set<string>;
  /** Cart/receipt-wide vouchers (e.g. "20 LEI off receipt") */
  cartVouchers: Array<{ offer: LidlOffer; validity: 'active' | 'upcoming' }>;
  /** Count of active (valid today) offers & coupons fetched */
  activeOfferCount: number;
  /** Count of upcoming (starting within 5 days) offers & coupons fetched */
  upcomingOfferCount: number;
}

function toIsoDateLocal(ms: number): string {
  const d = new Date(ms);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Returns the newest `fetchedAt` timestamp across cached Lidl offers, or `null` if none cached.
 */
export function getOffersCacheUpdatedAt(offers: readonly LidlOffer[]): number | null {
  let latest = 0;
  for (const offer of offers) {
    if (Number.isFinite(offer.fetchedAt) && offer.fetchedAt > latest) {
      latest = offer.fetchedAt;
    }
  }
  return latest > 0 ? latest : null;
}

/**
 * Returns true when the local offers cache should be silently refreshed in the background:
 * - Cache is empty
 * - Newest cached offer is older than 6 hours (`OFFERS_AUTO_REFRESH_TTL_MS`)
 * - Newest cached offer was fetched on a different local calendar day (catches Mon/Thu promo rollovers)
 */
export function shouldAutoRefreshOffers(
  offers: readonly LidlOffer[],
  nowMs: number = Date.now(),
): boolean {
  const latestFetchedAt = getOffersCacheUpdatedAt(offers);
  if (latestFetchedAt === null) return true;
  if (nowMs - latestFetchedAt >= OFFERS_AUTO_REFRESH_TTL_MS) return true;
  return toIsoDateLocal(latestFetchedAt) !== toIsoDateLocal(nowMs);
}

/**
 * Classifies an offer as `'active'` (valid today), `'upcoming'` (starts within 5 days),
 * or `'expired'` (ended before today or starts too far in the future).
 */
export function classifyOfferValidity(
  offer: LidlOffer,
  nowMs: number = Date.now(),
): OfferValidityState {
  const todayIso = toIsoDateLocal(nowMs);
  const previewCapIso = toIsoDateLocal(nowMs + UPCOMING_PREVIEW_WINDOW_DAYS * MS_PER_DAY);

  if (offer.endDate && offer.endDate < todayIso) {
    return 'expired';
  }
  if (offer.startDate && offer.startDate > todayIso) {
    if (offer.startDate <= previewCapIso) {
      return 'upcoming';
    }
    return 'expired';
  }
  return 'active';
}

function normalizeArticleCode(code: string): string {
  const digits = code.replace(/\D/g, '');
  if (digits.length < 5) return '';
  return digits.replace(/^0+/, '');
}

function matchCorePantryStaple(displayName: string, category: string): string | null {
  const norm = normalizeTextKey(displayName);
  if (!norm) return null;

  const isBakedOrSnack =
    /\b(biscuiti|vafe|wafe|napolitane|cozonac|croissant|briosa|fursecuri|prajitura|tort|inghetata|bomboane|caramele|covrigei|covrig|placinta|foietaj|patiserie|cornuri|grisine|crutoane|sticks|saratele|chips|crackers|ciocolata|cacao)\b/.test(
      norm,
    );
  if (isBakedOrSnack) return null;

  if (category === 'Dairy') {
    if (
      /\blapte\b/.test(norm) &&
      !/\b(praf|condensat|soia|ovaz|migdale|cocos|vegetal|bautura|crema|branza|cascaval|telemea|burrata|mozzarella|mozarella)\b/.test(
        norm,
      )
    ) {
      return 'core:lapte';
    }
    if (/\bunt\b/.test(norm) && !/\b(arahide|migdale|caju|corp|shea)\b/.test(norm)) {
      return 'core:unt';
    }
    if (/\biaurt\b/.test(norm) && !/\b(bautura|sos)\b/.test(norm)) {
      return 'core:iaurt';
    }
    if (/\bsmantana\b/.test(norm) && !/\b(sos|paste|branza|branzica|cascaval)\b/.test(norm)) {
      return 'core:smantana';
    }
  }

  if (
    /\bulei\b/.test(norm) &&
    /\b(floarea|soarelui|masline|rapita)\b/.test(norm) &&
    !/\b(ton|sardine|peste|macrou|hering|masline\s+verzi|masline\s+negre|paine|focaccia|sos|maioneza|conserva)\b/.test(
      norm,
    )
  ) {
    return 'core:ulei';
  }

  return null;
}

function buildForecastSearchSignature(forecast: ProductForecast): {
  articleCodes: Set<string>;
  familyIds: Set<string>;
  coreStaples: Set<string>;
  profiles: TokenProfile[];
} {
  const articleCodes = new Set<string>();
  for (const bc of forecast.barcodes) {
    const norm = normalizeArticleCode(bc);
    if (norm) articleCodes.add(norm);
  }

  const names = [
    forecast.displayName,
    ...forecast.clusteredVariants.map((v) => v.displayName),
  ];

  const familyIds = new Set<string>();
  const coreStaples = new Set<string>();
  const profiles: TokenProfile[] = [];

  for (const name of names) {
    const cat = forecast.category || inferCategory(name);
    const fam = matchStapleFamily(name, cat);
    if (fam) familyIds.add(fam.id);
    const core = matchCorePantryStaple(name, cat);
    if (core) coreStaples.add(core);
    profiles.push(extractTokenProfile(name));
  }

  return { articleCodes, familyIds, coreStaples, profiles };
}

function compareMatchedOffers(a: MatchedLidlOffer, b: MatchedLidlOffer): number {
  if (a.validity !== b.validity) {
    return a.validity === 'active' ? -1 : 1;
  }
  const discA = a.offer.discountPercent ?? 0;
  const discB = b.offer.discountPercent ?? 0;
  if (discA !== discB) return discB - discA;
  if (a.offer.source !== b.offer.source) {
    return a.offer.source === 'weekly_offer' ? -1 : 1;
  }
  return a.offer.title.localeCompare(b.offer.title, 'ro');
}

/**
 * Matches all active and upcoming Lidl offers & personal coupons against the user's
 * tracked pantry forecasts.
 */
export function matchOffersToForecasts(
  forecasts: readonly ProductForecast[],
  offers: readonly LidlOffer[],
  nowMs: number = Date.now(),
): OfferMatchSummary {
  const matchesByProductKey = new Map<string, MatchedLidlOffer[]>();
  const activeDealProductKeys = new Set<string>();
  const anyDealProductKeys = new Set<string>();
  const cartVouchers: Array<{ offer: LidlOffer; validity: 'active' | 'upcoming' }> = [];

  let activeOfferCount = 0;
  let upcomingOfferCount = 0;

  const validOffers: Array<{ offer: LidlOffer; validity: 'active' | 'upcoming' }> = [];
  for (const offer of offers) {
    const validity = classifyOfferValidity(offer, nowMs);
    if (validity === 'expired') continue;
    if (validity === 'active') activeOfferCount += 1;
    else upcomingOfferCount += 1;

    if (offer.isCartWide) {
      cartVouchers.push({ offer, validity });
    } else {
      validOffers.push({ offer, validity });
    }
  }

  cartVouchers.sort((a, b) => {
    if (a.validity !== b.validity) return a.validity === 'active' ? -1 : 1;
    return a.offer.discountLabel.localeCompare(b.offer.discountLabel, 'ro');
  });

  if (validOffers.length === 0 || forecasts.length === 0) {
    return {
      matchesByProductKey,
      activeDealProductKeys,
      anyDealProductKeys,
      cartVouchers,
      activeOfferCount,
      upcomingOfferCount,
    };
  }

  const offerDescriptors = validOffers.map(({ offer, validity }) => {
    const fullName = offer.brand ? `${offer.brand} ${offer.title}` : offer.title;
    const category = inferCategory(fullName);
    const family = matchStapleFamily(fullName, category);
    const coreStaple = matchCorePantryStaple(fullName, category);
    const profile = extractTokenProfile(fullName);
    const articleCodes = new Set<string>();
    for (const pid of offer.productIds) {
      const norm = normalizeArticleCode(pid);
      if (norm) articleCodes.add(norm);
    }
    return {
      offer,
      validity,
      category,
      familyId: family?.id ?? null,
      coreStaple,
      profile,
      articleCodes,
    };
  });

  for (const forecast of forecasts) {
    const sig = buildForecastSearchSignature(forecast);
    const matched: MatchedLidlOffer[] = [];
    const seenOfferIds = new Set<string>();

    for (const desc of offerDescriptors) {
      if (seenOfferIds.has(desc.offer.id)) continue;

      let matchReason: MatchedLidlOffer['matchReason'] | null = null;

      // Tier 1: Exact Lidl article / barcode code match
      for (const code of desc.articleCodes) {
        if (sig.articleCodes.has(code)) {
          matchReason = 'product_id';
          break;
        }
      }

      // Tier 2: Shared staple family or core dairy/oil staple match
      if (!matchReason && desc.familyId && sig.familyIds.has(desc.familyId)) {
        matchReason = 'staple_family';
      }
      if (!matchReason && desc.coreStaple && sig.coreStaples.has(desc.coreStaple)) {
        matchReason = 'staple_family';
      }

      // Tier 3: Same-category token profile similarity (only when offer isn't a different explicit family)
      if (!matchReason && !desc.familyId && desc.category === forecast.category) {
        for (const fProfile of sig.profiles) {
          if (areTokenProfilesSimilar(desc.profile, fProfile)) {
            matchReason = 'token_similarity';
            break;
          }
        }
      }

      if (matchReason) {
        seenOfferIds.add(desc.offer.id);
        matched.push({
          offer: desc.offer,
          validity: desc.validity,
          matchReason,
        });
      }
    }

    if (matched.length > 0) {
      matched.sort(compareMatchedOffers);
      matchesByProductKey.set(forecast.productKey, matched);
      anyDealProductKeys.add(forecast.productKey);
      if (matched.some((m) => m.validity === 'active')) {
        activeDealProductKeys.add(forecast.productKey);
      }
    }
  }

  return {
    matchesByProductKey,
    activeDealProductKeys,
    anyDealProductKeys,
    cartVouchers,
    activeOfferCount,
    upcomingOfferCount,
  };
}

/**
 * Formats a concise date window (`14.12 – 20.12`) for mobile offer pills and detail cards.
 */
export function formatOfferDateRange(startDate: string, endDate: string): string {
  const fmt = (iso: string): string => {
    const parts = iso.slice(0, 10).split('-');
    if (parts.length !== 3) return iso;
    return `${parts[2]}.${parts[1]}`;
  };
  if (startDate && endDate && startDate !== endDate) {
    return `${fmt(startDate)}–${fmt(endDate)}`;
  }
  if (endDate) return `until ${fmt(endDate)}`;
  if (startDate) return `from ${fmt(startDate)}`;
  return '';
}

/**
 * Formats a compact, high-signal deal badge for Pantry cards & Shopping List rows.
 */
export function formatCompactDealBadge(matched: MatchedLidlOffer): string {
  const { offer, validity } = matched;
  const prefix = offer.source === 'lidl_plus_coupon' ? 'Coupon ' : '';
  const disc = offer.discountLabel || (offer.discountPercent ? `-${offer.discountPercent}%` : 'Deal');
  const priceSuffix =
    offer.price !== null ? ` · ${offer.price.toFixed(2)} ${offer.currency}` : '';

  if (validity === 'upcoming' && offer.startDate) {
    const parts = offer.startDate.split('-');
    const startsStr = parts.length === 3 ? `${parts[2]}.${parts[1]}` : offer.startDate;
    return `Starts ${startsStr} · ${disc}`;
  }
  return `${prefix}${disc}${priceSuffix}`;
}
