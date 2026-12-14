import { describe, expect, it } from 'vitest';
import type { Receipt, TrackedProduct } from '../../types/models';
import { computePantryForecasts } from '../forecast';
import { inferCategory } from '../normalization';
import {
  buildProductClusterPlan,
  matchStapleFamily,
  type ClusterCandidate,
} from '../productClustering';
import { parseLidlPlusTicket } from '../receiptParser';

const DAY_MS = 86_400_000;
const NOW_MS = Date.parse('2026-12-13T12:00:00Z');

function makeCandidate(
  key: string,
  name: string,
  unit: 'kg' | 'L' | 'pcs' = 'kg',
  purchaseCount = 2,
  latestTimestamp = NOW_MS,
): ClusterCandidate {
  return {
    productKey: key,
    displayName: name,
    category: inferCategory(name),
    unit,
    purchaseCount,
    latestTimestamp,
  };
}

function makeItemReceipt(
  id: string,
  daysAgo: number,
  name: string,
  ean: string,
  qty = 1,
  isWeight = false,
): Receipt {
  return parseLidlPlusTicket(
    {
      id,
      date: new Date(NOW_MS - daysAgo * DAY_MS).toISOString(),
      storeCode: 'Lidl RO',
      totalAmount: 10,
      itemsLine: [
        {
          name,
          codeInput: ean,
          quantity: qty,
          isWeight,
          currentUnitPrice: 10,
          originalAmount: 10,
        },
      ],
    },
    'lidl_plus_api',
    NOW_MS,
  );
}

