import type { DatabaseSync } from 'node:sqlite';
import { computeInvoiceTotals } from '../../src/engine/accounting.ts';
import { invoiceConfirmPermissions } from '../../src/engine/authorization.ts';
import { formatToman } from '../../src/engine/money.ts';
import { toPersianDigits } from '../../src/engine/persian.ts';
import type { InvoiceRecord } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import { assertActorPermission } from './actorAuthorization.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { runThreeWayMatchTx } from './procurementService.ts';
import { runInTransaction } from './transaction.ts';

export interface PurchaseDifference {
  notes: string[];
  /** A bill for goods that did not arrive is never accepted; every other difference may be, with a reason. */
  acceptable: boolean;
}

export function parsePurchaseDifference(discrepancyJson: string): PurchaseDifference {
  let rows: Array<{ kind?: string; detailFa?: string }> = [];
  try {
    rows = JSON.parse(discrepancyJson) as typeof rows;
  } catch {
    rows = [];
  }
  return {
    notes: rows.map((r) => toPersianDigits(String(r.detailFa ?? ''))).filter(Boolean),
    acceptable: rows.length > 0 && rows.every((r) => r.kind !== 'qty_mismatch'),
  };
}

/** Purchase invoices that were compared with an order and a receipt and did not agree, by invoice id. */
export function loadPurchaseDifferences(db: DatabaseSync, businessId: string): Map<string, PurchaseDifference> {
  const rows = db
    .prepare(
      `SELECT m.invoice_id, m.discrepancy_json FROM three_way_match_records m
       JOIN invoices i ON i.id = m.invoice_id AND i.business_id = m.business_id
       WHERE m.business_id = ? AND m.status = 'discrepancy' AND i.status = 'draft'`
    )
    .all(businessId) as Array<{ invoice_id: string; discrepancy_json: string }>;
  return new Map(rows.map((r) => [r.invoice_id, parsePurchaseDifference(r.discrepancy_json)]));
}

/** Whose work the approver is checking: somebody who changed the amounts does not accept what still differs. */
export function purchaseCheckedPerson(
  invoice: Pick<InvoiceRecord, 'createdBy' | 'linesCorrectedBy'>,
  actorId: string,
  differs: boolean
): string {
  return differs && invoice.linesCorrectedBy === actorId ? actorId : invoice.createdBy;
}

/**
 * Corrects a misread quantity or price on a purchase draft that differs from its order or receipt, and compares
 * the three documents again. Rows are given in the order of the draft; products and rows do not change here.
 */
export function correctPurchaseDraftTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: { invoiceId: string; lines: Array<{ qty: number; unitPriceRial: number }> }
): { ok: true; invoice: InvoiceRecord; matches: boolean; statusMessage: string } {
  return runInTransaction(db, () => {
    assertActorPermission(db, actor, invoiceConfirmPermissions('purchase'), {}, 'اصلاح این فاکتور با مالک یا حسابدار است.');
    const row = db
      .prepare('SELECT data_json, status, version FROM invoices WHERE id = ? AND business_id = ?')
      .get(params.invoiceId, actor.businessId) as { data_json: string; status: string; version: number | null } | undefined;
    if (!row) throw new HttpServiceError(404, 'پیش‌نویس فاکتور یافت نشد.');
    const inv = JSON.parse(row.data_json) as InvoiceRecord;
    if (row.status !== 'draft' || inv.type !== 'purchase') {
      throw new HttpServiceError(409, 'فقط پیش‌نویس فاکتور خرید اینجا اصلاح می‌شود؛ سند ثبت‌شده تغییر نمی‌کند و برگردانده می‌شود.');
    }
    const match = db
      .prepare('SELECT po_id, grn_id, tolerance_bps FROM three_way_match_records WHERE business_id = ? AND invoice_id = ?')
      .get(actor.businessId, inv.id) as { po_id: string; grn_id: string; tolerance_bps: number } | undefined;
    if (!match) throw new HttpServiceError(409, 'این فاکتور هنوز با سفارش و رسید مقایسه نشده است.');
    if (!Array.isArray(params.lines) || params.lines.length !== inv.lines.length) {
      throw new HttpServiceError(400, 'برای هر ردیف فاکتور، تعداد و قیمت را بفرستید.');
    }
    const lines = inv.lines.map((line, i) => {
      const qty = Number(params.lines[i]?.qty);
      const unitPriceRial = Number(params.lines[i]?.unitPriceRial);
      if (!Number.isSafeInteger(qty) || qty <= 0) {
        throw new HttpServiceError(400, `تعداد ردیف ${toPersianDigits(i + 1)} باید عدد صحیح و بیشتر از صفر باشد.`);
      }
      // An unchanged free row stays free; a price is not turned into zero here.
      if (!Number.isSafeInteger(unitPriceRial) || unitPriceRial < 0 || (unitPriceRial === 0 && line.unitPriceRial !== 0)) {
        throw new HttpServiceError(400, `قیمت ردیف ${toPersianDigits(i + 1)} را وارد کنید.`);
      }
      return { ...line, qty, unitPriceRial };
    });
    if (lines.every((l, i) => l.qty === inv.lines[i].qty && l.unitPriceRial === inv.lines[i].unitPriceRial)) {
      throw new HttpServiceError(400, 'هیچ تعداد یا قیمتی تغییر نکرده است.');
    }

    let computed: ReturnType<typeof computeInvoiceTotals>;
    try {
      computed = computeInvoiceTotals({ ...inv, lines }, inv.id);
    } catch (err) {
      throw new HttpServiceError(400, err instanceof Error ? err.message : 'جمع فاکتور حساب نشد.');
    }
    const nowIso = new Date().toISOString();
    const version = (row.version ?? inv.version ?? 1) + 1;
    const updated: InvoiceRecord = { ...inv, ...computed, linesCorrectedBy: actor.userId, version, updatedAt: nowIso };
    db.prepare('UPDATE invoices SET data_json = ?, version = ?, updated_at = ? WHERE id = ? AND business_id = ?').run(
      JSON.stringify(updated), version, nowIso, inv.id, actor.businessId
    );
    const snap = (i: InvoiceRecord) =>
      JSON.stringify({ grandTotalRial: i.grandTotalRial, lines: i.lines.map((l) => ({ productId: l.productId, qty: l.qty, unitPriceRial: l.unitPriceRial })) });
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'اصلاح پیش‌نویس فاکتور خرید',
      targetType: 'invoice',
      targetId: inv.id,
      summary: `${inv.number}: مبلغ از ${formatToman(inv.grandTotalRial)} به ${formatToman(updated.grandTotalRial)} تغییر کرد`,
      beforeJson: snap(inv),
      afterJson: snap(updated),
    });
    const again = runThreeWayMatchTx(db, actor, {
      poId: match.po_id, grnId: match.grn_id, invoiceId: inv.id, toleranceBps: Number(match.tolerance_bps),
    });
    const matches = again.status === 'matched';
    return {
      ok: true as const,
      invoice: updated,
      matches,
      statusMessage: matches
        ? `${inv.number} اصلاح شد و اکنون با سفارش و رسید یکی است؛ می‌توانید آن را تأیید کنید.`
        : `${inv.number} اصلاح شد، ولی هنوز با سفارش یا رسید یکی نیست.`,
    };
  });
}
