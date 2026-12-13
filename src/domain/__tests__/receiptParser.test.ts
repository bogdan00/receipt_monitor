import { describe, expect, it } from 'vitest';
import {
  buildManualPurchaseReceipt,
  parseHtmlPrintedReceipt,
  parseLidlMlaTicket,
  parseLidlPlusTicket,
  parseReceiptImportText,
} from '../receiptParser';

describe('Lidl receipt parsers (Lidl Plus JSON, Lidl RO MLA, HTML & sparse schemas)', () => {
  it('parses Lidl Plus itemsLine JSON with Romanian pack sizes, barcodes, weights, and discounts', () => {
    const raw = {
      id: '260001618820261207110634',
      date: '2026-12-07T13:56:57+00:00',
      storeCode: 'Lidl București #42',
      currency: { code: 'RON' },
      totalAmount: 35.85,
      totalDiscount: 2.5,
      itemsLine: [
        {
          name: 'PILOS LAPTE 3.5% 1L',
          codeInput: '20010011',
          quantity: 2,
          isWeight: false,
          currentUnitPrice: 6.69,
          originalAmount: 13.38,
          discounts: [{ amount: 1.5 }],
        },
        {
          name: 'BANANE',
          codeInput: '20010066',
          quantity: 1.25,
          isWeight: true,
          currentUnitPrice: 7.49,
          originalAmount: 9.36,
          discounts: [],
        },
        {
          name: 'OUA PROASPETE M 10 BUC',
          codeInput: '20010022',
          quantity: 1,
          isWeight: false,
          currentUnitPrice: 15.61,
          originalAmount: 15.61,
          discounts: [{ amount: 1.0 }],
        },
        {
          name: 'VOUCHER GARANTIE SGR',
          codeInput: '99990001',
          quantity: '1',
          isWeight: false,
          currentUnitPrice: '0,00',
          originalAmount: '-6,50',
          discounts: [],
        },
      ],
    };

    const receipt = parseLidlPlusTicket(raw, 'lidl_plus_api', 1_700_000_000_000);
    expect(receipt.id).toBe('lidl-260001618820261207110634');
    expect(receipt.isNativeOnlySummary).toBe(false);
    expect(receipt.items).toHaveLength(3);
    expect(receipt.items.some((it) => /VOUCHER/i.test(it.rawName))).toBe(false);

    const milk = receipt.items[0];
    expect(milk.productKey).toBe('ean:20010011');
    expect(milk.unit).toBe('L');
    expect(milk.packSize).toBe(1);
    expect(milk.quantity).toBe(2);
    expect(milk.discount).toBe(1.5);
    expect(milk.lineTotal).toBe(11.88);

    const bananas = receipt.items[1];
    expect(bananas.unit).toBe('kg');
    expect(bananas.isWeight).toBe(true);
    expect(bananas.quantity).toBe(1.25);

    const eggs = receipt.items[2];
    expect(eggs.unit).toBe('pcs');
    expect(eggs.packSize).toBe(10);
  });

  it('flags Lidl Romania MLA type=0 (NATIVE / isHtml=false) receipts cleanly without crashing', () => {
    const summary = {
      id: '260001618820261207110634',
      date: '2026-12-07T13:56:57+00:00',
      totalAmount: 110.57,
      articlesCount: 4,
      store: 'RO-Store',
      isHtml: false,
      vendor: null,
      badges: { coupons: 0, invoice: false, returns: 0, isAvailable: true },
    };
    const detail = {
      type: 0,
      ticket: {
        id: null,
        date: '2026-12-07T13:56:57',
        codes: [],
        htmlPrintedReceipt: null,
        totalAmount: 0,
        isDeleted: false,
      },
    };

    const receipt = parseLidlMlaTicket(summary, detail, 1_700_000_000_000);
    expect(receipt.isNativeOnlySummary).toBe(true);
    expect(receipt.items).toHaveLength(0);
    expect(receipt.articlesCount).toBe(4);
    expect(receipt.totalAmount).toBe(110.57);
  });

  it('parses Romanian htmlPrintedReceipt lines including quantity multipliers and Lidl Plus discounts', () => {
    const html = `
      <div class="receipt">
        <div>2 x 6,69</div>
        <div>PILOS LAPTE 3.5% 1L 13,38 B</div>
        <div>Reducere Lidl Plus -2,00</div>
        <div>PAINE CU MAIA 500G 6,29 B</div>
        <div>TOTAL 17,67</div>
      </div>
    `;
    const items = parseHtmlPrintedReceipt(html);
    expect(items).toHaveLength(2);
    expect(items[0].displayName).toBe('Pilos Lapte 3.5% 1L');
    expect(items[0].quantity).toBe(2);
    expect(items[0].discount).toBe(2);
    expect(items[0].lineTotal).toBe(11.38);
    expect(items[1].unit).toBe('kg');
    expect(items[1].packSize).toBe(0.5);
  });

  it('tolerates sparse/legacy JSON payloads with omitted optional fields', () => {
    const sparseJson = JSON.stringify({
      date: '2026-12-01T09:00:00Z',
      itemsLine: [{ name: 'Unt 82% 200g', originalAmount: 11.99 }],
    });
    const res = parseReceiptImportText(sparseJson, 1_700_000_000_000);
    expect(res.warnings).toHaveLength(0);
    expect(res.receipts).toHaveLength(1);
    expect(res.receipts[0].notes).toBeUndefined();
    expect(res.receipts[0].sourceId).toBeUndefined();
    expect(res.receipts[0].items[0].barcode).toBeUndefined();
  });

  it('parses paginated MLA responses and warns about RO NATIVE-only items', () => {
    const mlaPage = JSON.stringify({
      page: 1,
      size: 10,
      totalCount: 2,
      items: [
        {
          id: 'T1',
          date: '2026-12-07T10:00:00Z',
          totalAmount: 42.5,
          articlesCount: 3,
          store: 'Lidl RO',
          isHtml: false,
        },
      ],
    });
    const res = parseReceiptImportText(mlaPage, 1_700_000_000_000);
    expect(res.receipts).toHaveLength(1);
    expect(res.nativeOnlyCount).toBe(1);
    expect(res.warnings[0]).toMatch(/NATIVE/i);
  });

  it('builds a valid manual quick-log purchase receipt', () => {
    const r = buildManualPurchaseReceipt('Lapte Pilos 3.5% 1L', 3, 6.69, '2026-12-07T08:00:00Z', 1_700_000_000_000);
    expect(r.source).toBe('manual');
    expect(r.totalAmount).toBe(20.07);
    expect(r.items[0].unit).toBe('L');
    expect(r.items[0].quantity).toBe(3);
  });

  it('extracts structured items from Lidl Plus v3 data-art-description HTML spans', () => {
    const v3Html = `
      <div class="ticket">
        <span class="article" data-art-description="PILOS LAPTE 3.5% 1L" data-art-id="20010011" data-art-quantity="2" data-unit-price="6,69">PILOS LAPTE</span>
        <span class="article" data-art-description="OUA PROASPETE 10 BUC" data-art-id="20010022" data-art-quantity="1" data-unit-price="12,49">OUA</span>
      </div>
    `;
    const items = parseHtmlPrintedReceipt(v3Html);
    expect(items).toHaveLength(2);
    expect(items[0].barcode).toBe('20010011');
    expect(items[0].quantity).toBe(2);
    expect(items[0].unitPrice).toBe(6.69);
    expect(items[0].lineTotal).toBe(13.38);
    expect(items[1].barcode).toBe('20010022');
    expect(items[1].unitPrice).toBe(12.49);
  });

  it('parses Romanian 2-line HTML receipts (product name line followed by qty x price total line) and nested ticket wrappers', () => {
    const roHtml = `
      <div><span>LIDL DISCOUNT SRL</span></div>
      <div><span>PILOS LAPTE 3.5% 1L</span></div>
      <div><span>2,000 BUC x 6,69</span><span>13,38 B</span></div>
      <div><span>BANANE CAL I</span></div>
      <div><span>0,850 KG x 7,99</span><span>6,79 B</span></div>
      <div><span>TOTAL 20,17</span></div>
    `;
    const wrapped = parseLidlPlusTicket(
      {
        id: 'RO-WRAP-1',
        ticket: {
          date: '2026-12-10T12:00:00Z',
          htmlPrintedReceipt: roHtml,
        },
      },
      'lidl_plus_api',
      1_700_000_000_000,
    );
    expect(wrapped.items).toHaveLength(2);
    expect(wrapped.items[0].displayName).toBe('Pilos Lapte 3.5% 1L');
    expect(wrapped.items[0].quantity).toBe(2);
    expect(wrapped.items[0].lineTotal).toBe(13.38);
    expect(wrapped.items[1].isWeight).toBe(true);
    expect(wrapped.items[1].quantity).toBe(0.85);
    expect(wrapped.items[1].lineTotal).toBe(6.79);
  });
});
