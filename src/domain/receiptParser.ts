import type {
  BackupPayload,
  ProductAlias,
  Receipt,
  ReceiptItem,
  ReceiptSource,
  TrackedProduct,
} from '../types/models';
import { computeReceiptContentHash } from './entityMutations';
import { deriveProductKey, extractPackInfo } from './normalization';

export interface ParseImportResult {
  receipts: Receipt[];
  products: TrackedProduct[];
  aliases: ProductAlias[];
  nativeOnlyCount: number;
  warnings: string[];
}

function parseLocaleNumber(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : 0;
  }
  if (typeof raw !== 'string') return 0;
  const cleaned = raw
    .trim()
    .replace(/\s+/g, '')
    .replace(/[^\d,.-]/g, '');
  if (!cleaned) return 0;
  // Handle European comma decimals (e.g., "12,99" or "1.234,56")
  const hasComma = cleaned.includes(',');
  const hasDot = cleaned.includes('.');
  let normalized = cleaned;
  if (hasComma && hasDot) {
    if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
      normalized = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = cleaned.replace(/,/g, '');
    }
  } else if (hasComma) {
    normalized = cleaned.replace(',', '.');
  }
  const num = Number(normalized);
  return Number.isFinite(num) ? num : 0;
}

function toIsoDate(raw: unknown, fallbackIso: string): string {
  if (typeof raw !== 'string' || !raw.trim()) return fallbackIso;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return fallbackIso;
  return parsed.toISOString();
}

function pickFirstNonEmptyString(
  obj: Record<string, unknown>,
  keys: readonly string[],
): string {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return '';
}

function pickFirstNonEmptyArray(
  obj: Record<string, unknown>,
  keys: readonly string[],
): unknown[] {
  for (const key of keys) {
    const val = obj[key];
    if (Array.isArray(val) && val.length > 0) {
      return val;
    }
  }
  return [];
}

function computeUnitPrice(
  explicitUnitPrice: number,
  lineTotal: number,
  discount: number,
  qty: number,
): number {
  if (explicitUnitPrice > 0) return explicitUnitPrice;
  if (qty <= 0) return 0;
  return Math.round(((lineTotal + discount) / qty) * 100) / 100;
}

function extractStoreName(raw: Record<string, unknown>): string {
  const storeObj = raw.store;
  if (typeof storeObj === 'string' && storeObj.trim()) {
    return storeObj.trim();
  }
  if (typeof storeObj === 'object' && storeObj !== null) {
    const fromStoreObj = pickFirstNonEmptyString(storeObj as Record<string, unknown>, [
      'address',
      'name',
      'locality',
    ]);
    if (fromStoreObj) return fromStoreObj;
  }
  return pickFirstNonEmptyString(raw, ['storeCode', 'storeName']) || 'Lidl RO';
}

function extractCurrencyCode(raw: Record<string, unknown>): string {
  const currencyObj = raw.currency;
  if (typeof currencyObj === 'string' && currencyObj.trim()) {
    return currencyObj.trim();
  }
  if (typeof currencyObj === 'object' && currencyObj !== null) {
    const code = (currencyObj as Record<string, unknown>).code;
    if (typeof code === 'string' && code.trim()) {
      return code.trim();
    }
  }
  return 'RON';
}

function buildReceiptItem(
  index: number,
  rawName: string,
  opts: {
    barcode?: string;
    quantity: number;
    isWeight: boolean;
    unitPrice: number;
    lineTotal: number;
    discount: number;
  },
): ReceiptItem {
  const cleanRaw = rawName.trim() || `Item ${index + 1}`;
  const pack = extractPackInfo(cleanRaw, opts.isWeight);
  const qty = opts.quantity > 0 ? opts.quantity : 1;
  const discount = Math.max(0, opts.discount);
  const lineTotal = Math.max(0, opts.lineTotal);
  const unitPrice = computeUnitPrice(opts.unitPrice, lineTotal, discount, qty);

  return {
    id: `line-${index}-${deriveProductKey(cleanRaw, opts.barcode)}`,
    rawName: cleanRaw,
    displayName: pack.cleanedName,
    productKey: deriveProductKey(cleanRaw, opts.barcode),
    barcode: opts.barcode?.trim() || undefined,
    quantity: Math.round(qty * 1000) / 1000,
    isWeight: opts.isWeight,
    packSize: pack.packSize,
    unit: pack.unit,
    unitPrice: Math.round(unitPrice * 100) / 100,
    lineTotal: Math.round(lineTotal * 100) / 100,
    discount: Math.round(discount * 100) / 100,
  };
}

