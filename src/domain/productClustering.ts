/**
 * Deterministic Two-Stage Similar-Item Clustering Engine (ADR-03 / CUJ-03).
 *
 * Groups equivalent Lidl Romania household staples across produce varieties,
 * private-label brands, pack sizes, and barcode rotations without modifying
 * underlying receipt data:
 *
 * - Stage 1 (Fresh Produce & Egg Families): Matches Romanian/English staple head
 *   nouns (e.g., "Ardei rosu" + "Ardei capia" + "Ardei gras" -> "Ardei";
 *   "Rosii" + "Rosii cherry" -> "Rosii"; "Oua M 10 buc" + "Oua L 10 buc" -> "Oua")
 *   while protecting distinct culinary items ("Ardei iute", "Cartofi dulci",
 *   "Castraveti murati", "Sos de rosii", "Suc de mere").
 * - Stage 2 (Packaged-Goods Token Similarity): Within identical category & unit,
 *   strips supermarket brands, pack sizes, and packaging noise while guarding
 *   dietary/attribute distinctions (fat %, bio, zero/fara, plata vs minerala,
 *   coffee roast/form, meat cuts) and clusters matching token profiles via
 *   deterministic Union-Find.
 */

import type { BaseUnit, ClusteredVariant, ClusterMethod } from '../types/models';
import { normalizeTextKey } from './normalization';

export interface ClusterCandidate {
  productKey: string;
  displayName: string;
  category: string;
  unit: BaseUnit;
  purchaseCount: number;
  latestTimestamp: number;
  /** True when a cached LLM classification exists for this SKU */
  llmClassified?: boolean;
  /** Canonical staple group assigned by LLM (null = explicitly standalone/non-staple) */
  llmStapleGroup?: string | null;
}

export interface ProductClusterPlan {
  /** Maps each member productKey -> its canonical cluster representative key */
  keyToClusterRep: Map<string, string>;
  /** Clean family display title (e.g., "Ardei", "Rosii") for produce/egg family clusters */
  clusterDisplayName: Map<string, string>;
  /** Auto-grouped variants per representative key (only populated when cluster size >= 2) */
  clusterVariantsByRep: Map<string, ClusteredVariant[]>;
  /** Clustering method that formed each representative cluster */
  clusterMethodByRep: Map<string, ClusterMethod>;
}

interface StapleFamilySpec {
  id: string;
  label: string;
  headStems: readonly string[];
  allowedCategories: readonly string[];
  excludeModifiers?: readonly string[];
  /** When true, stem may appear after a brand prefix (e.g., "La Provincia Oua Gaini", "Agroland Oua Curcubeu") */
  matchAnyPosition?: boolean;
}

