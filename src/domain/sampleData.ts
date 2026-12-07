/**
 * 100% Synthetic Romanian Lidl Receipt Dataset for Onboarding & Demo Mode.
 * Never contains real personal receipt data, cookies, or store identifiers.
 */

import type { Receipt } from '../types/models';
import { parseLidlPlusTicket } from './receiptParser';

const DAY_MS = 86_400_000;

interface SyntheticTicketSpec {
  id: string;
  daysAgo: number;
  storeCode: string;
  itemsLine: Array<{
    name: string;
    codeInput: string;
    quantity: number;
    isWeight?: boolean;
    currentUnitPrice: number;
    discount?: number;
  }>;
}

const SYNTHETIC_TICKETS: SyntheticTicketSpec[] = [
  {
    id: 'RO-DEMO-001',
    daysAgo: 35,
    storeCode: 'Lidl București Demo #1',
    itemsLine: [
      { name: 'PILOS LAPTE 3.5% 1L', codeInput: '20010011', quantity: 2, currentUnitPrice: 6.49 },
      { name: 'OUA PROASPETE M 10 BUC', codeInput: '20010022', quantity: 1, currentUnitPrice: 12.99 },
      { name: 'PAINE CU MAIA 500G', codeInput: '20010033', quantity: 1, currentUnitPrice: 5.99 },
      { name: 'PILOS IAURT GRECESC 400G', codeInput: '20010044', quantity: 2, currentUnitPrice: 5.49 },
      { name: 'BELLAROM CAFEA BOABE 500G', codeInput: '20010055', quantity: 1, currentUnitPrice: 29.99, discount: 4.0 },
      { name: 'BANANE', codeInput: '20010066', quantity: 1.15, isWeight: true, currentUnitPrice: 6.99 },
    ],
  },
  {
    id: 'RO-DEMO-002',
    daysAgo: 28,
    storeCode: 'Lidl București Demo #1',
    itemsLine: [
      { name: 'PILOS LAPTE 3.5% 1L', codeInput: '20010011', quantity: 2, currentUnitPrice: 6.49 },
      { name: 'PAINE CU MAIA 500G', codeInput: '20010033', quantity: 1, currentUnitPrice: 5.99 },
      { name: 'PILOS UNT 82% 200G', codeInput: '20010077', quantity: 1, currentUnitPrice: 11.49 },
      { name: 'BANANE', codeInput: '20010066', quantity: 1.2, isWeight: true, currentUnitPrice: 6.99 },
    ],
  },
  {
    id: 'RO-DEMO-003',
    daysAgo: 21,
    storeCode: 'Lidl București Demo #2',
    itemsLine: [
      { name: 'PILOS LAPTE 3.5% 1L', codeInput: '20010011', quantity: 2, currentUnitPrice: 6.69, discount: 1.0 },
      { name: 'OUA PROASPETE M 10 BUC', codeInput: '20010022', quantity: 1, currentUnitPrice: 13.49 },
      { name: 'PAINE CU MAIA 500G', codeInput: '20010033', quantity: 1, currentUnitPrice: 5.99 },
      { name: 'PILOS IAURT GRECESC 400G', codeInput: '20010044', quantity: 2, currentUnitPrice: 5.49 },
      { name: 'BANANE', codeInput: '20010066', quantity: 1.05, isWeight: true, currentUnitPrice: 7.49 },
    ],
  },
  {
    id: 'RO-DEMO-004',
    daysAgo: 14,
    storeCode: 'Lidl București Demo #1',
    itemsLine: [
      { name: 'PILOS LAPTE 3.5% 1L', codeInput: '20010011', quantity: 2, currentUnitPrice: 6.69 },
      { name: 'PAINE CU MAIA 500G', codeInput: '20010033', quantity: 1, currentUnitPrice: 6.29 },
      { name: 'PILOS UNT 82% 200G', codeInput: '20010077', quantity: 1, currentUnitPrice: 11.99 },
      { name: 'BANANE', codeInput: '20010066', quantity: 1.1, isWeight: true, currentUnitPrice: 7.49 },
      { name: 'BELLAROM CAFEA BOABE 500G', codeInput: '20010055', quantity: 1, currentUnitPrice: 31.99 },
    ],
  },
  {
    id: 'RO-DEMO-005',
    daysAgo: 9,
    storeCode: 'Lidl București Demo #1',
    itemsLine: [
      { name: 'OUA PROASPETE M 10 BUC', codeInput: '20010022', quantity: 1, currentUnitPrice: 13.49 },
      { name: 'PILOS IAURT GRECESC 400G', codeInput: '20010044', quantity: 2, currentUnitPrice: 5.69 },
      { name: 'PAINE CU MAIA 500G', codeInput: '20010033', quantity: 1, currentUnitPrice: 6.29 },
      { name: 'LAPTE BIO 3.5% 1L', codeInput: '20010099', quantity: 1, currentUnitPrice: 8.99 },
    ],
  },
  {
    id: 'RO-DEMO-006',
    daysAgo: 6,
    storeCode: 'Lidl București Demo #1',
    itemsLine: [
      { name: 'PILOS LAPTE 3.5% 1L', codeInput: '20010011', quantity: 2, currentUnitPrice: 6.69 },
      { name: 'PAINE CU MAIA 500G', codeInput: '20010033', quantity: 1, currentUnitPrice: 6.29 },
      { name: 'BANANE', codeInput: '20010066', quantity: 1.1, isWeight: true, currentUnitPrice: 7.49 },
      { name: 'ROSII CHERRY 500G', codeInput: '20010088', quantity: 1, currentUnitPrice: 11.99 },
    ],
  },
];

export function generateSampleReceipts(nowMs: number = Date.now()): Receipt[] {
  return SYNTHETIC_TICKETS.map((spec) => {
    const dateIso = new Date(nowMs - spec.daysAgo * DAY_MS).toISOString();
    const lines = spec.itemsLine.map((line) => {
      const originalAmount = Math.round(line.quantity * line.currentUnitPrice * 100) / 100;
      const discount = line.discount ?? 0;
      return {
        name: line.name,
        codeInput: line.codeInput,
        quantity: line.quantity,
        isWeight: Boolean(line.isWeight),
        currentUnitPrice: line.currentUnitPrice,
        originalAmount,
        extendedAmount: Math.max(0, Math.round((originalAmount - discount) * 100) / 100),
        discounts: discount > 0 ? [{ amount: discount }] : [],
      };
    });
    const totalAmount =
      Math.round(lines.reduce((s, l) => s + l.extendedAmount, 0) * 100) / 100;
    const totalDiscount =
      Math.round(lines.reduce((s, l) => s + (l.discounts[0]?.amount ?? 0), 0) * 100) / 100;

    return parseLidlPlusTicket(
      {
        id: spec.id,
        date: dateIso,
        storeCode: spec.storeCode,
        currency: { code: 'RON' },
        totalAmount,
        totalDiscount,
        articlesCount: lines.length,
        itemsLine: lines,
      },
      'sample',
      nowMs,
    );
  });
}