/**
 * Parses Lidl `htmlPrintedReceipt` markup (used by older Lidl Plus tickets and
 * HTML-enabled MLA web portals) into normalized `ReceiptItem[]`.
 */
export function parseHtmlPrintedReceipt(html: string): ReceiptItem[] {
  if (!html || !html.trim()) return [];
  const items: ReceiptItem[] = [];

  // Strategy 0: Lidl Plus v3 structured article spans with data-art-* attributes
  const dataArtSpanRegex = /<span\b([^>]*\bdata-art-description\s*=\s*["'][^"']+["'][^>]*)>/gi;
  let attrMatch: RegExpExecArray | null;
  while ((attrMatch = dataArtSpanRegex.exec(html)) !== null) {
    const attrs = attrMatch[1];
    const readAttr = (name: string): string => {
      const m = attrs.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i'));
      return m
        ? m[1]
            .replace(/&amp;/g, '&')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .trim()
        : '';
    };
    const rawName = readAttr('data-art-description');
    if (!rawName) continue;
    const barcode = readAttr('data-art-id') || undefined;
    const rawQty = readAttr('data-art-quantity');
    const qty = parseLocaleNumber(rawQty || '1') || 1;
    const unitPrice = parseLocaleNumber(readAttr('data-unit-price') || '0');
    const lineTotal =
      parseLocaleNumber(readAttr('data-art-price') || readAttr('data-line-total') || '0') ||
      Math.round(unitPrice * qty * 100) / 100;
    const isWeight = /\bkg\b/i.test(rawQty) || (qty > 0 && qty < 1 && !Number.isInteger(qty));
    items.push(
      buildReceiptItem(items.length, rawName, {
        barcode,
        quantity: qty,
        isWeight,
        unitPrice,
        lineTotal,
        discount: 0,
      }),
    );
  }
  if (items.length > 0) {
    return items;
  }

  // Strategy 1: Convert HTML blocks to lines WITHOUT splitting sibling inline <span> cells
  const plain = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:div|tr|p|li|pre)>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
  const textLines: string[] = [];
  for (const line of plain.split('\n')) {
    const trimmed = line.replace(/\s+/g, ' ').trim();
    if (trimmed) textLines.push(trimmed);
  }

  let pendingQty = 1;
  let pendingUnitPrice = 0;
  let pendingWeight = false;
  let pendingName: string | null = null;

  for (const line of textLines) {
    // Skip summary/footer lines
    if (/^(total|tva|card|numerar|rest|bon fiscal|cif|cui|subtotal|plata|lidl\s+discount|sc\s+lidl)/i.test(line)) {
      pendingQty = 1;
      pendingUnitPrice = 0;
      pendingWeight = false;
      pendingName = null;
      continue;
    }

    // Discount line attached to previous item (e.g., "Reducere Lidl Plus -2,50" or "Discount -3.00")
    const discountMatch = line.match(
      /(?:reducere|discount|cupon|lidl\s*plus|rabat).*?(-?\d+[.,]\d{2})\b/i,
    );
    if (discountMatch && items.length > 0) {
      const discVal = Math.abs(parseLocaleNumber(discountMatch[1]));
      if (discVal > 0) {
        const prev = items[items.length - 1];
        prev.discount = Math.round((prev.discount + discVal) * 100) / 100;
        prev.lineTotal = Math.max(0, Math.round((prev.lineTotal - discVal) * 100) / 100);
      }
      pendingName = null;
      continue;
    }

    // Romanian 2-line format (name on previous line, qty x unitPrice + total on this line):
    // e.g., "2,000 BUC x 6,69   13,38 B" or "0,745 KG x 7,99  5,95 B"
    const qtyWithTotalMatch = line.match(
      /^(\d+(?:[.,]\d+)?)\s*(kg|buc|l|g|x)?\s*[x×*]\s*(\d+[.,]\d{2})\s+(\d+[.,]\d{2})(?:\s*(?:RON|LEI|[A-D]))?$/i,
    );
    if (qtyWithTotalMatch && pendingName) {
      const qtyVal = parseLocaleNumber(qtyWithTotalMatch[1]) || 1;
      const isWeightVal = (qtyWithTotalMatch[2] ?? '').toLowerCase() === 'kg';
      const unitVal = parseLocaleNumber(qtyWithTotalMatch[3]);
      const totalVal = parseLocaleNumber(qtyWithTotalMatch[4]);
      if (totalVal > 0) {
        items.push(
          buildReceiptItem(items.length, pendingName, {
            quantity: qtyVal,
            isWeight: isWeightVal,
            unitPrice: unitVal > 0 ? unitVal : totalVal / qtyVal,
            lineTotal: totalVal,
            discount: 0,
          }),
        );
      }
      pendingName = null;
      pendingQty = 1;
      pendingUnitPrice = 0;
      pendingWeight = false;
      continue;
    }

    // Quantity x UnitPrice prefix line (e.g., "2 x 6,99" or "0,745 kg x 7,99")
    const qtyLineMatch = line.match(
      /^(\d+(?:[.,]\d+)?)\s*(kg|buc|x)?\s*[x×*]\s*(\d+[.,]\d{2})/i,
    );
    if (qtyLineMatch && !/[a-z]{4,}/i.test(line.replace(/kg|buc|ron|lei/gi, ''))) {
      pendingQty = parseLocaleNumber(qtyLineMatch[1]) || 1;
      pendingWeight = (qtyLineMatch[2] ?? '').toLowerCase() === 'kg';
      pendingUnitPrice = parseLocaleNumber(qtyLineMatch[3]);
      continue;
    }

    // Product + price line (e.g., "PILOS LAPTE 3.5% 1L    13,98 B" or "OUA PROASPETE 10 BUC 12.49")
    const itemMatch = line.match(/^(.{3,}?)\s+(\d+[.,]\d{2})(?:\s*(?:RON|LEI|[A-D]))?$/i);
    if (itemMatch) {
      const namePart = itemMatch[1].trim();
      const totalVal = parseLocaleNumber(itemMatch[2]);
      if (totalVal > 0 && /[a-zA-ZăâîșțĂÂÎȘȚ]{2,}/.test(namePart)) {
        items.push(
          buildReceiptItem(items.length, namePart, {
            quantity: pendingQty,
            isWeight: pendingWeight,
            unitPrice: pendingUnitPrice > 0 ? pendingUnitPrice : totalVal / pendingQty,
            lineTotal: totalVal,
            discount: 0,
          }),
        );
        pendingName = null;
        pendingQty = 1;
        pendingUnitPrice = 0;
        pendingWeight = false;
        continue;
      }
    }

    // Standalone price line following a product name line (e.g. "13,98 B")
    const priceOnlyMatch = line.match(/^(\d+[.,]\d{2})(?:\s*(?:RON|LEI|[A-D]))?$/i);
    if (priceOnlyMatch && pendingName) {
      const totalVal = parseLocaleNumber(priceOnlyMatch[1]);
      if (totalVal > 0) {
        items.push(
          buildReceiptItem(items.length, pendingName, {
            quantity: pendingQty,
            isWeight: pendingWeight,
            unitPrice: pendingUnitPrice > 0 ? pendingUnitPrice : totalVal / pendingQty,
            lineTotal: totalVal,
            discount: 0,
          }),
        );
      }
      pendingName = null;
      pendingQty = 1;
      pendingUnitPrice = 0;
      pendingWeight = false;
      continue;
    }

    // Candidate product name line for 2-line Romanian fiscal receipt format
    if (/[a-zA-ZăâîșțĂÂÎȘȚ]{3,}/.test(line) && !/^\d{2}[./-]\d{2}[./-]\d{2,4}/.test(line)) {
      pendingName = line;
    }
  }

  return items;
}

