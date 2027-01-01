import { describe, expect, it } from 'vitest';
import { todayIsoDate } from '../../../src/engine/jalali.ts';
import { stocktakeTx, transferStockTx } from '../../routes/extensions.ts';
import { changeCheckStatusTx } from '../checkService.ts';
import { computeInventoryLedgerPosition } from '../inventoryAdjustmentService.ts';
import {
  confirmDraftInvoiceTx,
  createInvoiceTx,
  createSalesOrderInvoiceDraftTx,
  reverseConfirmedInvoiceTx,
} from '../invoiceLifecycleService.ts';
import { createPurchaseOrderTx, postGoodsReceiptTx, resolveQualityInspectionTx, runThreeWayMatchTx } from '../procurementService.ts';
import { createReturnCreditDraftTx } from '../returnLinkService.ts';
import { createSalesOrderTx, dispatchDeliveryOrderTx, updateDeliveryStatusTx } from '../salesLogisticsService.ts';
import { createMixedSettlementTx, reverseSettlementPaymentTx } from '../settlementService.ts';
import { createQuarantineReturnTx } from '../supportDocsService.ts';
import { actor, balance, bookProblems, makeBooks, type Method } from './helpers/books.ts';

const METHODS: Method[] = ['fifo', 'weighted_avg'];
const cheque = { sayadId: '1234567890123456', serialNumber: '778', bankName: 'بانک نمونه', dueDateIso: '2027-03-20' };

/**
 * One business, one mixed story, through the same services the screens use. After every step account 1200
 * is the value of the valuation layers, every entry balances, and 1100 and 2100 are what each party owes.
 */
