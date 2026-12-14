import { describe, expect, it } from 'vitest';
import type { LidlOffer, ProductForecast } from '../../types/models';
import {
  classifyOfferValidity,
  formatCompactDealBadge,
  formatOfferDateRange,
  getOffersCacheUpdatedAt,
  matchOffersToForecasts,
  OFFERS_AUTO_REFRESH_TTL_MS,
  shouldAutoRefreshOffers,
} from '../offerMatching';

const NOW_MS = Date.parse('2026-12-14T12:00:00Z');

function makeForecast(overrides: Partial<ProductForecast> & { productKey: string; displayName: string; category: string }): ProductForecast {
  return {
    unit: 'pcs',
    barcodes: [],
    mergedKeys: [overrides.productKey],
    clusteredVariants: [],
    excludeFromClustering: false,
    inactiveReason: null,
    debug: {
      baseUrgency: 'stocked',
      inactiveReason: null,
      clusterMethod: 'standalone',
      clusterFamilyLabel: null,
      llmModel: null,
      sameDayEventCount: 2,
      rawIntervalsDays: [7],
      usedIntervalsDays: [7],
      skippedOutlierIntervalsDays: [],
      daysSinceLastPurchase: 2,
      overdueDays: 0,
      inactiveCutoffDays: 90,
      maxCadenceDays: 60,
    },
    pinned: false,
    ignored: false,
    checkedOnShoppingList: false,
    purchaseCount: 4,
    lastPurchasedAt: '2026-12-12T10:00:00Z',
    lastPurchaseQty: 1,
    lastUnitPrice: 10,
    avgUnitPrice: 10,
    dailyRate: 0.14,
    avgIntervalDays: 7,
    estimatedRemaining: 0.7,
    daysRemaining: 5,
    predictedRunoutDate: '2026-12-19',
    stockRatio: 0.7,
    confidence: 'high',
    urgency: 'stocked',
    hasManualOverride: false,
    history: [],
    ...overrides,
  };
}

function makeOffer(overrides: Partial<LidlOffer> & { id: string; title: string }): LidlOffer {
  return {
    source: 'weekly_offer',
    brand: null,
    discountLabel: '-20%',
    discountPercent: 20,
    price: 7.99,
    oldPrice: 9.99,
    currency: 'lei',
    packaging: null,
    productIds: [],
    startDate: '2026-12-14',
    endDate: '2026-12-20',
    imageUrl: null,
    isActivated: null,
    isCartWide: false,
    fetchedAt: NOW_MS,
    ...overrides,
  };
}

