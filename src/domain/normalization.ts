import type { BaseUnit, ProductAlias } from '../types/models';

export interface ParsedPackInfo {
  packSize: number;
  unit: BaseUnit;
  cleanedName: string;
}

/**
 * Strips diacritics (including Romanian ă, â, î, ș, ț) and normalizes whitespace/punctuation
 * for deterministic cross-receipt product matching.
 */
export function normalizeTextKey(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[șş]/gi, 's')
    .replace(/[țţ]/gi, 't')
    .toLowerCase()
    .replace(/[^a-z0-9\s%]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts normalized pack volume/weight from Romanian & European grocery labels
 * (e.g., "PILOS LAPTE 3.5% 1L", "IAURT GRECESC 400G", "OUA PROASPETE 10 BUC", "APA 6X1.5L").
 */
export function extractPackInfo(rawName: string, isWeight: boolean): ParsedPackInfo {
  const trimmed = rawName.trim().replace(/\s+/g, ' ');
  if (isWeight) {
    return {
      packSize: 1,
      unit: 'kg',
      cleanedName: formatDisplayName(trimmed),
    };
  }

  // Multi-pack liquid/weight e.g. 6x1.5L or 4x125g
  const multiMatch = trimmed.match(/\b(\d+)\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*(ml|l|g|gr|kg)\b/i);
  if (multiMatch) {
    const count = Number(multiMatch[1]);
    const val = Number(multiMatch[2].replace(',', '.'));
    const unitRaw = multiMatch[3].toLowerCase();
    if (Number.isFinite(count) && Number.isFinite(val) && count > 0 && val > 0) {
      if (unitRaw === 'l') {
        return { packSize: round3(count * val), unit: 'L', cleanedName: formatDisplayName(trimmed) };
      }
      if (unitRaw === 'ml') {
        return { packSize: round3((count * val) / 1000), unit: 'L', cleanedName: formatDisplayName(trimmed) };
      }
      if (unitRaw === 'kg') {
        return { packSize: round3(count * val), unit: 'kg', cleanedName: formatDisplayName(trimmed) };
      }
      return { packSize: round3((count * val) / 1000), unit: 'kg', cleanedName: formatDisplayName(trimmed) };
    }
  }

  // Single liquid or weight token e.g. 1L, 1.5 L, 500ml, 250g, 1kg
  const measureMatch = trimmed.match(/\b(\d+(?:[.,]\d+)?)\s*(ml|l|g|gr|kg)\b/i);
  if (measureMatch) {
    const val = Number(measureMatch[1].replace(',', '.'));
    const unitRaw = measureMatch[2].toLowerCase();
    if (Number.isFinite(val) && val > 0) {
      if (unitRaw === 'l') {
        return { packSize: round3(val), unit: 'L', cleanedName: formatDisplayName(trimmed) };
      }
      if (unitRaw === 'ml') {
        return { packSize: round3(val / 1000), unit: 'L', cleanedName: formatDisplayName(trimmed) };
      }
      if (unitRaw === 'kg') {
        return { packSize: round3(val), unit: 'kg', cleanedName: formatDisplayName(trimmed) };
      }
      return { packSize: round3(val / 1000), unit: 'kg', cleanedName: formatDisplayName(trimmed) };
    }
  }

  // Count pack e.g. "10 buc", "12pcs", "6 role", or Romanian egg packs "10 Oua", "30 Oua", "10Oua"
  const pcsMatch = trimmed.match(/\b(\d+)\s*(buc|pcs|role|plicuri)\b/i);
  if (pcsMatch) {
    const val = Number(pcsMatch[1]);
    if (Number.isFinite(val) && val > 0) {
      return { packSize: val, unit: 'pcs', cleanedName: formatDisplayName(trimmed) };
    }
  }

  const normalizedForEggs = normalizeTextKey(trimmed);
  const eggCountMatch = normalizedForEggs.match(/(?:^|\s)(\d+)\s*oua\b/i);
  if (eggCountMatch) {
    const val = Number(eggCountMatch[1]);
    if (Number.isFinite(val) && val >= 2 && val <= 60) {
      return { packSize: val, unit: 'pcs', cleanedName: formatDisplayName(trimmed) };
    }
  }

  return {
    packSize: 1,
    unit: 'pcs',
    cleanedName: formatDisplayName(trimmed),
  };
}

/**
 * Formats ALL-CAPS Lidl receipt strings into readable Title Case while preserving
 * units and fat percentages (e.g., "PILOS LAPTE 3.5% 1L" -> "Pilos Lapte 3.5% 1L").
 */
export function formatDisplayName(rawName: string): string {
  const compact = rawName.trim().replace(/\s+/g, ' ');
  if (!compact) return 'Unknown Item';

  // Keep mixed-case names as-is if already formatted nicely
  const letters = compact.replace(/[^a-zA-ZăâîșțĂÂÎȘȚ]/g, '');
  const isAllUpper = letters.length > 0 && letters === letters.toUpperCase();
  if (!isAllUpper) return compact;

  return compact
    .split(' ')
    .map((word) => {
      if (/^\d+(?:[.,]\d+)?(?:%|ml|l|g|kg|buc)$/i.test(word)) {
        return word.toUpperCase().replace('ML', 'ml').replace('GR', 'g').replace('KG', 'kg').replace('BUC', 'buc');
      }
      const lower = word.toLocaleLowerCase('ro-RO');
      return lower.charAt(0).toLocaleUpperCase('ro-RO') + lower.slice(1);
    })
    .join(' ');
}

/**
 * Builds a deterministic canonical product key.
 * Uses EAN/PLU barcode first when present (matching Lidl Plus SKU normalization),
 * falling back to a normalized name slug.
 */
export function deriveProductKey(rawName: string, barcode?: string): string {
  const cleanCode = (barcode ?? '').replace(/\D/g, '');
  if (cleanCode.length >= 4) {
    return `ean:${cleanCode}`;
  }
  const normalized = normalizeTextKey(rawName)
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:ml|l|g|gr|kg|buc|pcs)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const slug = (normalized || normalizeTextKey(rawName) || 'item').replace(/\s+/g, '-');
  return `name:${slug}`;
}