describe.each(METHODS)('the books agree with the warehouse and the documents at every step (%s)', (method) => {
  it('buy, receive, deliver in parts, invoice, discount, return, refund, reverse, count', () => {
    const db = makeBooks(method);
    /** Runs a step; `waitingRial` is what the layers hold whose invoice is still to come. */
    const step = <T>(name: string, run: () => T, waitingRial: number | ((result: T) => number) = 0): T => {
      const result = run();
      const waiting = typeof waitingRial === 'number' ? waitingRial : waitingRial(result);
      expect(bookProblems(db, waiting), name).toEqual([]);
      // The app's own comparison, which the accountant sees, finds no gap either.
      expect(computeInventoryLedgerPosition(db, actor.businessId), name).toMatchObject({ gapRial: 0, pendingDeliveriesRial: 0, quantityMismatches: [] });
      return result;
    };
    const line = (productId: string, qty: number, unitPriceRial: number) => ({ productId, description: productId, qty, unit: 'عدد', unitPriceRial });
    const invoice = (over: Partial<Parameters<typeof createInvoiceTx>[1]> & Pick<Parameters<typeof createInvoiceTx>[1], 'type' | 'lines'>) =>
      createInvoiceTx(db, {
        actor, partyId: over.type?.startsWith('purchase') ? 'sup' : 'cus', warehouseId: 'wh', confirmNow: true, ...over,
      }).invoice;
    const confirm = (invoiceId: string) => confirmDraftInvoiceTx(db, { actor, invoiceId }).invoice;
    const reverse = (invoiceId: string) => reverseConfirmedInvoiceTx(db, { actor, invoiceId, reason: 'اشتباه در ثبت' });
    const inspect = (acceptedQty: number, damagedQty: number) => {
      const qc = db.prepare("SELECT id FROM quality_inspections WHERE status = 'pending'").get() as { id: string };
      return resolveQualityInspectionTx(db, actor, { inspectionId: qc.id, acceptedQty, damagedQty });
    };
    const settle = (direction: 'receive' | 'pay', partyId: string, instruments: Parameters<typeof createMixedSettlementTx>[2]['instruments'], invoiceId?: string) =>
      createMixedSettlementTx(db, actor, {
        direction, partyId, instruments,
        allocations: invoiceId ? [{ invoiceId, amountRial: instruments.reduce((s, i) => s + i.amountRial, 0) }] : [],
      });

    // Buy, then receive more against an order; the receipt's invoice comes later.
    const bought = step('a purchase with a discount and tax', () =>
      invoice({ type: 'purchase', invoiceDiscountRial: 37, taxRateBps: 1000, lines: [line('prd', 10, 103), line('prd2', 7, 311)] }));
    const poId = createPurchaseOrderTx(db, actor, { supplierId: 'sup', warehouseId: 'wh', lines: [{ productId: 'prd', qty: 20, unitPriceRial: 130 }] }).id;
    const grnId = step('a receipt, part of it held for quality control', () =>
      postGoodsReceiptTx(db, actor, {
        poId, supplierId: 'sup', warehouseId: 'wh', lines: [{ productId: 'prd', acceptedQty: 15, quarantinedQty: 5, unitCostRial: 130 }],
        separateFromInvoices: true,
      }).id, 15 * 130);
    step('quality control accepts the rest', () => inspect(5, 0), 20 * 130);

    // Deliver in parts while that invoice is still missing.
    const orderId = createSalesOrderTx(db, actor, {
      partyId: 'cus', warehouseId: 'wh', lines: [{ productId: 'prd', qty: 18 }, { productId: 'prd2', qty: 3 }],
    }).id;
    const send = (lines: Array<{ productId: string; qty: number }>) => dispatchDeliveryOrderTx(db, actor, { salesOrderId: orderId, lines }).id;
    const first = step('the first delivery', () => send([{ productId: 'prd', qty: 12 }, { productId: 'prd2', qty: 1 }]), 20 * 130);
    step('it arrives', () => updateDeliveryStatusTx(db, actor, { deliveryId: first, status: 'delivered' }), 20 * 130);
    const receiptInvoice = invoice({
      type: 'purchase', confirmNow: false, invoiceDiscountRial: 97, taxRateBps: 1000, lines: [line('prd', 20, 131)],
    });
    expect(runThreeWayMatchTx(db, actor, { poId, grnId, invoiceId: receiptInvoice.id }).status).toBe('matched');
    step('the invoice of the receipt, with a discount and another price', () => confirm(receiptInvoice.id));
    const second = step('the second delivery', () => send([{ productId: 'prd', qty: 6 }, { productId: 'prd2', qty: 2 }]));
    step('it fails', () => updateDeliveryStatusTx(db, actor, { deliveryId: second, status: 'failed', failureReason: 'نبود مشتری' }));
    step('it comes back', () => updateDeliveryStatusTx(db, actor, { deliveryId: second, status: 'returned', failureReason: 'بازگشت به انبار' }));
    step('one item comes back partly damaged', () => inspect(4, 2));
    step('the other comes back whole', () => inspect(2, 0));
    const third = step('the replacement', () => send([{ productId: 'prd', qty: 6 }, { productId: 'prd2', qty: 2 }]));
    step('it arrives', () => updateDeliveryStatusTx(db, actor, { deliveryId: third, status: 'delivered' }));
    const orderInvoice = step('the invoice of the order', () => confirm(createSalesOrderInvoiceDraftTx(db, actor, orderId).invoice.id));
    expect(balance(db, '1210')).toBe(0);

    // Direct sales, and goods that come back from them.
    const sale = step('a sale with a discount, tax and a cash part', () =>
      invoice({ type: 'sale', invoiceDiscountRial: 41, taxRateBps: 1000, paidCashRial: 900, lines: [line('prd', 3, 450), line('prd2', 2, 800)] }));
    step('a sale return', () =>
      invoice({ type: 'sale_return', originalInvoiceId: sale.id, taxRateBps: 1000, lines: [line('prd', 1, 430)] }));
    const wrong = step('a sale by mistake', () => invoice({ type: 'sale', lines: [line('prd', 2, 500)] }));
    step('it is reversed', () => reverse(wrong.id));
    const paid = step('a sale paid in full', () => invoice({ type: 'sale', paidBankRial: 1500, lines: [line('prd2', 1, 1500)] }));
    const returnId = step('its goods come back to quarantine', () =>
      createQuarantineReturnTx(db, actor, {
        originalInvoiceId: paid.id, partyId: 'cus', warehouseId: 'wh', reason: 'انصراف مشتری', lines: [{ productId: 'prd2', qty: 1 }],
      }).id);
    step('quality control accepts them', () => inspect(1, 0), paid.cogsTotalRial!);
    const credit = step('the return is credited', () => confirm(createReturnCreditDraftTx(db, actor, returnId).invoice.id));

    // Money in, money back, and money that did not arrive.
    step('the customer gets the money back', () => settle('pay', 'cus', [{ kind: 'cash', amountRial: 1500 }], credit.id));
    const receipt = step('the customer pays part of the order in cash and by cheque', () =>
      settle('receive', 'cus', [{ kind: 'cash', amountRial: 2000 }, { kind: 'cheque', amountRial: 1000, ...cheque }], orderInvoice.id));
    const { id: chequeId } = db.prepare('SELECT id FROM checks WHERE settlement_payment_id = ?').get(receipt.id) as { id: string };
    for (const nextStatus of ['deposited', 'bounced'] as const) {
      step(`the cheque is ${nextStatus}`, () => changeCheckStatusTx(db, actor, { checkId: chequeId, nextStatus, reason: 'کسری موجودی', dateIso: todayIsoDate() }));
    }
    step('the receipt is reversed', () => reverseSettlementPaymentTx(db, actor, { paymentId: receipt.id, reason: 'چک برگشت خورد' }));
    step('the customer pays everything and a little more', () =>
      settle('receive', 'cus', [{ kind: 'bank_transfer', amountRial: balance(db, '1100', 'cus') + 250 }]));
    step('the extra is given back', () => settle('pay', 'cus', [{ kind: 'cash', amountRial: 250 }]));
    expect(balance(db, '1100', 'cus')).toBe(0);
    step('the supplier is paid in part', () => settle('pay', 'sup', [{ kind: 'bank_transfer', amountRial: 1000 }]));
    step('goods go back to the supplier at what was paid for them, which is not what they cost by now', () =>
      invoice({
        type: 'purchase_return', originalInvoiceId: bought.id, taxRateBps: 1000,
        lines: [{ ...line('prd', 2, 103), discountRial: 2 }], // two tenths of the line's share of the discount
      }));

    // The warehouse: move, count, and an invoice that turns out to be wrong after all of this.
    step('goods move to another warehouse', () =>
      transferStockTx(db, actor, { productId: 'prd', fromWarehouseId: 'wh', toWarehouseId: 'wh2', qty: 3 }));
    const stock = (productId: string, warehouseId: string) =>
      (db.prepare("SELECT COALESCE(SUM(qty_delta), 0) AS q FROM inventory_movements WHERE product_id = ? AND warehouse_id = ?").get(productId, warehouseId) as { q: number }).q;
    step('a count finds less in one warehouse', () =>
      stocktakeTx(db, actor, { warehouseId: 'wh', counts: [{ productId: 'prd2', countedQty: stock('prd2', 'wh') - 1 }], notes: 'شمارش' }));
    step('and more in the other', () =>
      stocktakeTx(db, actor, { warehouseId: 'wh2', counts: [{ productId: 'prd', countedQty: stock('prd', 'wh2') + 1 }], notes: 'شمارش' }));
    step('the invoice of the receipt is reversed', () => reverse(receiptInvoice.id), 20 * 130);
    const corrected = invoice({ type: 'purchase', confirmNow: false, lines: [line('prd', 20, 129)] });
    expect(runThreeWayMatchTx(db, actor, { poId, grnId, invoiceId: corrected.id }).status).toBe('matched');
    step('and entered again, corrected', () => confirm(corrected.id));
  });
});