describe('Lidl Active Offer & Coupon Matching (CUJ-01)', () => {
  it('classifies offer validity accurately as active, upcoming (<=5d), or expired', () => {
    const active = makeOffer({ id: 'offer:a', title: 'Lapte', startDate: '2026-12-14', endDate: '2026-12-20' });
    const upcoming = makeOffer({ id: 'offer:u', title: 'Unt', startDate: '2026-12-17', endDate: '2026-12-20' });
    const tooFar = makeOffer({ id: 'offer:f', title: 'Future', startDate: '2026-12-26', endDate: '2026-12-30' });
    const expired = makeOffer({ id: 'offer:e', title: 'Old', startDate: '2026-12-07', endDate: '2026-12-13' });

    expect(classifyOfferValidity(active, NOW_MS)).toBe('active');
    expect(classifyOfferValidity(upcoming, NOW_MS)).toBe('upcoming');
    expect(classifyOfferValidity(tooFar, NOW_MS)).toBe('expired');
    expect(classifyOfferValidity(expired, NOW_MS)).toBe('expired');
  });

  it('matches real Lidl Romania weekly offers & personal coupons across all 3 tiers without false positives', () => {
    const forecasts: ProductForecast[] = [
      makeForecast({
        productKey: 'ean:20010011',
        displayName: 'Pilos Lapte 3.5% 1L',
        category: 'Dairy',
        barcodes: ['20010011'],
      }),
      makeForecast({
        productKey: 'fam:rosii',
        displayName: 'Rosii',
        category: 'Produce',
        clusteredVariants: [
          { productKey: 'ean:1', displayName: 'Rosii Roma', purchaseCount: 3 },
          { productKey: 'ean:2', displayName: 'Rosii Cherry 500g', purchaseCount: 4 },
        ],
      }),
      makeForecast({
        productKey: 'fam:ardei',
        displayName: 'Ardei',
        category: 'Produce',
      }),
      makeForecast({
        productKey: 'fam:cascaval',
        displayName: 'Cascaval / Branza Feliata',
        category: 'Dairy',
        clusteredVariants: [
          { productKey: 'ean:3', displayName: 'Milbona Gouda Felii', purchaseCount: 5 },
          { productKey: 'ean:4', displayName: 'Pilos Cascaval Clasic', purchaseCount: 4 },
        ],
      }),
      makeForecast({
        productKey: 'fam:mozzarella',
        displayName: 'Mozzarella',
        category: 'Dairy',
      }),
      makeForecast({
        productKey: 'ean:unt',
        displayName: 'Pilos Unt 82% 200g',
        category: 'Dairy',
      }),
      makeForecast({
        productKey: 'ean:iaurt',
        displayName: 'Pilos Iaurt Grecesc 400g',
        category: 'Dairy',
      }),
      makeForecast({
        productKey: 'fam:castraveti',
        displayName: 'Castraveti',
        category: 'Produce',
      }),
      makeForecast({
        productKey: 'fam:oua',
        displayName: 'Oua',
        category: 'Dairy',
      }),
      makeForecast({
        productKey: 'ean:cafea',
        displayName: 'Bellarom Cafea Boabe Espresso 500g',
        category: 'Beverages',
        barcodes: ['6612345'],
      }),
    ];

    const offers: LidlOffer[] = [
      // Tier 1 exact product_id match (article code 6612345)
      makeOffer({
        id: 'offer:coffee-exact',
        title: 'Cafea boabe promoție specială',
        brand: 'BELLAROM',
        discountLabel: '-25%',
        discountPercent: 25,
        price: 24.99,
        oldPrice: 32.99,
        productIds: ['006612345'],
      }),
      // Tier 2 core dairy staples & Lidl RO live coupons
      makeOffer({
        id: 'coupon:milk',
        source: 'lidl_plus_coupon',
        title: 'Lapte integral de vacă',
        brand: 'CĂMARA NOASTRĂ',
        discountLabel: '-15%',
        discountPercent: 15,
        price: null,
        oldPrice: null,
        isActivated: false,
      }),
      makeOffer({
        id: 'coupon:tomato',
        source: 'lidl_plus_coupon',
        title: 'Roșii cherry',
        discountLabel: '-20%',
        discountPercent: 20,
        price: null,
        oldPrice: null,
        isActivated: true,
      }),
      makeOffer({
        id: 'coupon:pepper',
        source: 'lidl_plus_coupon',
        title: 'Ardei capia, roșu',
        discountLabel: '-15%',
        discountPercent: 15,
        price: null,
        oldPrice: null,
        isActivated: false,
      }),
      makeOffer({
        id: 'offer:cascaval',
        title: 'Cașcaval feliat',
        brand: 'PILOS',
        discountLabel: '-22%',
        discountPercent: 22,
        price: 11.49,
        oldPrice: 14.79,
      }),
      makeOffer({
        id: 'coupon:carski',
        source: 'lidl_plus_coupon',
        title: 'Brânză Carski, feliată',
        brand: 'PILOS',
        discountLabel: '-20%',
        discountPercent: 20,
        price: null,
        oldPrice: null,
        isActivated: false,
      }),
      // Real Lidl RO single-z spelling quirk: "Mozarella Light"
      makeOffer({
        id: 'coupon:mozarella',
        source: 'lidl_plus_coupon',
        title: 'Mozarella Light',
        brand: 'MILBONA',
        discountLabel: '-20%',
        discountPercent: 20,
        price: null,
        oldPrice: null,
        isActivated: false,
      }),
      makeOffer({
        id: 'offer:unt',
        title: 'Unt de masă 65%',
        brand: 'PILOS',
        discountLabel: '-18%',
        discountPercent: 18,
        price: 6.99,
        oldPrice: 8.49,
        startDate: '2026-12-17',
        endDate: '2026-12-20',
      }),
      makeOffer({
        id: 'offer:iaurt',
        title: 'Iaurt natur 3,5%',
        brand: 'PILOS',
        discountLabel: '-16%',
        discountPercent: 16,
        price: 3.49,
        oldPrice: 4.19,
      }),
      // Culinary disqualifiers that MUST NOT match fresh staples
      makeOffer({
        id: 'offer:pickles',
        title: 'Castraveți murați în oțet',
        brand: 'FRESHONA',
        discountLabel: '-25%',
        discountPercent: 25,
      }),
      makeOffer({
        id: 'offer:mascarpone',
        title: 'Mascarpone',
        brand: 'MILBONA',
        discountLabel: '-20%',
        discountPercent: 20,
      }),
      makeOffer({
        id: 'offer:kinder',
        title: 'Kinder Ou Surpriză',
        discountLabel: '-15%',
        discountPercent: 15,
      }),
      makeOffer({
        id: 'offer:coconut-milk',
        title: 'Băutură lapte de cocos',
        brand: 'VEMONDO',
        discountLabel: '-20%',
        discountPercent: 20,
      }),
      // Cart-wide voucher (must appear in cartVouchers, NOT matched to products)
      makeOffer({
        id: 'coupon:cart-20',
        source: 'lidl_plus_coupon',
        title: 'Reducere la un bon de cumpărături de min. 250 lei',
        discountLabel: '20 LEI',
        discountPercent: null,
        price: null,
        oldPrice: null,
        isActivated: true,
        isCartWide: true,
      }),
      // Expired offer (must be filtered out)
      makeOffer({
        id: 'offer:expired',
        title: 'Ouă proaspete M 10 buc',
        discountLabel: '-30%',
        discountPercent: 30,
        startDate: '2026-12-01',
        endDate: '2026-12-07',
      }),
    ];

    const summary = matchOffersToForecasts(forecasts, offers, NOW_MS);

    expect(summary.cartVouchers).toHaveLength(1);
    expect(summary.cartVouchers[0].offer.id).toBe('coupon:cart-20');

    // Tier 1 exact product_id match
    const coffeeMatches = summary.matchesByProductKey.get('ean:cafea') ?? [];
    expect(coffeeMatches).toHaveLength(1);
    expect(coffeeMatches[0].matchReason).toBe('product_id');

    // Tier 2 staple family & core dairy matches
    expect(summary.matchesByProductKey.get('ean:20010011')?.map((m) => m.offer.id)).toEqual([
      'coupon:milk',
    ]);
    expect(summary.matchesByProductKey.get('fam:rosii')?.map((m) => m.offer.id)).toEqual([
      'coupon:tomato',
    ]);
    expect(summary.matchesByProductKey.get('fam:ardei')?.map((m) => m.offer.id)).toEqual([
      'coupon:pepper',
    ]);
    // Both Cașcaval feliat (-22%) and Brânză Carski feliată (-20%) match Cascaval, sorted by discount desc
    expect(summary.matchesByProductKey.get('fam:cascaval')?.map((m) => m.offer.id)).toEqual([
      'offer:cascaval',
      'coupon:carski',
    ]);
    // Single-z Mozarella Light matches Mozzarella
    expect(summary.matchesByProductKey.get('fam:mozzarella')?.map((m) => m.offer.id)).toEqual([
      'coupon:mozarella',
    ]);
    // Upcoming butter matches as upcoming (in anyDealProductKeys, NOT activeDealProductKeys)
    const untMatches = summary.matchesByProductKey.get('ean:unt') ?? [];
    expect(untMatches).toHaveLength(1);
    expect(untMatches[0].validity).toBe('upcoming');
    expect(summary.anyDealProductKeys.has('ean:unt')).toBe(true);
    expect(summary.activeDealProductKeys.has('ean:unt')).toBe(false);

    expect(summary.matchesByProductKey.get('ean:iaurt')?.map((m) => m.offer.id)).toEqual([
      'offer:iaurt',
    ]);

    // Culinary disqualifiers & expired offers MUST NOT produce false positives
    expect(summary.matchesByProductKey.get('fam:castraveti')).toBeUndefined();
    expect(summary.matchesByProductKey.get('fam:oua')).toBeUndefined();
  });

  it('never matches baked goods or snacks mentioning milk, butter, or oil to dairy/oil deals', () => {
    const snackForecasts: ProductForecast[] = [
      makeForecast({
        productKey: 'ean:bisc',
        displayName: 'Biscuiti fragezi lapte',
        category: 'Dairy',
      }),
      makeForecast({
        productKey: 'ean:vafe',
        displayName: 'Vafe cu unt insiropa',
        category: 'Dairy',
      }),
      makeForecast({
        productKey: 'ean:covrigei',
        displayName: 'Covrigei ulei de masline',
        category: 'Snacks & Sweets',
      }),
    ];
    const offers: LidlOffer[] = [
      makeOffer({
        id: 'coupon:milk',
        source: 'lidl_plus_coupon',
        title: 'Lapte integral de vacă',
        brand: 'CĂMARA NOASTRĂ',
        discountLabel: '-15%',
        discountPercent: 15,
        price: null,
        oldPrice: null,
      }),
      makeOffer({
        id: 'offer:butter',
        title: 'Unt de masă 65%',
        brand: 'PILOS',
        discountLabel: '-27%',
        discountPercent: 27,
        price: 4.49,
      }),
      makeOffer({
        id: 'offer:oil',
        title: 'Ulei de floarea-soarelui 5L',
        discountLabel: '-12%',
        discountPercent: 12,
        price: 34.99,
      }),
    ];

    const summary = matchOffersToForecasts(snackForecasts, offers, NOW_MS);
    expect(summary.matchesByProductKey.size).toBe(0);
  });

  it('formats compact deal badges and date ranges cleanly', () => {
    expect(formatOfferDateRange('2026-12-14', '2026-12-20')).toBe('14.12–20.12');
    expect(
      formatCompactDealBadge({
        offer: makeOffer({
          id: 'offer:1',
          title: 'Cașcaval',
          discountLabel: '-22%',
          price: 11.49,
          currency: 'lei',
        }),
        validity: 'active',
        matchReason: 'staple_family',
      }),
    ).toBe('-22% · 11.49 lei');
    expect(
      formatCompactDealBadge({
        offer: makeOffer({
          id: 'coupon:1',
          source: 'lidl_plus_coupon',
          title: 'Roșii cherry',
          discountLabel: '-20%',
          price: null,
        }),
        validity: 'active',
        matchReason: 'staple_family',
      }),
    ).toBe('Coupon -20%');
    expect(
      formatCompactDealBadge({
        offer: makeOffer({
          id: 'offer:u',
          title: 'Unt',
          discountLabel: '-18%',
          startDate: '2026-12-17',
          endDate: '2026-12-20',
        }),
        validity: 'upcoming',
        matchReason: 'staple_family',
      }),
    ).toBe('Starts 17.12 · -18%');
  });

  it('auto-refreshes offers when cache is empty, older than 6h, or from a previous local day', () => {
    expect(getOffersCacheUpdatedAt([])).toBeNull();
    expect(shouldAutoRefreshOffers([], NOW_MS)).toBe(true);

    // Fresh same-day cache (2 hours old) -> do NOT re-fetch
    const twoHoursAgo = NOW_MS - 2 * 3_600_000;
    const freshOffer = makeOffer({ id: 'offer:fresh', title: 'Lapte', fetchedAt: twoHoursAgo });
    expect(getOffersCacheUpdatedAt([freshOffer])).toBe(twoHoursAgo);
    expect(shouldAutoRefreshOffers([freshOffer], NOW_MS)).toBe(false);

    // Stale cache (>= 6 hours old) -> auto-refresh
    const sixHoursAgo = NOW_MS - OFFERS_AUTO_REFRESH_TTL_MS;
    const staleOffer = makeOffer({ id: 'offer:stale', title: 'Lapte', fetchedAt: sixHoursAgo });
    expect(shouldAutoRefreshOffers([staleOffer], NOW_MS)).toBe(true);

    // Previous calendar day (even if only 2 hours earlier across midnight) -> auto-refresh
    const lateYesterday = new Date(2026, 11, 13, 23, 30, 0).getTime();
    const earlyToday = new Date(2026, 11, 14, 1, 0, 0).getTime();
    const yesterdayOffer = makeOffer({
      id: 'offer:yesterday',
      title: 'Lapte',
      fetchedAt: lateYesterday,
    });
    expect(shouldAutoRefreshOffers([yesterdayOffer], earlyToday)).toBe(true);
  });
});