/**
 * Parses a single Lidl Plus mobile API ticket JSON object (`tickets.lidlplus.com/api/v2` or `v3`).
 */
export function parseLidlPlusTicket(
  rawInput: Record<string, unknown>,
  source: ReceiptSource,
  now: number,
): Receipt {
  // Unwrap nested `ticket` wrapper if an endpoint returns `{ ticket: { itemsLine, ... } }`
  const raw: Record<string, unknown> =
    typeof rawInput.ticket === 'object' && rawInput.ticket !== null && !Array.isArray(rawInput.ticket)
      ? { ...rawInput, ...(rawInput.ticket as Record<string, unknown>) }
      : rawInput;

  const fallbackIso = new Date(now).toISOString();
  const sourceId = pickFirstNonEmptyString(raw, ['id']) || undefined;
  const purchasedAt = toIsoDate(raw.date ?? raw.purchasedAt, fallbackIso);
  const storeName = extractStoreName(raw);
  const currency = extractCurrencyCode(raw);

  let items: ReceiptItem[] = [];
  const rawLines = pickFirstNonEmptyArray(raw, [
    'itemsLine',
    'items',
    'lines',
    'articles',
    'products',
    'ticketLines',
  ]);

  if (rawLines.length > 0) {
    items = rawLines
      .filter((l): l is Record<string, unknown> => {
        if (typeof l !== 'object' || l === null) return false;
        const rec = l as Record<string, unknown>;
        // Skip negative-amount voucher/return/SGR-credit lines (e.g. originalAmount: "-6,50")
        const rawOrig = rec.originalAmount ?? rec.extendedAmount ?? rec.lineTotal;
        if (rawOrig !== undefined && parseLocaleNumber(rawOrig) < 0) return false;
        return true;
      })
      .map((line, idx) => {
        const rawName =
          pickFirstNonEmptyString(line, ['name', 'description', 'rawName', 'displayName']) ||
          `Item ${idx + 1}`;
        const barcode = pickFirstNonEmptyString(line, ['codeInput', 'barcode']) || undefined;
        const isWeight = Boolean(line.isWeight);
        const qty = parseLocaleNumber(line.quantity ?? 1) || 1;
        const unitPrice = parseLocaleNumber(line.currentUnitPrice ?? line.unitPrice ?? 0);
        const originalAmount = parseLocaleNumber(line.originalAmount ?? line.lineTotal ?? unitPrice * qty);

        let discount = parseLocaleNumber(line.discount ?? 0);
        if (Array.isArray(line.discounts)) {
          for (const d of line.discounts) {
            if (typeof d === 'object' && d !== null) {
              discount += Math.abs(parseLocaleNumber((d as Record<string, unknown>).amount));
            }
          }
        }
        const paidTotal =
          line.extendedAmount !== undefined
            ? parseLocaleNumber(line.extendedAmount)
            : Math.max(0, originalAmount - discount);

        return buildReceiptItem(idx, rawName, {
          barcode,
          quantity: qty,
          isWeight,
          unitPrice,
          lineTotal: paidTotal,
          discount,
        });
      });
  } else {
    const htmlSource = pickFirstNonEmptyString(raw, [
      'htmlPrintedReceipt',
      'html',
      'printedReceipt',
    ]);
    if (htmlSource) {
      items = parseHtmlPrintedReceipt(htmlSource);
    }
  }

  const computedTotal = items.reduce((acc, it) => acc + it.lineTotal, 0);
  const computedDiscount = items.reduce((acc, it) => acc + it.discount, 0);
  const totalAmount =
    raw.totalAmount !== undefined
      ? parseLocaleNumber(raw.totalAmount)
      : Math.round(computedTotal * 100) / 100;
  const totalDiscount =
    raw.totalDiscount !== undefined
      ? Math.abs(parseLocaleNumber(raw.totalDiscount))
      : Math.round(computedDiscount * 100) / 100;
  const articlesCount =
    typeof raw.articlesCount === 'number' && raw.articlesCount > 0
      ? raw.articlesCount
      : items.length;

  const isNativeOnlySummary = items.length === 0 && articlesCount > 0;

  const base = {
    sourceId,
    purchasedAt,
    storeName: storeName || 'Lidl RO',
    totalAmount: Math.round(totalAmount * 100) / 100,
    articlesCount,
    items,
  };
  const contentHash = computeReceiptContentHash(base);

  return {
    id: sourceId ? `lidl-${sourceId}` : contentHash,
    sourceId,
    contentHash,
    purchasedAt,
    storeName: base.storeName,
    currency,
    totalAmount: base.totalAmount,
    totalDiscount: Math.round(totalDiscount * 100) / 100,
    articlesCount,
    items,
    isNativeOnlySummary,
    source,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Parses a Lidl RO MLA web summary item (`www.lidl.ro/mre/api/v1/tickets`) combined
 * with an optional detail payload (`{ type, ticket: { htmlPrintedReceipt, ... } }`).
 */
export function parseLidlMlaTicket(
  summary: Record<string, unknown>,
  detail: Record<string, unknown> | undefined,
  now: number,
): Receipt {
  const ticketObj =
    detail && typeof detail.ticket === 'object' && detail.ticket !== null
      ? (detail.ticket as Record<string, unknown>)
      : undefined;

  const html =
    ticketObj && typeof ticketObj.htmlPrintedReceipt === 'string'
      ? ticketObj.htmlPrintedReceipt
      : undefined;

  const items = html ? parseHtmlPrintedReceipt(html) : [];
  const detailType = typeof detail?.type === 'number' ? detail.type : undefined;
  const isNativeOnlySummary =
    items.length === 0 && (detailType === 0 || summary.isHtml === false);

  const sourceId = typeof summary.id === 'string' ? summary.id : undefined;
  const purchasedAt = toIsoDate(summary.date ?? ticketObj?.date, new Date(now).toISOString());
  const storeName =
    typeof summary.store === 'string' && summary.store.trim()
      ? summary.store.trim()
      : 'Lidl RO';
  const totalAmount = parseLocaleNumber(summary.totalAmount ?? ticketObj?.totalAmount ?? 0);
  const articlesCount =
    typeof summary.articlesCount === 'number' ? summary.articlesCount : items.length;
  const totalDiscount = items.reduce((acc, it) => acc + it.discount, 0);

  const base = {
    sourceId,
    purchasedAt,
    storeName,
    totalAmount: Math.round(totalAmount * 100) / 100,
    articlesCount,
    items,
  };
  const contentHash = computeReceiptContentHash(base);

  return {
    id: sourceId ? `lidl-${sourceId}` : contentHash,
    sourceId,
    contentHash,
    purchasedAt,
    storeName,
    currency: 'RON',
    totalAmount: base.totalAmount,
    totalDiscount: Math.round(totalDiscount * 100) / 100,
    articlesCount,
    items,
    isNativeOnlySummary,
    source: 'lidl_mla_web',
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Parses arbitrary user-supplied JSON or HTML text from the Import screen:
 * - Full `receipt-monitor-backup` export
 * - Lidl Plus ticket JSON (single object or array)
 * - Lidl RO MLA `/mre/api/v1/tickets` paginated `{ items: [...] }` response
 * - Lidl RO MLA ticket detail `{ type, ticket }`
 * - Raw HTML printed receipt markup
 */
export function parseReceiptImportText(
  rawText: string,
  now: number = Date.now(),
): ParseImportResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { receipts: [], products: [], aliases: [], nativeOnlyCount: 0, warnings: ['Input is empty.'] };
  }

  // Raw HTML receipt fallback
  if (trimmed.startsWith('<')) {
    const items = parseHtmlPrintedReceipt(trimmed);
    if (items.length === 0) {
      return {
        receipts: [],
        products: [],
        aliases: [],
        nativeOnlyCount: 0,
        warnings: ['Could not extract any itemized products from HTML input.'],
      };
    }
    const totalAmount = Math.round(items.reduce((s, it) => s + it.lineTotal, 0) * 100) / 100;
    const totalDiscount = Math.round(items.reduce((s, it) => s + it.discount, 0) * 100) / 100;
    const purchasedAt = new Date(now).toISOString();
    const contentHash = computeReceiptContentHash({
      purchasedAt,
      storeName: 'Lidl RO',
      totalAmount,
      articlesCount: items.length,
      items,
    });
    return {
      receipts: [
        {
          id: contentHash,
          contentHash,
          purchasedAt,
          storeName: 'Lidl RO',
          currency: 'RON',
          totalAmount,
          totalDiscount,
          articlesCount: items.length,
          items,
          isNativeOnlySummary: false,
          source: 'json_import',
          createdAt: now,
          updatedAt: now,
        },
      ],
      products: [],
      aliases: [],
      nativeOnlyCount: 0,
      warnings: [],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      receipts: [],
      products: [],
      aliases: [],
      nativeOnlyCount: 0,
      warnings: ['Invalid JSON syntax. Paste a Lidl Plus JSON receipt, MLA response, or backup file.'],
    };
  }

  // 1. Receipt Monitor Backup format
  if (
    typeof parsed === 'object' &&
    parsed !== null &&
    (parsed as Partial<BackupPayload>).format === 'receipt-monitor-backup'
  ) {
    const backup = parsed as Partial<BackupPayload>;
    const receipts = Array.isArray(backup.receipts) ? backup.receipts : [];
    const products = Array.isArray(backup.products) ? backup.products : [];
    const aliases = Array.isArray(backup.aliases) ? backup.aliases : [];
    return {
      receipts,
      products,
      aliases,
      nativeOnlyCount: receipts.filter((r) => r.isNativeOnlySummary).length,
      warnings: [],
    };
  }

  // 2. Wrapper objects: { receipts: [...] } or Lidl MLA paginated { page, size, totalCount, items: [...] }
  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.receipts)) {
      return parseReceiptArray(obj.receipts, 'json_import', now);
    }
    if (Array.isArray(obj.items) && !Array.isArray(obj.itemsLine) && typeof obj.totalCount === 'number') {
      const receipts = obj.items
        .filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null)
        .map((item) => parseLidlMlaTicket(item, undefined, now));
      const nativeOnlyCount = receipts.filter((r) => r.isNativeOnlySummary).length;
      const warnings =
        nativeOnlyCount > 0
          ? [
              `${nativeOnlyCount} receipt(s) are Lidl RO web summaries (isHtml=false / NATIVE) without itemized lines. Use Lidl Plus mobile sync for item-level depletion forecasts.`,
            ]
          : [];
      return { receipts, products: [], aliases: [], nativeOnlyCount, warnings };
    }
    if (typeof obj.type === 'number' && typeof obj.ticket === 'object' && obj.ticket !== null) {
      const ticket = obj.ticket as Record<string, unknown>;
      const receipt = parseLidlMlaTicket(ticket, obj, now);
      return {
        receipts: [receipt],
        products: [],
        aliases: [],
        nativeOnlyCount: receipt.isNativeOnlySummary ? 1 : 0,
        warnings: receipt.isNativeOnlySummary
          ? ['This Lidl RO web receipt is NATIVE-only (type=0) and contains no itemized lines.']
          : [],
      };
    }
    const single = parseLidlPlusTicket(obj, 'json_import', now);
    return {
      receipts: [single],
      products: [],
      aliases: [],
      nativeOnlyCount: single.isNativeOnlySummary ? 1 : 0,
      warnings: [],
    };
  }

  if (Array.isArray(parsed)) {
    return parseReceiptArray(parsed, 'json_import', now);
  }

  return {
    receipts: [],
    products: [],
    aliases: [],
    nativeOnlyCount: 0,
    warnings: ['Unrecognized JSON structure.'],
  };
}

