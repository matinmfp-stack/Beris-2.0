import { describe, expect, it } from 'vitest';
import { invoiceEffect } from '../invoiceEffect.ts';

const inv = (over: object) => ({
  type: 'sale' as const, paidCashRial: 0, paidBankRial: 0, lines: [{ qty: 40, unit: 'بسته' }, { qty: 2, unit: 'ساعت', productKind: 'service' as const }], ...over,
});

describe('SHL-14: what posting a document does to money and stock', () => {
  it('a sale on credit or by cheque brings no money in', () => {
    expect(invoiceEffect(inv({}), 1_000)).toEqual({ cashDeltaRial: 0, cashAfterRial: 1_000, stockFa: 'کاهش ۴۰ واحد در انبار' });
  });
  it('counts only the part that is paid, in the direction of the document', () => {
    expect(invoiceEffect(inv({ paidCashRial: 300, paidBankRial: 200 }), 1_000)).toMatchObject({ cashDeltaRial: 500, cashAfterRial: 1_500 });
    expect(invoiceEffect(inv({ type: 'purchase', paidBankRial: 1_500 }), 1_000)).toMatchObject({ cashDeltaRial: -1_500, cashAfterRial: -500, stockFa: 'افزایش ۴۰ واحد در انبار' });
    expect(invoiceEffect(inv({ type: 'sale_return', paidCashRial: 100 }), 1_000)).toMatchObject({ cashDeltaRial: -100, stockFa: 'افزایش ۴۰ واحد در انبار' });
    expect(invoiceEffect(inv({ type: 'purchase_return', paidCashRial: 100 }), 1_000)).toMatchObject({ cashDeltaRial: 100, stockFa: 'کاهش ۴۰ واحد در انبار' });
  });
  it('does not work out a balance from books that this person does not have', () => {
    expect(invoiceEffect(inv({ paidCashRial: 300 }), null)).toMatchObject({ cashDeltaRial: 300, cashAfterRial: null });
  });
  it('says when the stock is not moved by the invoice', () => {
    expect(invoiceEffect(inv({ type: 'purchase', inventoryReceiptManaged: true }), 0).stockFa).toBe('موجودی با رسید انبار بالا رفته است؛ این سند آن را تغییر نمی‌دهد');
    expect(invoiceEffect(inv({ lines: [{ qty: 2, unit: 'ساعت', productKind: 'service' }] }), 0).stockFa).toBe('بدون تغییر موجودی');
  });
});