describe('Smart Similar-Item Clustering Engine', () => {
  it('clusters Romanian produce varieties (Ardei Rosu + Ardei Capia + Ardei Gras -> Ardei) while protecting distinct items (Ardei Iute, Sos de Rosii)', () => {
    const candidates: ClusterCandidate[] = [
      makeCandidate('ean:1', 'Ardei Rosu', 'kg', 4),
      makeCandidate('ean:2', 'Ardei Capia', 'kg', 3),
      makeCandidate('ean:3', 'Ardei Gras Galben', 'kg', 2),
      makeCandidate('ean:4', 'Ardei California', 'pcs', 1),
      makeCandidate('ean:5', 'Ardei Iute', 'kg', 2),
      makeCandidate('ean:6', 'Rosii Cherry 500g', 'kg', 5),
      makeCandidate('ean:7', 'Rosii Prunisoare', 'kg', 2),
      makeCandidate('ean:8', 'Sos De Rosii 400g', 'kg', 3),
      makeCandidate('ean:9', 'Mere Golden', 'kg', 3),
      makeCandidate('ean:10', 'Mere Rosii', 'kg', 2),
      makeCandidate('ean:11', 'Suc De Mere 1L', 'L', 2),
      makeCandidate('ean:12', 'Cartofi Albi', 'kg', 4),
      makeCandidate('ean:13', 'Cartofi Rosii', 'kg', 2),
      makeCandidate('ean:14', 'Cartofi Dulci', 'kg', 2),
      makeCandidate('ean:15', 'Oua Proaspete M 10 Buc', 'pcs', 4),
      makeCandidate('ean:16', 'Oua Sol L 15 Buc', 'pcs', 2),
      makeCandidate('ean:17', 'Oua De Ciocolata Kinder', 'pcs', 2),
    ];

    const plan = buildProductClusterPlan(candidates);

    // Ardei Rosu / Capia / Gras / California all merge under ean:1 ("Ardei")
    expect(plan.keyToClusterRep.get('ean:1')).toBe('ean:1');
    expect(plan.keyToClusterRep.get('ean:2')).toBe('ean:1');
    expect(plan.keyToClusterRep.get('ean:3')).toBe('ean:1');
    expect(plan.keyToClusterRep.get('ean:4')).toBe('ean:1');
    expect(plan.clusterDisplayName.get('ean:1')).toBe('Ardei');
    expect(plan.clusterVariantsByRep.get('ean:1')?.length).toBe(4);

    // Ardei Iute stays separate!
    expect(plan.keyToClusterRep.get('ean:5')).toBe('ean:5');
    expect(matchStapleFamily('Ardei Iute', 'Produce')).toBeNull();

    // Rosii Cherry + Rosii Prunisoare -> Rosii; Sos de Rosii stays separate!
    expect(plan.keyToClusterRep.get('ean:7')).toBe('ean:6');
    expect(plan.clusterDisplayName.get('ean:6')).toBe('Rosii');
    expect(plan.keyToClusterRep.get('ean:8')).toBe('ean:8');

    // Mere Golden + Mere Rosii -> Mere; Suc De Mere stays separate!
    expect(plan.keyToClusterRep.get('ean:10')).toBe('ean:9');
    expect(plan.clusterDisplayName.get('ean:9')).toBe('Mere');
    expect(plan.keyToClusterRep.get('ean:11')).toBe('ean:11');

    // Cartofi Albi + Cartofi Rosii -> Cartofi; Cartofi Dulci stays separate!
    expect(plan.keyToClusterRep.get('ean:13')).toBe('ean:12');
    expect(plan.clusterDisplayName.get('ean:12')).toBe('Cartofi');
    expect(plan.keyToClusterRep.get('ean:14')).toBe('ean:14');

    // Oua M + Oua L -> Oua; Kinder chocolate egg stays separate!
    expect(plan.keyToClusterRep.get('ean:16')).toBe('ean:15');
    expect(plan.clusterDisplayName.get('ean:15')).toBe('Oua');
    expect(plan.keyToClusterRep.get('ean:17')).toBe('ean:17');
  });

  it('clusters equivalent packaged staples across brands & pack sizes while preserving dietary, fat %, and type distinctions', () => {
    const candidates: ClusterCandidate[] = [
      makeCandidate('ean:101', 'Pilos Lapte 3.5% 1L', 'L', 5),
      makeCandidate('ean:102', 'Lapte Proaspat 3.5% 1.5L', 'L', 2),
      makeCandidate('ean:103', 'Lapte Bio 3.5% 1L', 'L', 2),
      makeCandidate('ean:104', 'Pilos Lapte 1.5% 1L', 'L', 2),
      makeCandidate('ean:105', 'Pilos Unt 82% 200g', 'kg', 4),
      makeCandidate('ean:106', 'Unt 82% Grasime 250g', 'kg', 2),
      makeCandidate('ean:107', 'Apa Plata 2L', 'L', 4),
      makeCandidate('ean:108', 'Bucovina Apa Plata 6x2L', 'L', 3),
      makeCandidate('ean:109', 'Borsec Apa Minerala Carbogazoasa 2L', 'L', 3),
      makeCandidate('ean:110', 'Bellarom Cafea Boabe 500g', 'kg', 3),
      makeCandidate('ean:111', 'Lavazza Cafea Boabe 1kg', 'kg', 2),
      makeCandidate('ean:112', 'Bellarom Cafea Macinata 500g', 'kg', 2),
    ];

    const plan = buildProductClusterPlan(candidates);

    // Same 3.5% milk across pack sizes merges; Bio & 1.5% stay separate
    expect(plan.keyToClusterRep.get('ean:102')).toBe('ean:101');
    expect(plan.keyToClusterRep.get('ean:103')).toBe('ean:103');
    expect(plan.keyToClusterRep.get('ean:104')).toBe('ean:104');

    // Same 82% butter across pack sizes merges
    expect(plan.keyToClusterRep.get('ean:106')).toBe('ean:105');

    // Still water merges across brands/multipacks; sparkling stays separate
    expect(plan.keyToClusterRep.get('ean:108')).toBe('ean:107');
    expect(plan.keyToClusterRep.get('ean:109')).toBe('ean:109');

    // Whole bean coffee merges across brands; ground coffee stays separate
    expect(plan.keyToClusterRep.get('ean:111')).toBe('ean:110');
    expect(plan.keyToClusterRep.get('ean:112')).toBe('ean:112');
  });

  it('satisfies algebraic invariants: order-independent determinism, exclusion safety, and zero cross-category merges', () => {
    const candidates: ClusterCandidate[] = [
      makeCandidate('ean:a', 'Ardei Rosu', 'kg', 3, NOW_MS - 2 * DAY_MS),
      makeCandidate('ean:b', 'Ardei Capia', 'kg', 3, NOW_MS - 1 * DAY_MS),
      makeCandidate('ean:c', 'Pilos Unt 82% 200g', 'kg', 2, NOW_MS - 5 * DAY_MS),
      makeCandidate('ean:d', 'Unt 82% 250g', 'kg', 2, NOW_MS - 3 * DAY_MS),
    ];

    const forward = buildProductClusterPlan(candidates);
    const reversed = buildProductClusterPlan([...candidates].reverse());

    for (const c of candidates) {
      expect(forward.keyToClusterRep.get(c.productKey)).toBe(
        reversed.keyToClusterRep.get(c.productKey),
      );
    }

    // No cluster ever mixes categories
    const categoryByKey = new Map(candidates.map((c) => [c.productKey, c.category]));
    for (const variants of forward.clusterVariantsByRep.values()) {
      const cats = new Set(variants.map((v) => categoryByKey.get(v.productKey)));
      expect(cats.size).toBe(1);
    }

    // Excluding ean:b keeps it strictly isolated
    const withExclusion = buildProductClusterPlan(candidates, new Set(['ean:b']));
    expect(withExclusion.keyToClusterRep.get('ean:b')).toBe('ean:b');
    expect(withExclusion.keyToClusterRep.get('ean:a')).toBe('ean:a');
  });

  it('combines Ardei Rosu and Ardei Capia into a single recurring forecast in computePantryForecasts and respects Keep Separate + toggle off', () => {
    const receipts = [
      makeItemReceipt('R1', 14, 'ARDEI ROSU', '20070001', 0.8, true),
      makeItemReceipt('R2', 8, 'ARDEI CAPIA', '20070002', 0.8, true),
      makeItemReceipt('R3', 2, 'ARDEI ROSU', '20070001', 0.8, true),
      makeItemReceipt('R4', 3, 'ARDEI IUTE', '20070003', 0.1, true),
    ];

    // Default (smart clustering ON): Ardei Rosu + Ardei Capia merge into "Ardei" (3 buys, every ~6d!)
    const clustered = computePantryForecasts(receipts, [], [], {
      nowMs: NOW_MS,
      horizonDays: 5,
    });
    const ardei = clustered.find((f) => f.productKey === 'ean:20070001');
    expect(ardei).toBeDefined();
    expect(ardei!.displayName).toBe('Ardei');
    expect(ardei!.purchaseCount).toBe(3);
    expect(ardei!.avgIntervalDays).toBeCloseTo(6, 1);
    expect(ardei!.clusteredVariants.map((v) => v.productKey)).toEqual([
      'ean:20070001',
      'ean:20070002',
    ]);
    // Ardei Capia is absorbed, Ardei Iute remains separate
    expect(clustered.find((f) => f.productKey === 'ean:20070002')).toBeUndefined();
    expect(clustered.find((f) => f.productKey === 'ean:20070003')).toBeDefined();

    // Excluding Ardei Capia via TrackedProduct.excludeFromClustering splits it cleanly
    const tracked: TrackedProduct[] = [
      {
        productKey: 'ean:20070002',
        displayName: 'Ardei Capia',
        pinned: false,
        ignored: false,
        checkedOnShoppingList: false,
        excludeFromClustering: true,
        updatedAt: NOW_MS,
      },
    ];
    const split = computePantryForecasts(receipts, tracked, [], {
      nowMs: NOW_MS,
      horizonDays: 5,
    });
    expect(split.find((f) => f.productKey === 'ean:20070001')?.purchaseCount).toBe(2);
    expect(split.find((f) => f.productKey === 'ean:20070002')?.purchaseCount).toBe(1);
    expect(split.find((f) => f.productKey === 'ean:20070002')?.excludeFromClustering).toBe(true);

    // Turning smart clustering OFF globally also keeps them separate
    const disabled = computePantryForecasts(receipts, [], [], {
      nowMs: NOW_MS,
      horizonDays: 5,
      enableSmartClustering: false,
    });
    expect(disabled.find((f) => f.productKey === 'ean:20070001')?.purchaseCount).toBe(2);
    expect(disabled.find((f) => f.productKey === 'ean:20070002')?.purchaseCount).toBe(1);
  });

  it('clusters brand-prefixed and glued Romanian egg SKUs (La Provincia, Agroland, Albert 10Oua, 30 Oua) into Oua while excluding pasta and chocolate eggs', () => {
    const candidates: ClusterCandidate[] = [
      makeCandidate('ean:4056489950851', '10 Oua L Sol', 'pcs', 4),
      makeCandidate('ean:5941876101727', 'La Provincia Oua Gaini', 'pcs', 2),
      makeCandidate('ean:5941819001459', 'Agroland Oua Curcubeu', 'pcs', 1),
      makeCandidate('ean:6420534000057', 'Albert 10Oua M Aer Liber', 'pcs', 1),
      makeCandidate('ean:4056489950837', '30 Oua M sol', 'pcs', 1),
      makeCandidate('ean:20679071', 'Spaghete cu ou', 'pcs', 2),
      makeCandidate('ean:4056489420507', 'Paste proaspete cu ou', 'pcs', 1),
      makeCandidate('ean:40084107', 'Kinder ou cu surpriza', 'pcs', 1),
      makeCandidate('ean:6425756602218', 'Bomba baie ou de dino', 'pcs', 1),
    ];

    const plan = buildProductClusterPlan(candidates);
    expect(plan.keyToClusterRep.get('ean:5941876101727')).toBe('ean:4056489950851');
    expect(plan.keyToClusterRep.get('ean:5941819001459')).toBe('ean:4056489950851');
    expect(plan.keyToClusterRep.get('ean:6420534000057')).toBe('ean:4056489950851');
    expect(plan.keyToClusterRep.get('ean:4056489950837')).toBe('ean:4056489950851');
    expect(plan.clusterDisplayName.get('ean:4056489950851')).toBe('Oua');
    expect(plan.clusterMethodByRep.get('ean:4056489950851')).toBe('staple_family');

    // Non-egg items MUST remain completely separate
    expect(plan.keyToClusterRep.get('ean:20679071')).toBe('ean:20679071');
    expect(plan.keyToClusterRep.get('ean:4056489420507')).toBe('ean:4056489420507');
    expect(plan.keyToClusterRep.get('ean:40084107')).toBe('ean:40084107');
    expect(plan.keyToClusterRep.get('ean:6425756602218')).toBe('ean:6425756602218');
  });

  it('clusters Bread (Paine), Deli Ham (Sunca / Prosciutto), and core Cheeses (Cascaval, Telemea, Mozzarella) while keeping distinct items separate', () => {
    const candidates: ClusterCandidate[] = [
      // Bread
      makeCandidate('ean:50108', 'Paine Durum', 'pcs', 48),
      makeCandidate('ean:50596', 'Paine cu maia 20%', 'pcs', 10),
      makeCandidate('ean:4056489645641', 'Paine multiseminte', 'pcs', 9),
      makeCandidate('ean:50900', 'Painea Campionilor', 'pcs', 6),
      makeCandidate('ean:20897291', 'Sandwich Toast', 'pcs', 15),
      makeCandidate('ean:4056489081784', 'Chifle pentru hamburger', 'pcs', 4),
      // Deli Ham
      makeCandidate('ean:2511686002915', 'Sunca pulpa porc', 'kg', 12),
      makeCandidate('ean:4335619321557', 'Prosciutto Cotto', 'pcs', 6),
      makeCandidate('ean:20568825', 'Mortadella Bologna', 'pcs', 3),
      // Sliced / Hard Cheese
      makeCandidate('ean:20265816', 'Branza feliata', 'pcs', 10),
      makeCandidate('ean:20588885', 'Cascaval feliat', 'pcs', 6),
      makeCandidate('ean:20092665', 'Gouda felii', 'pcs', 5),
      makeCandidate('ean:4335619054042', 'Branza de sandvis felii', 'pcs', 3),
      makeCandidate('ean:4056489098591', 'Mascarpone', 'pcs', 5),
      // Telemea / Feta
      makeCandidate('ean:4056489083054', 'Telemea vaca', 'pcs', 11),
      makeCandidate('ean:4335619053007', 'Telemea Bio de vaca', 'pcs', 3),
      makeCandidate('ean:20776800', 'Branza Feta in saramura', 'pcs', 4),
      makeCandidate('ean:999001', 'Crema de telemea', 'pcs', 2),
      // Mozzarella
      makeCandidate('ean:999010', 'Mozzarella Classic', 'pcs', 3),
      makeCandidate('ean:999011', 'Mozzarella pentru pizza', 'pcs', 2),
      makeCandidate('ean:4056489721314', 'Burrata din lapte de biv', 'pcs', 3),
    ];

    const plan = buildProductClusterPlan(candidates);

    // Bread unified into Paine; hamburger buns stay separate
    expect(plan.keyToClusterRep.get('ean:50596')).toBe('ean:50108');
    expect(plan.keyToClusterRep.get('ean:4056489645641')).toBe('ean:50108');
    expect(plan.keyToClusterRep.get('ean:50900')).toBe('ean:50108');
    expect(plan.keyToClusterRep.get('ean:20897291')).toBe('ean:50108');
    expect(plan.clusterDisplayName.get('ean:50108')).toBe('Paine');
    expect(plan.keyToClusterRep.get('ean:4056489081784')).toBe('ean:4056489081784');

    // Ham unified into Sunca / Prosciutto; Mortadella stays separate
    expect(plan.keyToClusterRep.get('ean:4335619321557')).toBe('ean:2511686002915');
    expect(plan.clusterDisplayName.get('ean:2511686002915')).toBe('Sunca / Prosciutto');
    expect(plan.keyToClusterRep.get('ean:20568825')).toBe('ean:20568825');

    // Sliced/hard cheese unified into Cascaval / Branza Feliata; Mascarpone stays separate
    expect(plan.keyToClusterRep.get('ean:20588885')).toBe('ean:20265816');
    expect(plan.keyToClusterRep.get('ean:20092665')).toBe('ean:20265816');
    expect(plan.keyToClusterRep.get('ean:4335619054042')).toBe('ean:20265816');
    expect(plan.clusterDisplayName.get('ean:20265816')).toBe('Cascaval / Branza Feliata');
    expect(plan.keyToClusterRep.get('ean:4056489098591')).toBe('ean:4056489098591');

    // Telemea / Feta unified; Crema de telemea stays separate
    expect(plan.keyToClusterRep.get('ean:4335619053007')).toBe('ean:4056489083054');
    expect(plan.keyToClusterRep.get('ean:20776800')).toBe('ean:4056489083054');
    expect(plan.clusterDisplayName.get('ean:4056489083054')).toBe('Telemea / Feta');
    expect(plan.keyToClusterRep.get('ean:999001')).toBe('ean:999001');

    // Mozzarella + Burrata unified (including "Mozzarella pentru pizza" and "Burrata din lapte de biv")
    expect(plan.keyToClusterRep.get('ean:999011')).toBe('ean:4056489721314');
    expect(plan.keyToClusterRep.get('ean:999010')).toBe('ean:4056489721314');
    expect(plan.clusterDisplayName.get('ean:4056489721314')).toBe('Mozzarella');
  });
});