function parseReceiptArray(
  arr: unknown[],
  source: ReceiptSource,
  now: number,
): ParseImportResult {
  const receipts: Receipt[] = [];
  for (const entry of arr) {
    if (typeof entry !== 'object' || entry === null) continue;
    const obj = entry as Record<string, unknown>;
    if (typeof obj.contentHash === 'string' && Array.isArray(obj.items)) {
      receipts.push(obj as unknown as Receipt);
    } else if (typeof obj.isHtml === 'boolean' && !Array.isArray(obj.itemsLine)) {
      receipts.push(parseLidlMlaTicket(obj, undefined, now));
    } else {
      receipts.push(parseLidlPlusTicket(obj, source, now));
    }
  }
  const nativeOnlyCount = receipts.filter((r) => r.isNativeOnlySummary).length;
  return {
    receipts,
    products: [],
    aliases: [],
    nativeOnlyCount,
    warnings:
      nativeOnlyCount > 0
        ? [`${nativeOnlyCount} receipt(s) have no itemized lines (NATIVE-only summaries).`]
        : [],
  };
}

/**
 * Builds a manual quick-purchase receipt for a single restocked household staple.
 */
export function buildManualPurchaseReceipt(
  itemName: string,
  quantity: number,
  unitPrice: number,
  purchasedAtIso: string,
  now: number = Date.now(),
): Receipt {
  const safeQty = Math.max(0.1, Number.isFinite(quantity) ? quantity : 1);
  const safePrice = Math.max(0, Number.isFinite(unitPrice) ? unitPrice : 0);
  const lineTotal = Math.round(safeQty * safePrice * 100) / 100;
  const item = buildReceiptItem(0, itemName, {
    quantity: safeQty,
    isWeight: false,
    unitPrice: safePrice,
    lineTotal,
    discount: 0,
  });

  const base = {
    purchasedAt: toIsoDate(purchasedAtIso, new Date(now).toISOString()),
    storeName: 'Manual Entry',
    totalAmount: lineTotal,
    articlesCount: 1,
    items: [item],
  };
  const contentHash = computeReceiptContentHash(base);

  return {
    id: `manual-${now}-${contentHash.slice(-6)}`,
    contentHash,
    purchasedAt: base.purchasedAt,
    storeName: base.storeName,
    currency: 'RON',
    totalAmount: lineTotal,
    totalDiscount: 0,
    articlesCount: 1,
    items: [item],
    isNativeOnlySummary: false,
    source: 'manual',
    createdAt: now,
    updatedAt: now,
  };
}