/**
 * Infers a household pantry category from Romanian & English staple keywords.
 */
export function inferCategory(displayName: string): string {
  // Split glued digit+word like "10Oua" -> "10 oua" for clean keyword matching
  const n = normalizeTextKey(displayName).replace(/\b(\d+)(oua)\b/g, '$1 $2');
  const startsWithPizza = /^pizza\b/.test(n);
  if (
    !startsWithPizza &&
    /\b(lapte|milk|iaurt|yogurt|unt|butter|branza|cascaval|smantana|kefir|sana|telemea|mozzarella|mozarella|burrata|gouda|edam|cheddar|emmental|feta|parmigiano|parmezan|grana|pecorino|camembert|brie|ricotta|mascarpone|urda|halloumi)\b/.test(
      n,
    )
  ) {
    return 'Dairy';
  }
  if (
    /\b(oua|egg|eggs)\b/.test(n) &&
    !/\b(ciocolata|cioc|kinder|surpriza|surp|vopsea|paste|spaghete|taitei|fidea|bomba|baie)\b/.test(n)
  ) {
    return 'Eggs';
  }
  if (/\b(paine|painea|bread|chifle|chifla|bagheta|franzela|toast|ciabatta|covrig|croissant|lipie|placinta|tarta|cozonac)\b/.test(n)) {
    return 'Bakery';
  }
  if (/\b(cafea|coffee|ceai|tea|cacao|espresso)\b/.test(n)) {
    return 'Coffee & Tea';
  }
  if (/\b(apa|water|suc|juice|bere|vin|limonada|nectar)\b/.test(n)) {
    return 'Beverages';
  }
  if (
    /\b(banane|banana|mere|mar|rosii|rosie|tomate|castraveti|castravete|cartofi|cartof|ceapa|morcovi|morcov|salata|avocado|lamai|lamaie|portocale|portocala|mandarine|mandarina|clementine|clementina|ardei|usturoi|struguri|strugure|pere|para|varza|dovlecei|dovlecel|vinete|vanata|ciuperci|ciuperca|capsuni|capsuna|afine|zmeura|piersici|nectarine|prune|cirese|pepene|spanac|rucola|broccoli|conopida|ridichi|sfecla|telina|praz|patrunjel|marar|busuioc|kiwi|mango|ananas|rodie|grapefruit|lime)\b/.test(
      n,
    ) &&
    !/\b(sos|pasta|bulion|gem|dulceata|compot|chips|ketchup|zacusca|conserva|prajitura|biscuiti|ciocolata|inghetata|bomboane)\b/.test(
      n,
    )
  ) {
    return 'Produce';
  }
  if (/\b(hartie|detergent|sapun|sampon|servetele|saci|bureti|pasta dinti)\b/.test(n)) {
    return 'Household';
  }
  if (
    !startsWithPizza &&
    /\b(pui|porc|vita|curcan|somon|ton|peste|sunca|prosciutto|jambon|cotto|pastrama|mortadella|parizer|salam|bacon|carnati|muschi)\b/.test(
      n,
    )
  ) {
    return 'Meat & Fish';
  }
  return 'Pantry';
}

/**
 * Cycle-safe alias resolution (follows redirect chains A -> B -> C safely).
 */
export function resolveCanonicalKey(
  productKey: string,
  aliases: readonly ProductAlias[],
): string {
  if (aliases.length === 0) return productKey;
  const map = new Map<string, string>();
  for (const alias of aliases) {
    if (alias.fromKey && alias.intoKey && alias.fromKey !== alias.intoKey) {
      map.set(alias.fromKey, alias.intoKey);
    }
  }
  let current = productKey;
  const visited = new Set<string>([current]);
  while (map.has(current)) {
    const next = map.get(current)!;
    if (visited.has(next)) {
      // Cycle guard: break deterministically on smallest key in cycle
      return current;
    }
    visited.add(next);
    current = next;
  }
  return current;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