const STAPLE_FAMILIES: readonly StapleFamilySpec[] = [
  {
    id: 'ardei',
    label: 'Ardei',
    headStems: ['ardei'],
    allowedCategories: ['Produce'],
    excludeModifiers: ['iute', 'iuti', 'chili', 'chilli', 'jalapeno', 'habanero', 'umplut', 'umpluti', 'boia'],
  },
  {
    id: 'rosii',
    label: 'Rosii',
    headStems: ['rosii', 'rosie', 'tomate', 'tomata'],
    allowedCategories: ['Produce'],
    excludeModifiers: ['pasate', 'decojite', 'cuburi', 'uscate', 'uscat', 'bulion'],
  },
  {
    id: 'mere',
    label: 'Mere',
    headStems: ['mere', 'mar'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'cartofi',
    label: 'Cartofi',
    headStems: ['cartofi', 'cartof'],
    allowedCategories: ['Produce'],
    excludeModifiers: ['dulci', 'dulce', 'prajiti', 'prajit', 'wedges', 'pai', 'piure'],
  },
  {
    id: 'ceapa',
    label: 'Ceapa',
    headStems: ['ceapa', 'cepe'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'castraveti',
    label: 'Castraveti',
    headStems: ['castraveti', 'castravete'],
    allowedCategories: ['Produce'],
    excludeModifiers: ['murati', 'murat', 'murate', 'otet', 'saramura'],
  },
  {
    id: 'banane',
    label: 'Banane',
    headStems: ['banane', 'banana'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'morcovi',
    label: 'Morcovi',
    headStems: ['morcovi', 'morcov'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'avocado',
    label: 'Avocado',
    headStems: ['avocado'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'portocale',
    label: 'Portocale',
    headStems: ['portocale', 'portocala'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'mandarine',
    label: 'Mandarine / Clementine',
    headStems: ['mandarine', 'mandarina', 'clementine', 'clementina'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'lamai',
    label: 'Lamai',
    headStems: ['lamai', 'lamaie'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'struguri',
    label: 'Struguri',
    headStems: ['struguri', 'strugure'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'pere',
    label: 'Pere',
    headStems: ['pere', 'para'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'salata',
    label: 'Salata',
    headStems: ['salata'],
    allowedCategories: ['Produce'],
    excludeModifiers: ['icre', 'vinete', 'boeuf', 'orientala', 'ton', 'pui', 'paste'],
  },
  {
    id: 'varza',
    label: 'Varza',
    headStems: ['varza'],
    allowedCategories: ['Produce'],
    excludeModifiers: ['murata', 'murat', 'calita', 'acra'],
  },
  {
    id: 'dovlecei',
    label: 'Dovlecei',
    headStems: ['dovlecei', 'dovlecel'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'vinete',
    label: 'Vinete',
    headStems: ['vinete', 'vanata'],
    allowedCategories: ['Produce'],
    excludeModifiers: ['coapte', 'salata', 'zacusca'],
  },
  {
    id: 'ciuperci',
    label: 'Ciuperci',
    headStems: ['ciuperci', 'ciuperca'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'usturoi',
    label: 'Usturoi',
    headStems: ['usturoi'],
    allowedCategories: ['Produce'],
    excludeModifiers: ['granulat', 'pudra', 'sos', 'mujdei'],
  },
  {
    id: 'capsuni',
    label: 'Capsuni',
    headStems: ['capsuni', 'capsuna'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'afine',
    label: 'Afine',
    headStems: ['afine', 'afina'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'zmeura',
    label: 'Zmeura',
    headStems: ['zmeura'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'piersici',
    label: 'Piersici / Nectarine',
    headStems: ['piersici', 'piersica', 'nectarine', 'nectarina'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'prune',
    label: 'Prune',
    headStems: ['prune', 'pruna'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'cirese',
    label: 'Cirese',
    headStems: ['cirese', 'cireasa'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'pepene',
    label: 'Pepene',
    headStems: ['pepene', 'pepeni'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'spanac',
    label: 'Spanac',
    headStems: ['spanac'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'rucola',
    label: 'Rucola',
    headStems: ['rucola'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'broccoli',
    label: 'Broccoli',
    headStems: ['broccoli'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'conopida',
    label: 'Conopida',
    headStems: ['conopida'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'ridichi',
    label: 'Ridichi',
    headStems: ['ridichi', 'ridiche'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'sfecla',
    label: 'Sfecla',
    headStems: ['sfecla'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'telina',
    label: 'Telina',
    headStems: ['telina'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'praz',
    label: 'Praz',
    headStems: ['praz'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'patrunjel',
    label: 'Patrunjel',
    headStems: ['patrunjel'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'marar',
    label: 'Marar',
    headStems: ['marar'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'busuioc',
    label: 'Busuioc',
    headStems: ['busuioc'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'kiwi',
    label: 'Kiwi',
    headStems: ['kiwi'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'mango',
    label: 'Mango',
    headStems: ['mango'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'ananas',
    label: 'Ananas',
    headStems: ['ananas'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'rodie',
    label: 'Rodie',
    headStems: ['rodie', 'rodii'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'grapefruit',
    label: 'Grapefruit',
    headStems: ['grapefruit', 'grepfrut'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'lime',
    label: 'Lime',
    headStems: ['lime'],
    allowedCategories: ['Produce'],
  },
  {
    id: 'oua',
    label: 'Oua',
    headStems: ['oua', 'eggs', 'egg'],
    allowedCategories: ['Eggs'],
    matchAnyPosition: true,
    excludeModifiers: [
      'ciocolata',
      'cioc',
      'kinder',
      'surpriza',
      'surp',
      'vopsea',
      'paste',
      'spaghete',
      'taitei',
      'fidea',
      'maioneza',
      'bomba',
      'baie',
    ],
  },
  {
    id: 'paine',
    label: 'Paine',
    headStems: ['paine', 'painea', 'franzela', 'toast', 'ciabatta'],
    allowedCategories: ['Bakery'],
    matchAnyPosition: true,
    excludeModifiers: [
      'pesmet',
      'crutoane',
      'prajitor',
      'burger',
      'hamburger',
      'hotdog',
      'croissant',
      'cozonac',
      'chec',
      'crocanta',
      'crocante',
    ],
  },
  {
    id: 'sunca',
    label: 'Sunca / Prosciutto',
    headStems: ['sunca', 'prosciutto', 'jambon'],
    allowedCategories: ['Meat & Fish'],
    matchAnyPosition: true,
    excludeModifiers: [
      'pizza',
      'paste',
      'sandwich',
      'sandvis',
      'salata',
      'pate',
      'foietaj',
      'covrig',
    ],
  },
  {
    id: 'cascaval',
    label: 'Cascaval / Branza Feliata',
    headStems: ['cascaval', 'gouda', 'edam', 'cheddar', 'emmental'],
    allowedCategories: ['Dairy'],
    matchAnyPosition: true,
    excludeModifiers: [
      'pane',
      'pizza',
      'covrig',
      'pateu',
      'foietaj',
      'paste',
      'burger',
      'sticks',
    ],
  },
  {
    id: 'telemea',
    label: 'Telemea / Feta',
    headStems: ['telemea', 'feta'],
    allowedCategories: ['Dairy'],
    matchAnyPosition: true,
    excludeModifiers: ['crema', 'foietaj', 'covrig', 'salata', 'pateu'],
  },
  {
    id: 'mozzarella',
    label: 'Mozzarella',
    headStems: ['mozzarella', 'mozarella', 'burrata'],
    allowedCategories: ['Dairy'],
    matchAnyPosition: true,
    excludeModifiers: ['sticks', 'pane', 'paste', 'salata', 'sandvis', 'sandwich'],
  },
];

const STEM_TO_FAMILY = new Map<string, StapleFamilySpec>();
for (const fam of STAPLE_FAMILIES) {
  for (const stem of fam.headStems) {
    STEM_TO_FAMILY.set(stem, fam);
  }
}

const GLOBAL_PROCESSED_EXCLUDES = new Set([
  'suc',
  'sos',
  'pasta',
  'bulion',
  'gem',
  'dulceata',
  'compot',
  'sirop',
  'chips',
  'congelat',
  'congelata',
  'congelati',
  'congelate',
  'uscat',
  'uscata',
  'uscati',
  'uscate',
  'conserva',
  'murat',
  'murata',
  'murati',
  'murate',
  'otet',
  'prajitura',
  'tarta',
  'placinta',
  'biscuiti',
  'ciocolata',
  'bomboane',
  'inghetata',
  'iaurt',
  'lapte',
  'crema',
  'supa',
  'ciorba',
  'tocana',
  'zacusca',
  'ketchup',
  'pesto',
  'piure',
  'pudra',
  'faina',
  'ulei',
  'ceai',
  'infuzie',
  'bere',
  'vin',
  'cidru',
  'lichior',
]);

const BRAND_NOISE_TOKENS = new Set([
  'pilos',
  'milbona',
  'bellarom',
  'solevita',
  'saguaro',
  'freeway',
  'alesto',
  'tastino',
  'maribel',
  'favorina',
  'crownfield',
  'combino',
  'baroni',
  'culinea',
  'freshona',
  'pikok',
  'dulano',
  'floralys',
  'w5',
  'cien',
  'lupilu',
  'deluxe',
  'italiamo',
  'eridanous',
  'vitasia',
  'camara',
  'noastra',
  'chef',
  'select',
  'lidl',
  'vemondo',
  'napolact',
  'zuzu',
  'olympus',
  'danone',
  'hochland',
  'dorna',
  'borsec',
  'bucovina',
  'aqua',
  'carpatica',
  'jacobs',
  'lavazza',
  'tchibo',
  'piata',
  'piatalidl',
]);

const PACKAGING_FILLER_TOKENS = new Set([
  'punga',
  'plasa',
  'caserola',
  'tava',
  'cutie',
  'sticla',
  'pet',
  'doza',
  'borcan',
  'buc',
  'bucati',
  'pcs',
  'role',
  'plicuri',
  'vrac',
  'xl',
  'xxl',
  'cal',
  'calitatea',
  'de',
  'cu',
  'la',
  'in',
  'din',
  'si',
  'pe',
  'pentru',
  'proaspat',
  'proaspata',
  'proaspete',
  'feliat',
  'feliata',
  'feliate',
  'romanesc',
  'romaneasca',
  'romanesti',
  'uht',
  'grasime',
  'gr',
  'ml',
  'kg',
  'l',
  'g',
  'x',
]);

/**
 * Tokens that distinguish meaningfully different packaged products in Stage 2
 * (e.g., Bio vs conventional dairy, flat vs sparkling water, sugar-free vs regular,
 * coffee beans vs ground vs capsules, chicken breast vs thighs).
 */
const GUARDED_VARIANT_TOKENS = new Set([
  'bio',
  'eco',
  'organic',
  'zero',
  'fara',
  'lactoza',
  'gluten',
  'zahar',
  'alcool',
  'vegan',
  'light',
  'diet',
  'iute',
  'iuti',
  'picant',
  'picanta',
  'afumat',
  'afumata',
  'plata',
  'minerala',
  'carbogazoasa',
  'acidulata',
  'decofeinizata',
  'decaf',
  'instant',
  'macinata',
  'boabe',
  'capsule',
  'piept',
  'pulpe',
  'aripioare',
  'cotlet',
  'ceafa',
  'tocata',
  'ficat',
  'alba',
  'neagra',
  'integrala',
  'secara',
]);

function stripPackMeasurements(normalized: string): string {
  return normalized
    .replace(/\b\d+\s*[x]\s*\d+(?:[.,]\d+)?\s*(?:ml|l|g|gr|kg)\b/g, ' ')
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:ml|l|g|gr|kg|buc|pcs|role|plicuri)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeWithoutBrands(displayName: string): string[] {
  // Preserve decimal percentages like "3.5%" or "3,5%" and split glued egg counts like "10Oua"
  const withPreservedPercents = displayName.replace(/(\d+)[.,](\d+)\s*%/g, '$1p$2%');
  const normalized = normalizeTextKey(withPreservedPercents)
    .replace(/(\d+)p(\d+)%/g, '$1.$2%')
    .replace(/\b(\d+)(oua)\b/g, '$1 $2');
  const withoutPacks = stripPackMeasurements(normalized);
  if (!withoutPacks) return [];
  const rawTokens = withoutPacks.split(' ');
  const out: string[] = [];
  for (const tok of rawTokens) {
    if (!tok) continue;
    if (BRAND_NOISE_TOKENS.has(tok)) continue;
    // Drop pure standalone numbers (e.g., "10", "500") while keeping percentages ("3.5%", "82%")
    if (/^\d+$/.test(tok)) continue;
    out.push(tok);
  }
  return out;
}

function findMatchingFamilyForTokens(
  tokens: readonly string[],
  category: string,
): { family: StapleFamilySpec; matchIndex: number } | null {
  const headFamily = STEM_TO_FAMILY.get(tokens[0]);
  if (headFamily && headFamily.allowedCategories.includes(category)) {
    return { family: headFamily, matchIndex: 0 };
  }
  for (let i = 1; i < tokens.length; i += 1) {
    const candidate = STEM_TO_FAMILY.get(tokens[i]);
    if (
      candidate &&
      candidate.matchAnyPosition &&
      candidate.allowedCategories.includes(category)
    ) {
      return { family: candidate, matchIndex: i };
    }
  }
  return null;
}

const SLICED_CHEESE_MODIFIERS = new Set([
  'feliata',
  'feliat',
  'felii',
  'sandvis',
  'sandwich',
  'toast',
]);

const SLICED_CHEESE_EXCLUDES = new Set([
  'crema',
  'pizza',
  'covrig',
  'pateu',
  'foietaj',
  'paste',
  'pane',
  'sticks',
]);

function matchSlicedCheeseCompound(
  tokens: readonly string[],
  category: string,
): { id: string; label: string } | null {
  if (category !== 'Dairy') return null;
  if (!tokens.includes('branza')) return null;
  let hasSlicedModifier = false;
  for (const tok of tokens) {
    if (SLICED_CHEESE_EXCLUDES.has(tok)) return null;
    if (SLICED_CHEESE_MODIFIERS.has(tok)) hasSlicedModifier = true;
  }
  if (!hasSlicedModifier) return null;
  return { id: 'cascaval', label: 'Cascaval / Branza Feliata' };
}

/**
 * Stage 1: Matches a product against curated Romanian/English staple families
 * (produce, eggs, bread, deli ham, and core cheeses).
 * Rejects any disqualifying processed/culinary modifier.
 */
export function matchStapleFamily(
  displayName: string,
  category: string,
): { id: string; label: string } | null {
  const tokens = tokenizeWithoutBrands(displayName);
  if (tokens.length === 0) return null;

  const matched = findMatchingFamilyForTokens(tokens, category);
  if (matched) {
    const { family, matchIndex } = matched;
    const checkProduceExcludes = category === 'Produce';
    for (let i = 0; i < tokens.length; i += 1) {
      if (i === matchIndex) continue;
      const t = tokens[i];
      if (checkProduceExcludes && GLOBAL_PROCESSED_EXCLUDES.has(t)) return null;
      if (family.excludeModifiers && family.excludeModifiers.includes(t)) return null;
    }
    return { id: family.id, label: family.label };
  }

  return matchSlicedCheeseCompound(tokens, category);
}

export interface TokenProfile {
  headToken: string;
  coreTokens: Set<string>;
  percentTokens: Set<string>;
  guardedTokens: Set<string>;
  alphaWordCount: number;
}

/**
 * Extracts a cleaned, brand-and-pack-stripped token profile for Stage 2 packaged-goods matching.
 */
export function extractTokenProfile(displayName: string): TokenProfile {
  const tokens = tokenizeWithoutBrands(displayName);
  const orderedCore: string[] = [];
  const coreTokens = new Set<string>();
  const percentTokens = new Set<string>();
  const guardedTokens = new Set<string>();

  for (const tok of tokens) {
    if (PACKAGING_FILLER_TOKENS.has(tok)) continue;
    if (tok.endsWith('%')) {
      percentTokens.add(tok);
      coreTokens.add(tok);
      continue;
    }
    if (tok.length < 2) continue;
    if (GUARDED_VARIANT_TOKENS.has(tok)) {
      guardedTokens.add(tok);
    }
    orderedCore.push(tok);
    coreTokens.add(tok);
  }

  const headToken = orderedCore[0] ?? '';
  let alphaWordCount = 0;
  for (const tok of coreTokens) {
    if (/^[a-z]{3,}$/.test(tok)) {
      alphaWordCount += 1;
    }
  }

  return {
    headToken,
    coreTokens,
    percentTokens,
    guardedTokens,
    alphaWordCount,
  };
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const v of a) {
    if (!b.has(v)) return false;
  }
  return true;
}

/**
 * Stage 2 pairwise similarity predicate for packaged staples in the same category & unit.
 */
export function areTokenProfilesSimilar(a: TokenProfile, b: TokenProfile): boolean {
  if (a.alphaWordCount === 0 || b.alphaWordCount === 0) return false;
  if (!setsEqual(a.guardedTokens, b.guardedTokens)) return false;
  if (!setsEqual(a.percentTokens, b.percentTokens)) return false;

  // Exact normalized core token match (e.g., "Pilos Unt 82% 200g" & "Unt 82% 250g")
  if (setsEqual(a.coreTokens, b.coreTokens)) {
    return true;
  }

  // Shared head noun + strong token overlap (Jaccard >= 2/3 with >= 2 shared tokens)
  if (a.headToken.length < 3 || a.headToken !== b.headToken) {
    return false;
  }

  let shared = 0;
  for (const tok of a.coreTokens) {
    if (b.coreTokens.has(tok)) shared += 1;
  }
  if (shared < 2) return false;

  const unionSize = a.coreTokens.size + b.coreTokens.size - shared;
  if (unionSize <= 0) return false;
  return shared / unionSize >= 0.66;
}

class UnionFind {
  private readonly parent = new Map<string, string>();

  add(key: string): void {
    if (!this.parent.has(key)) {
      this.parent.set(key, key);
    }
  }

  find(key: string): string {
    const p = this.parent.get(key);
    if (!p || p === key) return key;
    const root = this.find(p);
    this.parent.set(key, root);
    return root;
  }

  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    // Deterministic root tie-break
    if (ra < rb) {
      this.parent.set(rb, ra);
    } else {
      this.parent.set(ra, rb);
    }
  }
}

function compareRepresentative(a: ClusterCandidate, b: ClusterCandidate): number {
  if (a.purchaseCount !== b.purchaseCount) {
    return b.purchaseCount - a.purchaseCount;
  }
  const aIsEan = a.productKey.startsWith('ean:');
  const bIsEan = b.productKey.startsWith('ean:');
  if (aIsEan !== bIsEan) {
    return aIsEan ? -1 : 1;
  }
  if (a.latestTimestamp !== b.latestTimestamp) {
    return b.latestTimestamp - a.latestTimestamp;
  }
  return a.productKey.localeCompare(b.productKey);
}

/**
 * Builds a deterministic, cycle-free, category-safe clustering plan for all
 * non-excluded candidates.
 */
export function buildProductClusterPlan(
  candidates: readonly ClusterCandidate[],
  excludedKeys: ReadonlySet<string> = new Set(),
): ProductClusterPlan {
  const keyToClusterRep = new Map<string, string>();
  const clusterDisplayName = new Map<string, string>();
  const clusterVariantsByRep = new Map<string, ClusteredVariant[]>();
  const clusterMethodByRep = new Map<string, ClusterMethod>();

  const eligible: ClusterCandidate[] = [];
  for (const cand of candidates) {
    keyToClusterRep.set(cand.productKey, cand.productKey);
    if (!excludedKeys.has(cand.productKey)) {
      eligible.push(cand);
    }
  }

  if (eligible.length < 2) {
    return { keyToClusterRep, clusterDisplayName, clusterVariantsByRep, clusterMethodByRep };
  }

  const uf = new UnionFind();
  for (const cand of eligible) {
    uf.add(cand.productKey);
  }

  // Stage 0 (Cached LLM Staple Groups) + Stage 1 (Deterministic Staple Family fallback)
  // Keyed by (category + normalized staple label) so newly synced unclassified SKUs join
  // an existing LLM staple group cleanly until classified, while explicit LLM `stapleGroup: null`
  // prevents Stage 1 from overriding Gemini's decision.
  const familyBuckets = new Map<
    string,
    { label: string; method: 'llm_staple_group' | 'staple_family'; members: ClusterCandidate[] }
  >();
  const stage2Candidates: ClusterCandidate[] = [];

  for (const cand of eligible) {
    const llmGroup =
      cand.llmClassified && typeof cand.llmStapleGroup === 'string'
        ? cand.llmStapleGroup.replace(/\s+/g, ' ').trim()
        : '';

    if (llmGroup) {
      const normGroup = normalizeTextKey(llmGroup);
      const bucketId = `${cand.category}::${normGroup}`;
      const existing = familyBuckets.get(bucketId);
      if (existing) {
        existing.members.push(cand);
        existing.method = 'llm_staple_group';
      } else {
        familyBuckets.set(bucketId, {
          label: llmGroup,
          method: 'llm_staple_group',
          members: [cand],
        });
      }
      continue;
    }

    if (cand.llmClassified) {
      // Explicitly marked standalone (stapleGroup: null) by LLM — skip Stage 1,
      // allow Stage 2 exact barcode-rotation dedup only.
      stage2Candidates.push(cand);
      continue;
    }

    const family = matchStapleFamily(cand.displayName, cand.category);
    if (family) {
      const bucketId = `${cand.category}::${normalizeTextKey(family.label)}`;
      const existing = familyBuckets.get(bucketId);
      if (existing) {
        existing.members.push(cand);
      } else {
        familyBuckets.set(bucketId, {
          label: family.label,
          method: 'staple_family',
          members: [cand],
        });
      }
    } else {
      stage2Candidates.push(cand);
    }
  }

  const familyMetaByKey = new Map<
    string,
    { label: string; method: 'llm_staple_group' | 'staple_family' }
  >();
  for (const group of familyBuckets.values()) {
    if (group.members.length < 2) continue;
    const anchor = group.members[0].productKey;
    for (const member of group.members) {
      uf.union(anchor, member.productKey);
      familyMetaByKey.set(member.productKey, { label: group.label, method: group.method });
    }
  }

  // Stage 2: Group packaged staples within identical (category, unit) partitions
  const partitions = new Map<string, Array<{ cand: ClusterCandidate; profile: TokenProfile }>>();
  for (const cand of stage2Candidates) {
    const partKey = `${cand.category}::${cand.unit}`;
    const profile = extractTokenProfile(cand.displayName);
    const list = partitions.get(partKey);
    if (list) {
      list.push({ cand, profile });
    } else {
      partitions.set(partKey, [{ cand, profile }]);
    }
  }

  for (const entries of partitions.values()) {
    if (entries.length < 2) continue;
    for (let i = 0; i < entries.length; i += 1) {
      for (let j = i + 1; j < entries.length; j += 1) {
        if (areTokenProfilesSimilar(entries[i].profile, entries[j].profile)) {
          uf.union(entries[i].cand.productKey, entries[j].cand.productKey);
        }
      }
    }
  }

  // Collect connected components and elect canonical representative per component
  const components = new Map<string, ClusterCandidate[]>();
  for (const cand of eligible) {
    const root = uf.find(cand.productKey);
    const list = components.get(root);
    if (list) {
      list.push(cand);
    } else {
      components.set(root, [cand]);
    }
  }

  for (const members of components.values()) {
    if (members.length < 2) continue;
    const sorted = [...members].sort(compareRepresentative);
    const rep = sorted[0];
    const familyMeta = familyMetaByKey.get(rep.productKey);
    if (familyMeta) {
      clusterDisplayName.set(rep.productKey, familyMeta.label);
      clusterMethodByRep.set(rep.productKey, familyMeta.method);
    } else {
      clusterMethodByRep.set(rep.productKey, 'token_similarity');
    }
    const variants: ClusteredVariant[] = [];
    for (const m of sorted) {
      keyToClusterRep.set(m.productKey, rep.productKey);
      variants.push({
        productKey: m.productKey,
        displayName: m.displayName,
        purchaseCount: m.purchaseCount,
      });
    }
    clusterVariantsByRep.set(rep.productKey, variants);
  }

  return { keyToClusterRep, clusterDisplayName, clusterVariantsByRep, clusterMethodByRep };
}
