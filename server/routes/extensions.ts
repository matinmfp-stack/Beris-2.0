import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Express, Response } from 'express';
import { statusLabelFa } from '../../src/engine/auditText.ts';
import {
  ACCOUNT_NAMES,
  assertJournalBalanced,
  assertPeriodNotLocked,
  buildLedgerAggregate,
  computeBalanceSheet,
  computeProfitAndLoss,
} from '../../src/engine/accounting.ts';
import { traceBatchRecallImpact } from '../../src/engine/inventory.ts';
import { addDaysIso, isIsoDate, todayIsoDate } from '../../src/engine/jalali.ts';
import { formatToman, roundHalfUp } from '../../src/engine/money.ts';
import { formatNumberFa, toPersianDigits } from '../../src/engine/persian.ts';
import type {
  AccountCode,
  AiMemoryItem,
  AppLanguage,
  HeldStockCount,
  InstitutionalContract,
  InvoiceRecord,
  JournalEntry,
  JournalLine,
  PartyMergePreview,
  PaymentPromise,
  Product,
  ProductBatch,
  UserRole,
  Warehouse,
  PartyType,
} from '../../src/engine/types.ts';
import {
  generateMorningBriefing,
  runBusinessAgent,
} from '../ai/agent.ts';
import { localAiFor, noteAiFailure } from '../ai/sources.ts';
import { type AuthenticatedRequest, requireAuth } from '../auth.ts';
import { requirePermission, requireRole } from '../services/authorizationService.ts';
import {
  assertActorHolds,
  assertActorPermission,
  assertAdjustmentValue,
  assertUnpurchasedStockValue,
  sodAudit,
  sodAuditJson,
  type SodException,
  assertActorAmountLimit,
  resolveActorAuth,
} from '../services/actorAuthorization.ts';
import { assertCanEditParty } from '../services/partyAccess.ts';
import type { EffectivePermissionContext } from '../../src/engine/authorization.ts';
import { appendAuditLog, db, getBusinessById, insertAuditLogRow } from '../db.ts';
import { createRateLimiter } from '../middleware/security.ts';
import { repairPlaceholderWarehousePolicies } from '../policyRepair.ts';
import { findChequePaymentsWithoutCheque, registerMissingChequeTx } from '../services/checkLedgerService.ts';
import { addToBatchTx, assignExistingStockToBatchTx, takeFromBatchesTx, warehouseStockQty } from '../services/batchStockService.ts';
import {
  adjustStockTx,
  computeInventoryLedgerPosition,
  moveLayersTx,
  postInventoryLedgerCorrectionTx,
  postStockValueJournalTx,
} from '../services/inventoryAdjustmentService.ts';
import {
  createFixedAssetTx,
  createLoanTx,
  payLoanInstalmentTx,
  postAssetOpeningTx,
  postLoanOpeningTx,
} from '../services/assetLoanService.ts';
import { createEmployeeTx, setEmployeeStatusTx, updateEmployeeTx } from '../services/employeeService.ts';
import { stepBackCheckTx } from '../services/checkService.ts';
import { holdStockCountTx, markHeldCountPosted, returnHeldStockCountTx, waitingCountFor, withdrawHeldStockCountTx } from '../services/stockCountRequestService.ts';
import { assertKeepsStock, parseProductKind } from '../services/catalogKindService.ts';
import { convertDocumentToInvoiceTx, HttpServiceError } from '../services/invoiceLifecycleService.ts';
import { reverseEntryTx } from '../services/journalReversalService.ts';
import { optionalComingDay } from '../services/periodLock.ts';
import { withoutPayrollDetail } from '../services/recordVisibility.ts';
import { executeIdempotentMutation, runInTransaction } from '../services/transaction.ts';
import { createAutomationTx, runAutomation, setAutomationEnabled } from '../services/automationService.ts';
import { getUserScopedWorkspaceSnapshot } from '../services/workspaceScopeService.ts';

type Actor = { userId: string; businessId: string; name: string; role: UserRole };

type MutationRoute = [path: string, failFa: string, run: (actor: Actor, id: string, body: Record<string, unknown>) => unknown];

/** A route that hands the request to one service: the same request sent again gets the first answer. */
function serviceMutation(failFa: string, run: MutationRoute[2]) {
  return (req: AuthenticatedRequest, res: Response) => {
    const s = req.session!;
    try {
      const result = executeIdempotentMutation(db, {
        businessId: s.businessId,
        idempotencyKey: req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined),
        method: req.method,
        path: req.path,
        execute: () => ({
          body: run({ userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, String(req.params.id ?? ''), req.body ?? {}),
        }),
      });
      res.status(result.statusCode).json(result.body);
    } catch (err) {
      res.status(err instanceof HttpServiceError ? err.statusCode : 400).json({ error: err instanceof Error ? err.message : failFa });
    }
  };
}

// ---------------------------------------------------------------------------
// Transactional helpers (exported so they can be tested against an in-memory database)
// ---------------------------------------------------------------------------

export function createBusinessMemoryTx(
  database: DatabaseSync,
  actor: Actor,
  input: { title: string; content: string; scope: AiMemoryItem['scope'] }
): AiMemoryItem {
  const memory: AiMemoryItem = {
    id: `mem_${crypto.randomUUID()}`,
    businessId: actor.businessId,
    scope: input.scope,
    title: input.title,
    content: input.content,
    source: 'user',
    createdBy: actor.userId,
    updatedAt: new Date().toISOString(),
  };
  return runInTransaction(database, () => {
    database
      .prepare(
        `INSERT INTO ai_memories (id, business_id, scope, title, content, source, created_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        memory.id,
        memory.businessId,
        memory.scope,
        memory.title,
        memory.content,
        memory.source,
        memory.createdBy,
        memory.updatedAt
      );
    insertAuditLogRow(database, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ثبت حافظه کسب‌وکار',
      targetType: 'ai_memory',
      targetId: memory.id,
      summary: `افزودن حافظه: ${memory.title}`,
    });
    return memory;
  });
}

function listBusinessWarehouses(database: DatabaseSync, businessId: string): Array<{ id: string; isDefault: boolean }> {
  return (
    database
      .prepare('SELECT id, is_default FROM warehouses WHERE business_id = ? ORDER BY is_default DESC, created_at ASC, id ASC')
      .all(businessId) as Array<{ id: string; is_default: number }>
  ).map((w) => ({ id: w.id, isDefault: w.is_default === 1 }));
}

// Kept importable from here: older callers take it from this module.
export { warehouseStockQty };

/**
 * The warehouse a manual stock correction applies to. A person limited to some warehouses must stay inside
 * them; when the request names none, the only one in scope is meant. `perWarehouse` says the correction is
 * measured against that warehouse's own stock instead of the whole business.
 */
export function resolveAdjustmentWarehouse(
  database: DatabaseSync,
  actor: Actor,
  requestedId: string
): { auth: EffectivePermissionContext; warehouseId: string; defaultWarehouseId: string; perWarehouse: boolean } {
  const auth = assertActorHolds(database, actor, ['inventory.adjustment.create'], 'مجوز اصلاح موجودی انبار را ندارید.');
  const warehouses = listBusinessWarehouses(database, actor.businessId);
  const defaultWarehouseId = warehouses.find((w) => w.isDefault)?.id ?? warehouses[0]?.id ?? 'wh_default';
  if (requestedId && !warehouses.some((w) => w.id === requestedId)) {
    throw new HttpServiceError(404, 'انبار انتخاب‌شده در این کسب‌وکار یافت نشد.');
  }
  let warehouseId = requestedId;
  if (!warehouseId && auth.scopes.warehouseScope !== 'all') {
    const own = warehouses.filter((w) => auth.scopes.allowedWarehouseIds.includes(w.id));
    if (own.length > 1) throw new HttpServiceError(400, 'انبار مورد نظر برای اصلاح موجودی را انتخاب کنید.');
    warehouseId = own[0]?.id ?? '';
  }
  const perWarehouse = warehouses.length > 1 && warehouseId !== '';
  if (!warehouseId && auth.scopes.warehouseScope === 'all') warehouseId = defaultWarehouseId;
  assertActorPermission(database, actor, 'inventory.adjustment.create', { warehouseId });
  return { auth, warehouseId, defaultWarehouseId, perWarehouse };
}

export function transferStockTx(
  database: DatabaseSync,
  actor: Actor,
  /** `referenceId` is given when this is one line of a load of several goods: every line then carries the load's name. */
  input: { productId: string; fromWarehouseId: string; toWarehouseId: string; qty: number; notes?: string; referenceId?: string }
): { ok: true; referenceId: string } {
  const { productId, fromWarehouseId, toWarehouseId, qty } = input;
  const notes = input.notes ?? '';
  return runInTransaction(database, () => {
    const prod = database
      .prepare('SELECT id, name, stock_qty, cost_price_rial, track_batches, kind FROM products WHERE id = ? AND business_id = ?')
      .get(productId, actor.businessId) as
      | { id: string; name: string; stock_qty: number; cost_price_rial: number; track_batches: number; kind: string }
      | undefined;
    if (!prod) throw new HttpServiceError(404, 'کالا یافت نشد.');
    assertKeepsStock(prod);

    const warehouses = listBusinessWarehouses(database, actor.businessId);
    if (!warehouses.some((w) => w.id === fromWarehouseId) || !warehouses.some((w) => w.id === toWarehouseId)) {
      throw new HttpServiceError(404, 'انبار مبدأ یا مقصد در این کسب‌وکار یافت نشد.');
    }
    assertActorPermission(database, actor, 'inventory.transfer.create', { warehouseId: fromWarehouseId });
    const defaultWhId = warehouses.find((w) => w.isDefault)?.id ?? warehouses[0].id;
    const available = warehouseStockQty(database, actor.businessId, prod.id, fromWarehouseId, defaultWhId, prod.stock_qty);
    if (available < input.qty) {
      throw new HttpServiceError(400, `موجودی انبار مبدأ (${available}) برای انتقال ${input.qty} عدد کافی نیست.`);
    }

    const nowIso = new Date().toISOString();
    const refId = input.referenceId ?? `trf_${crypto.randomUUID()}`;
    if (prod.track_batches === 1) {
      const moves = takeFromBatchesTx(database, {
        businessId: actor.businessId,
        productId: prod.id,
        productName: prod.name,
        warehouseId: fromWarehouseId,
        qty,
      });
      for (const m of moves) {
        addToBatchTx(database, {
          businessId: actor.businessId,
          productId: prod.id,
          warehouseId: toWarehouseId,
          lotNumber: m.lotNumber,
          expiryDateIso: m.expiryDateIso,
          mfgDateIso: m.row.mfg_date_iso,
          qty: m.qty,
          unitCostRial: m.row.cost_price_rial,
          supplierId: m.row.supplier_id,
        });
      }
    }
    // The cost that moves is written under a name of its own for each of the goods in a load.
    moveLayersTx(database, actor, { productId: prod.id, fromWarehouseId, toWarehouseId, qty, sourceId: input.referenceId ? `${refId}_${prod.id}` : refId });
    const insertMov = database.prepare(
      `INSERT INTO inventory_movements (id, business_id, product_id, warehouse_id, batch_id, movement_type, qty_delta, unit_cost_rial, reference_type, reference_id, notes, created_by, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 'transfer', ?, ?, ?, ?)`
    );
    insertMov.run(
      `mov_out_${crypto.randomUUID()}`,
      actor.businessId,
      prod.id,
      fromWarehouseId,
      'transfer_out',
      -qty,
      prod.cost_price_rial,
      refId,
      `انتقال خروجی: ${notes}`,
      actor.userId,
      nowIso
    );
    insertMov.run(
      `mov_in_${crypto.randomUUID()}`,
      actor.businessId,
      prod.id,
      toWarehouseId,
      'transfer_in',
      qty,
      prod.cost_price_rial,
      refId,
      `انتقال ورودی: ${notes}`,
      actor.userId,
      nowIso
    );

    insertAuditLogRow(database, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'انتقال بین انبارها',
      targetType: 'product',
      targetId: prod.id,
      summary: `انتقال ${qty} عدد ${prod.name}`,
    });
    return { ok: true as const, referenceId: refId };
  });
}

/** The most goods one load may carry; a screen never sends more, and a longer list is somebody's mistake. */
export const TRANSFER_LINES_MAX = 200;

/**
 * A load of several goods from one warehouse to another: all of it moves, or none of it does. A line that cannot
 * go is named with what the source warehouse holds, so the person knows which figure to change.
 */
export function transferManyTx(
  database: DatabaseSync,
  actor: Actor,
  input: { fromWarehouseId: string; toWarehouseId: string; lines: Array<{ productId: string; qty: number }>; notes?: string }
): { ok: true; referenceId: string; moved: number } {
  const { fromWarehouseId, toWarehouseId, lines } = input;
  return runInTransaction(database, () => {
    const warehouses = listBusinessWarehouses(database, actor.businessId);
    if (!warehouses.some((w) => w.id === fromWarehouseId) || !warehouses.some((w) => w.id === toWarehouseId)) {
      throw new HttpServiceError(404, 'انبار مبدأ یا مقصد در این کسب‌وکار یافت نشد.');
    }
    // Asked before anything is read, so a refusal tells nothing of what the warehouse holds.
    assertActorPermission(database, actor, 'inventory.transfer.create', { warehouseId: fromWarehouseId });
    const defaultWhId = warehouses.find((w) => w.isDefault)?.id ?? warehouses[0].id;
    const readProduct = database.prepare('SELECT id, name, unit, stock_qty FROM products WHERE id = ? AND business_id = ?');
    const referenceId = `trf_${crypto.randomUUID()}`;
    const seen = new Set<string>();
    for (const line of lines) {
      const prod = readProduct.get(line.productId, actor.businessId) as { id: string; name: string; unit: string; stock_qty: number } | undefined;
      if (!prod) throw new HttpServiceError(404, 'یکی از کالاهای این انتقال پیدا نشد.');
      if (seen.has(prod.id)) throw new HttpServiceError(400, `«${prod.name}» دو بار در این انتقال آمده است.`);
      seen.add(prod.id);
      const available = warehouseStockQty(database, actor.businessId, prod.id, fromWarehouseId, defaultWhId, prod.stock_qty);
      if (available < line.qty) {
        throw new HttpServiceError(
          400,
          `از «${prod.name}» ${formatNumberFa(Math.max(0, available))} ${prod.unit} در انبار مبدأ هست؛ ${formatNumberFa(line.qty)} ${prod.unit} نمی‌تواند برود.`
        );
      }
      transferStockTx(database, actor, { productId: prod.id, fromWarehouseId, toWarehouseId, qty: line.qty, notes: input.notes, referenceId });
    }
    return { ok: true as const, referenceId, moved: lines.length };
  });
}

export function recallBatchTx(
  database: DatabaseSync,
  actor: Actor,
  batchId: string,
  nextStatus: 'active' | 'quarantined' | 'recalled',
  reason: string
) {
  return runInTransaction(database, () => {
    const row = database
      .prepare('SELECT * FROM product_batches WHERE id = ? AND business_id = ?')
      .get(batchId, actor.businessId) as
      | {
          id: string;
          business_id: string;
          product_id: string;
          warehouse_id: string;
          lot_number: string;
          mfg_date_iso: string;
          expiry_date_iso: string;
          qty_on_hand: number;
          cost_price_rial: number;
          supplier_id: string | null;
          created_at: string;
        }
      | undefined;
    if (!row) throw new HttpServiceError(404, 'بچ یافت نشد.');
    const auth = assertActorPermission(database, actor, 'inventory.quality.resolve', { warehouseId: row.warehouse_id });

    database
      .prepare('UPDATE product_batches SET recall_status = ?, recall_notes = ? WHERE id = ? AND business_id = ?')
      .run(nextStatus, reason, row.id, actor.businessId);
    if (nextStatus !== 'active') {
      // The same lot may lie in several warehouses. Making it sellable again is decided per batch.
      database
        .prepare(
          `UPDATE product_batches SET recall_status = ?, recall_notes = ?
           WHERE business_id = ? AND product_id = ? AND lot_number = ? AND recall_status = 'active'`
        )
        .run(nextStatus, reason, actor.businessId, row.product_id, row.lot_number);
    }

    const batch: ProductBatch = {
      id: row.id,
      businessId: row.business_id,
      productId: row.product_id,
      warehouseId: row.warehouse_id,
      lotNumber: row.lot_number,
      mfgDateIso: row.mfg_date_iso,
      expiryDateIso: row.expiry_date_iso,
      qtyOnHand: row.qty_on_hand,
      costPriceRial: auth.scopes.costPriceAllowed ? row.cost_price_rial : 0,
      supplierId: row.supplier_id ?? undefined,
      recallStatus: nextStatus,
      recallNotes: reason,
      createdAt: row.created_at,
    };

    // Only invoices whose JSON mentions this batch id or lot number can have matching allocations.
    const invoiceRows = database
      .prepare(
        'SELECT data_json FROM invoices WHERE business_id = ? AND (INSTR(data_json, ?) > 0 OR INSTR(data_json, ?) > 0)'
      )
      .all(actor.businessId, JSON.stringify(row.id), JSON.stringify(row.lot_number)) as Array<{ data_json: string }>;
    const invoices = invoiceRows.map((r) => JSON.parse(r.data_json) as InvoiceRecord);
    const productRow = database
      .prepare('SELECT id, name FROM products WHERE id = ? AND business_id = ?')
      .get(row.product_id, actor.businessId) as { id: string; name: string } | undefined;
    const trace = traceBatchRecallImpact(batch, productRow ? ([productRow] as unknown as Product[]) : [], invoices);

    insertAuditLogRow(database, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'فراخوان / قرنطینه بچ',
      targetType: 'batch',
      targetId: batch.id,
      summary: `تغییر وضعیت لات ${batch.lotNumber} به «${statusLabelFa(nextStatus)}» (${trace.affectedInvoices.length} فاکتور متأثر)`,
    });
    return { batch, trace };
  });
}

const readInstant = (value: unknown): number => {
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(ms)) throw new HttpServiceError(400, 'زمان شمارش خوانا نیست. صفحه را تازه کنید و دوباره بفرستید.');
  return ms;
};

/**
 * Corrects stock by what a count found. A row is compared with the book stock of the moment it was
 * counted (`countedAt`), and the difference is added to the stock of now: goods sold or received while
 * the count was going on stay sold or received. `sentAt` is the same device's clock when it sent the
 * rows, so a wrong clock on a phone does not move the moment of counting.
 *
 * A correction made by another count after this one was counted is not goods that moved: the shelf held
 * what was counted, so the stock becomes the counted figure plus what really came and went since. Two
 * counts of the same goods therefore correct the stock once.
 *
 * `countedBy` is set when somebody else posts a count that waited for an approval. `holdAboveValue` keeps
 * a count that is worth more than its counter may post alone, instead of refusing it.
 */
export function stocktakeTx(
  database: DatabaseSync,
  actor: Actor,
  input: { warehouseId?: unknown; counts: unknown[]; sentAt?: unknown; notes: string },
  opts: { countedBy?: { userId: string; name: string }; holdAboveValue?: boolean } = {}
): {
  updatedItems: Array<{ productId: string; name: string; oldQty: number; countedQty: number; delta: number; newQty: number }>;
  held?: HeldStockCount;
} {
  const nowMs = Date.now();
  const clockOffsetMs = input.sentAt === undefined ? 0 : nowMs - readInstant(input.sentAt);
  const seen = new Set<string>();
  const rows = input.counts.map((raw) => {
    const row = (raw ?? {}) as { productId?: unknown; countedQty?: unknown; countedAt?: unknown };
    const productId = String(row.productId || '');
    const countedQty = Number(row.countedQty);
    if (!productId || row.countedQty === null || row.countedQty === '' || !Number.isSafeInteger(countedQty) || countedQty < 0) {
      throw new HttpServiceError(400, 'تعداد شمارش‌شده باید عدد صحیح نامنفی باشد.');
    }
    if (seen.has(productId)) throw new HttpServiceError(400, 'یک کالا دو بار در برگهٔ شمارش آمده است؛ جمع آن را در یک ردیف بنویسید.');
    seen.add(productId);
    const countedMs = row.countedAt === undefined ? nowMs : Math.min(nowMs, readInstant(row.countedAt) + clockOffsetMs);
    return { productId, countedQty, countedAtIso: new Date(countedMs).toISOString() };
  });

  return runInTransaction(database, () => {
    const warehouses = listBusinessWarehouses(database, actor.businessId);
    const multiWarehouse = warehouses.length > 1;
    const requestedId = input.warehouseId ? String(input.warehouseId) : '';
    const defaultWhId = warehouses.find((w) => w.isDefault)?.id ?? warehouses[0]?.id ?? 'wh_default';
    let targetWhId: string;
    if (multiWarehouse) {
      if (!requestedId || !warehouses.some((w) => w.id === requestedId)) {
        throw new HttpServiceError(400, 'در کسب‌وکار با چند انبار، انتخاب انبارِ شمارش‌شده الزامی است.');
      }
      targetWhId = requestedId;
    } else {
      targetWhId = requestedId && warehouses.some((w) => w.id === requestedId) ? requestedId : defaultWhId;
    }
    const auth = assertActorPermission(
      database,
      actor,
      opts.countedBy ? 'inventory.adjustment.approve' : 'inventory.adjustment.create',
      { warehouseId: targetWhId },
      opts.countedBy ? 'تأیید این شمارش با مالک کسب‌وکار است.' : undefined
    );

    const movedSince = database.prepare(
      `SELECT COALESCE(SUM(qty_delta), 0) AS qty,
              COALESCE(SUM(CASE WHEN movement_type = 'stocktake' THEN qty_delta ELSE 0 END), 0) AS corrected
       FROM inventory_movements
       WHERE business_id = ? AND product_id = ? AND created_at > ? AND (? = 0 OR warehouse_id = ?)`
    );
    // Every row is read and checked before anything is written.
    const found: Array<{
      id: string; name: string; unit: string; costRial: number; countedAtIso: string;
      oldQty: number; countedQty: number; delta: number; newQty: number;
    }> = [];
    for (const { productId, countedQty, countedAtIso } of rows) {
      const prod = database
        .prepare('SELECT id, name, unit, stock_qty, cost_price_rial, kind FROM products WHERE id = ? AND business_id = ?')
        .get(productId, actor.businessId) as
        | { id: string; name: string; unit: string; stock_qty: number; cost_price_rial: number; kind: string }
        | undefined;
      if (!prod) continue;
      // Count sheets list the whole catalogue. A service has nothing to count; a figure for one is a mistake.
      if (parseProductKind(prod.kind) === 'service' && countedQty === 0) continue;
      assertKeepsStock(prod);

      // With several warehouses the count is compared with (and adjusts) that warehouse only.
      const currentQty = multiWarehouse
        ? warehouseStockQty(database, actor.businessId, prod.id, targetWhId, defaultWhId, prod.stock_qty)
        : prod.stock_qty;
      const since = movedSince.get(actor.businessId, prod.id, countedAtIso, multiWarehouse ? 1 : 0, targetWhId) as { qty: number; corrected: number };
      const oldQty = currentQty - since.qty;
      const newQty = countedQty + (since.qty - since.corrected);
      if (newQty < 0) {
        throw new HttpServiceError(
          409,
          `پس از شمارش «${prod.name}» بیشتر از تعداد شمرده‌شده از انبار بیرون رفته است؛ این کالا را دوباره بشمارید.`
        );
      }
      found.push({
        id: prod.id, name: prod.name, unit: prod.unit, costRial: prod.cost_price_rial, countedAtIso,
        oldQty, countedQty, delta: newQty - currentQty, newQty,
      });
    }

    const correctedValueRial = found.reduce((sum, row) => sum + Math.abs(row.delta) * row.costRial, 0);
    let sodException: ReturnType<typeof assertAdjustmentValue>;
    try {
      sodException = assertAdjustmentValue(database, actor, auth, correctedValueRial, undefined, opts.countedBy?.userId);
    } catch (err) {
      if (!opts.holdAboveValue || opts.countedBy || !(err instanceof HttpServiceError) || err.statusCode !== 403) throw err;
      const held = holdStockCountTx(database, actor, auth, {
        warehouseId: targetWhId,
        notes: input.notes,
        rows: found.map((row) => ({
          productId: row.id, name: row.name, unit: row.unit, bookQty: row.oldQty, countedQty: row.countedQty, countedAt: row.countedAtIso,
        })),
      });
      return { updatedItems: [], held };
    }

    const stocktakeId = `stk_${crypto.randomUUID()}`;
    const countedByFa = opts.countedBy ? `، شمارش ${opts.countedBy.name}` : '';
    for (const row of found) {
      if (row.delta === 0) continue;
      adjustStockTx(database, actor, {
        productId: row.id,
        warehouseId: targetWhId,
        delta: row.delta,
        movementType: 'stocktake',
        referenceType: 'stocktake',
        referenceId: stocktakeId,
        notes: `${input.notes.trim()} (از ${row.oldQty} به ${row.countedQty})${countedByFa}`,
        allowOtherWarehouses: !multiWarehouse,
      });
    }
    const updatedItems = found.map((row) => ({
      productId: row.id, name: row.name, oldQty: row.oldQty, countedQty: row.countedQty, delta: row.delta, newQty: row.newQty,
    }));
    const changedCount = updatedItems.filter((i) => i.delta !== 0).length;
    insertAuditLogRow(database, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ثبت انبارگردانی (شمارش دوره‌ای)',
      targetType: 'inventory',
      targetId: targetWhId,
      summary: `شمارش ${updatedItems.length} کالا (${changedCount} مورد مغایرت اصلاح شد)${countedByFa}`,
      afterJson: sodAuditJson(sodException),
    });
    return { updatedItems };
  });
}

export function createManualJournalTx(
  database: DatabaseSync,
  actor: Actor,
  input: { dateIso: string; description: string; lines: Array<Record<string, unknown>>; lockedUntilIso?: string | null }
): JournalEntry {
  if (!isIsoDate(input.dateIso)) throw new Error('تاریخ سند خوانا نیست.');
  assertPeriodNotLocked(input.dateIso, input.lockedUntilIso ?? null);
  const partyExists = database.prepare('SELECT 1 FROM parties WHERE id = ? AND business_id = ?');
  // A side that was left out is zero; one that was sent is taken exactly as it is or refused.
  const amount = (value: unknown): number => {
    if (value === undefined) return 0;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      throw new Error('مبالغ بدهکار و بستانکار باید عدد صحیح نامنفی (ریال) باشند.');
    }
    return value;
  };
  const cleanLines: JournalLine[] = input.lines.map((l) => {
    const code = String(l.accountCode) as AccountCode;
    if (!ACCOUNT_NAMES[code]) {
      throw new Error(`کد حساب نامعتبر است: ${code}`);
    }
    const debitRial = amount(l.debitRial);
    const creditRial = amount(l.creditRial);
    if ((debitRial > 0 && creditRial > 0) || (debitRial === 0 && creditRial === 0)) {
      throw new Error('هر ردیف سند باید فقط بدهکار یا فقط بستانکار غیرصفر باشد.');
    }
    const partyId = l.partyId ? String(l.partyId) : undefined;
    if (partyId && !partyExists.get(partyId, actor.businessId)) {
      throw new Error('طرف‌حساب انتخاب‌شده در این کسب‌وکار یافت نشد.');
    }
    return { accountCode: code, accountName: ACCOUNT_NAMES[code], partyId, debitRial, creditRial };
  });
  assertJournalBalanced(cleanLines);

  const entry: JournalEntry = {
    id: `jrn_man_${crypto.randomUUID()}`,
    businessId: actor.businessId,
    dateIso: input.dateIso,
    referenceType: 'manual',
    referenceId: `manual_${crypto.randomUUID()}`,
    description: input.description,
    lines: cleanLines,
    createdBy: actor.userId,
    createdAt: new Date().toISOString(),
  };
  const totalDebit = cleanLines.reduce((acc, l) => acc + l.debitRial, 0);
  // Whoever writes a manual entry posts it alone: nobody else has looked at it.
  assertActorAmountLimit(resolveActorAuth(database, actor), totalDebit);

  return runInTransaction(database, () => {
    database
      .prepare(
        `INSERT INTO journal_entries (id, business_id, date_iso, reference_type, reference_id, description, lines_json, created_by, created_at, is_reversal, reverses_entry_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`
      )
      .run(
        entry.id,
        entry.businessId,
        entry.dateIso,
        entry.referenceType,
        entry.referenceId,
        entry.description,
        JSON.stringify(entry.lines),
        entry.createdBy,
        entry.createdAt
      );
    insertAuditLogRow(database, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ثبت سند دستی تراز',
      targetType: 'journal',
      targetId: entry.id,
      summary: `سند دستی «${entry.description}» به مبلغ ${formatToman(totalDebit)}`,
    });
    return entry;
  });
}

/** Every table column (besides invoices and journals) that points at a party, with what it holds and its copy of the name. */
const PARTY_REFERENCES: ReadonlyArray<readonly [table: string, idColumn: string, kindFa: string, nameColumn?: string]> = [
  ['checks', 'party_id', 'چک', 'party_name'],
  ['checks', 'endorsed_to_party_id', 'چک واگذارشده', 'endorsed_to_party_name'],
  ['messages', 'party_id', 'پیام'],
  ['institutional_contracts', 'party_id', 'قرارداد', 'party_name'],
  ['payment_promises', 'party_id', 'قول پرداخت', 'party_name'],
  ['party_activities', 'party_id', 'فعالیت'],
  ['settlement_payments', 'party_id', 'دریافت و پرداخت', 'party_name'],
  ['sales_orders', 'party_id', 'سفارش فروش', 'party_name'],
  ['delivery_orders', 'party_id', 'حوالهٔ تحویل', 'party_name'],
  ['support_tickets', 'party_id', 'درخواست پشتیبانی', 'party_name'],
  ['customer_returns', 'party_id', 'مرجوعی', 'party_name'],
  ['product_batches', 'supplier_id', 'سری ساخت'],
  ['product_suppliers', 'supplier_id', 'قیمت خرید', 'supplier_name'],
  ['purchase_orders', 'supplier_id', 'سفارش خرید', 'supplier_name'],
  ['goods_receipt_notes', 'supplier_id', 'رسید کالا', 'supplier_name'],
];

/** What a merge of two files would move, and which one to keep: the fuller one, then the older one. */
export function previewPartyMerge(database: DatabaseSync, businessId: string, firstId: string, secondId: string): PartyMergePreview {
  const files = [firstId, secondId].map((id) => {
    const party = database
      .prepare('SELECT id, name, created_at AS createdAt FROM parties WHERE id = ? AND business_id = ?')
      .get(id, businessId) as { id: string; name: string; createdAt: string } | undefined;
    if (!party) throw new HttpServiceError(404, 'یکی از طرف‌حساب‌ها یافت نشد.');
    const documents = ([['invoices', 'party_id', 'فاکتور'], ...PARTY_REFERENCES] as typeof PARTY_REFERENCES)
      .map(([table, idColumn, kindFa]) => ({
        kindFa,
        count: Number((database.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE business_id = ? AND ${idColumn} = ?`).get(businessId, id) as { c: number }).c),
      }))
      .filter((d) => d.count > 0);
    return { ...party, documents };
  });
  const total = (file: (typeof files)[number]) => file.documents.reduce((sum, d) => sum + d.count, 0);
  const [first, second] = files;
  const keepSecond = total(second) > total(first) || (total(second) === total(first) && second.createdAt < first.createdAt);
  return { suggestedPrimaryId: (keepSecond ? second : first).id, files };
}

export function mergePartiesTx(
  database: DatabaseSync,
  actor: Actor,
  primary: { id: string; name: string },
  duplicate: { id: string; name: string }
): void {
  const nowIso = new Date().toISOString();
  runInTransaction(database, () => {
    const invRows = database
      .prepare('SELECT id, party_name, data_json FROM invoices WHERE business_id = ? AND party_id = ?')
      .all(actor.businessId, duplicate.id) as Array<{ id: string; party_name: string; data_json: string }>;
    const updateInvoice = database.prepare(
      'UPDATE invoices SET party_id = ?, party_name = ?, data_json = ?, updated_at = ? WHERE id = ? AND business_id = ?'
    );
    for (const r of invRows) {
      const inv = JSON.parse(r.data_json) as InvoiceRecord;
      inv.partyId = primary.id;
      // A posted invoice keeps the name it was printed with; only the file it belongs to changes.
      const name = inv.status === 'draft' ? primary.name : r.party_name;
      if (inv.status === 'draft') inv.partyName = name;
      inv.updatedAt = nowIso;
      updateInvoice.run(primary.id, name, JSON.stringify(inv), nowIso, r.id, actor.businessId);
    }

    for (const [table, idColumn, , nameColumn] of PARTY_REFERENCES) {
      database
        .prepare(
          `UPDATE ${table} SET ${idColumn} = ?${nameColumn ? `, ${nameColumn} = ?` : ''} WHERE business_id = ? AND ${idColumn} = ?`
        )
        .run(primary.id, ...(nameColumn ? [primary.name] : []), actor.businessId, duplicate.id);
    }

    // Posted entries are never rewritten: the link below tells readers whose they are now.
    const duplicateRow = database
      .prepare('SELECT * FROM parties WHERE id = ? AND business_id = ?')
      .get(duplicate.id, actor.businessId);
    database
      .prepare('UPDATE party_merges SET primary_party_id = ? WHERE business_id = ? AND primary_party_id = ?')
      .run(primary.id, actor.businessId, duplicate.id);
    database
      .prepare(
        `INSERT INTO party_merges (merged_party_id, business_id, primary_party_id, party_json, merged_by, merged_at_iso)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(duplicate.id, actor.businessId, primary.id, JSON.stringify(duplicateRow ?? duplicate), actor.userId, nowIso);

    database.prepare('DELETE FROM parties WHERE id = ? AND business_id = ?').run(duplicate.id, actor.businessId);

    insertAuditLogRow(database, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ادغام طرف‌حساب تکراری',
      targetType: 'party',
      targetId: primary.id,
      summary: `ادغام «${duplicate.name}» در پرونده «${primary.name}» با انتقال فاکتورها، چک‌ها، تسویه‌ها، سفارش‌ها و رسیدها؛ اسناد حسابداری ثبت‌شده تغییر نکردند`,
    });
  });
}

export const SHARED_REPORT_MAX_JOURNALS = 500;
const SHARED_REPORT_CACHE_MS = 30_000;
const sharedReportCache = new Map<string, { expiresAt: number; payload: unknown }>();

export function clearSharedAccountantReportCache(): void {
  sharedReportCache.clear();
}

export function buildSharedAccountantReport(
  database: DatabaseSync,
  token: string,
  share: { business_id: string; label: string; expires_at: string },
  today: string,
  nowMs: number = Date.now()
): unknown | null {
  const cached = sharedReportCache.get(token);
  if (cached && cached.expiresAt > nowMs) return cached.payload;

  const biz = database
    .prepare('SELECT name, trade_segment FROM businesses WHERE id = ?')
    .get(share.business_id) as { name: string; trade_segment: string } | undefined;
  if (!biz) return null;

  const entries = (
    database
      .prepare(
        `SELECT id, business_id, date_iso, reference_type, reference_id, description, lines_json, created_by, created_at, is_reversal, reverses_entry_id
         FROM journal_entries WHERE business_id = ? ORDER BY date_iso DESC, created_at DESC`
      )
      .all(share.business_id) as Array<{
      id: string;
      business_id: string;
      date_iso: string;
      reference_type: JournalEntry['referenceType'];
      reference_id: string;
      description: string;
      lines_json: string;
      created_by: string;
      created_at: string;
      is_reversal: number;
      reverses_entry_id: string | null;
    }>
  )
    .map(
      (r): JournalEntry => ({
        id: r.id,
        businessId: r.business_id,
        dateIso: r.date_iso,
        referenceType: r.reference_type,
        referenceId: r.reference_id,
        description: r.description,
        lines: JSON.parse(r.lines_json) as JournalLine[],
        createdBy: r.created_by,
        createdAt: r.created_at,
        isReversal: r.is_reversal === 1,
        reversesEntryId: r.reverses_entry_id ?? undefined,
      })
    )
    // The external accountant has no payroll access: every amount, without the details, as in the scoped snapshot.
    .map((e) => withoutPayrollDetail(e));

  const productRows = database
    .prepare('SELECT stock_qty, cost_price_rial FROM products WHERE business_id = ?')
    .all(share.business_id) as Array<{ stock_qty: number; cost_price_rial: number }>;
  const products = productRows.map((p) => ({ stockQty: p.stock_qty, costPriceRial: p.cost_price_rial })) as unknown as Product[];

  const ledger = buildLedgerAggregate(entries);
  const bs = computeBalanceSheet(entries, products, today, ledger);
  const payload = {
    businessName: biz.name,
    tradeSegment: biz.trade_segment,
    shareLabel: share.label,
    expiresAt: share.expires_at,
    generatedAt: today,
    trialBalance: ledger.trialBalance,
    pnlSummary: computeProfitAndLoss(entries, ledger),
    balanceSheetSummary: {
      totalAssetsRial: bs.assets.totalAssetsRial,
      totalLiabilitiesRial: bs.liabilities.totalLiabilitiesRial,
      totalEquityRial: bs.equity.totalEquityRial,
      balanced: bs.balanced,
    },
    journalsTotal: entries.length,
    journalsTruncated: entries.length > SHARED_REPORT_MAX_JOURNALS,
    journals: entries.slice(0, SHARED_REPORT_MAX_JOURNALS).map((j: JournalEntry) => ({
      id: j.id,
      dateIso: j.dateIso,
      description: j.description,
      isReversal: Boolean(j.isReversal),
      lines: j.lines.map((l: JournalLine) => ({
        accountCode: l.accountCode,
        accountName: l.accountName,
        debitRial: l.debitRial,
        creditRial: l.creditRial,
      })),
    })),
  };
  if (sharedReportCache.size >= 200) sharedReportCache.clear();
  sharedReportCache.set(token, { expiresAt: nowMs + SHARED_REPORT_CACHE_MS, payload });
  return payload;
}

const aiAgentLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 30,
  message: 'تعداد درخواست‌های دستیار هوشمند زیاد است. لطفاً کمی صبر کنید.',
  db,
  bucketPrefix: 'ai_agent',
});

export function registerExtensionRoutes(app: Express): void {
  // 1. Morning Executive Briefing & Proactive Anomalies (role-scoped, never leaks cash/profit to warehouse)
  app.get('/api/ai/briefing', requireAuth, (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    let snapshot;
    try {
      snapshot = getUserScopedWorkspaceSnapshot(
        db,
        { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
        { includeWorkTasks: false }
      );
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(404).json({ error: 'کسب‌وکار یافت نشد.' });
      return;
    }
    const lang: AppLanguage = req.query.lang === 'en' ? 'en' : snapshot.business.settings.language ?? 'fa';
    const rawBriefing = generateMorningBriefing(snapshot, todayIsoDate(), lang);
    const effectiveRole = snapshot.activeUserPolicy?.role ?? s.role;
    const isWarehouseOnly = effectiveRole === 'warehouse' || s.role === 'warehouse';
    const isSalesOnly = effectiveRole === 'sales' || s.role === 'salesperson';
    const canSeeFullFinancials = !isWarehouseOnly && !isSalesOnly;

    const filteredBullets = isWarehouseOnly
      ? [
          lang === 'en'
            ? `${rawBriefing.metrics.pendingReviewsCount} scanned documents awaiting review, ${rawBriefing.metrics.lowStockCount} items below reorder point, ${rawBriefing.metrics.expiringBatchesCount} expiring batches.`
            : `${toPersianDigits(rawBriefing.metrics.pendingReviewsCount)} مورد در صف تأیید عکس، ${toPersianDigits(rawBriefing.metrics.lowStockCount)} قلم نیاز به سفارش و ${toPersianDigits(rawBriefing.metrics.expiringBatchesCount)} بچ نزدیک انقضا.`,
        ]
      : isSalesOnly
        ? rawBriefing.summaryBullets.filter((b) => !/سود عملیاتی|Operating profit/i.test(b))
        : rawBriefing.summaryBullets;

    const filteredAnomalies = isWarehouseOnly
      ? rawBriefing.anomalies.filter((a) => a.category === 'stock' || a.category === 'expiry')
      : rawBriefing.anomalies;

    const filteredPriorityActions = isWarehouseOnly
      ? rawBriefing.priorityActions.filter(
          (a) => a.targetSubTab === 'inventory' || a.targetSubTab === 'review'
        )
      : rawBriefing.priorityActions;

    res.json({
      briefing: {
        ...rawBriefing,
        summaryBullets: filteredBullets,
        anomalies: filteredAnomalies,
        priorityActions: filteredPriorityActions,
        metrics: {
          ...rawBriefing.metrics,
          totalLiquidRial: canSeeFullFinancials ? rawBriefing.metrics.totalLiquidRial : null,
          operatingProfitRial: canSeeFullFinancials ? rawBriefing.metrics.operatingProfitRial : null,
          receivables7dRial: isWarehouseOnly ? null : rawBriefing.metrics.receivables7dRial,
          payables7dRial: canSeeFullFinancials ? rawBriefing.metrics.payables7dRial : null,
        },
        generatedAtIso: new Date().toISOString(),
        dataScope: isWarehouseOnly ? 'warehouse' : isSalesOnly ? 'sales' : 'full',
        source: 'deterministic_engine',
      },
    });
  });

  // 2. Multi-Tool Conversational AI Agent
  app.post('/api/ai/agent', requireAuth, aiAgentLimiter, async (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const { question, history, providerMode, lang } = req.body ?? {};
    if (!question || String(question).trim().length < 2) {
      res.status(400).json({ error: 'سؤال یا دستور خود را بنویسید.' });
      return;
    }

    let snapshot;
    try {
      snapshot = getUserScopedWorkspaceSnapshot(
        db,
        { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
        { includeWorkTasks: false }
      );
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(404).json({ error: 'کسب‌وکار یافت نشد.' });
      return;
    }

    // Express 4 does not catch async rejections: always answer, never leave the request hanging.
    try {
      const result = await runBusinessAgent({
        question: String(question),
        history: Array.isArray(history) ? history : [],
        snapshot,
        session: { userId: s.userId, role: s.role },
        providerMode: providerMode === 'local' ? 'local' : undefined,
        ai: providerMode === 'local' ? null : await localAiFor(db, s.businessId),
        lang: lang === 'en' ? 'en' : snapshot.business.settings.language ?? 'fa',
      });
      res.json({ agent: result });
    } catch (err) {
      console.error('[ai-agent] request failed:', err instanceof Error ? err.name : 'Error');
      if (!res.headersSent) {
        res.status(500).json({ error: 'دستیار هوشمند موقتاً قادر به پاسخ نیست. لطفاً دوباره تلاش کنید.' });
      }
    }
  });

  // 3. Editable Tenant-Isolated Business Memory
  app.post(
    '/api/ai/memories',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { title, content, scope = 'business' } = req.body ?? {};
      if (!title || !content) {
        res.status(400).json({ error: 'عنوان و محتوای یادداشت حافظه الزامی است.' });
        return;
      }

      const validScopes = new Set(['business', 'pricing', 'inventory', 'customer', 'policy']);
      const cleanScope: AiMemoryItem['scope'] = validScopes.has(String(scope))
        ? (String(scope) as AiMemoryItem['scope'])
        : 'business';

      try {
        const memory = createBusinessMemoryTx(
          db,
          { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
          {
            title: String(title).trim().slice(0, 80),
            content: String(content).trim().slice(0, 600),
            scope: cleanScope,
          }
        );
        res.json({ memory });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'خطا در ثبت حافظه.' });
      }
    }
  );

  app.delete(
    '/api/ai/memories/:id',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      db.prepare('DELETE FROM ai_memories WHERE id = ? AND business_id = ?').run(String(req.params.id), s.businessId);
      appendAuditLog({
        businessId: s.businessId,
        userId: s.userId,
        userName: s.name,
        userRole: s.role,
        action: 'حذف حافظه کسب‌وکار',
        targetType: 'ai_memory',
        targetId: String(req.params.id),
        summary: 'حذف یک قانون از حافظه دستیار',
      });
      res.json({ ok: true });
    }
  );

  // 4. Rules that check the records when somebody presses the button; nothing runs them by itself yet.
  const automationActor = (req: AuthenticatedRequest): Actor => {
    const s = req.session!;
    return { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role };
  };
  const answerAutomation = (res: Response, work: () => unknown) => {
    try {
      res.json(work());
    } catch (err) {
      if (err instanceof HttpServiceError) res.status(err.statusCode).json({ error: err.message });
      else {
        console.error('[automations]', err);
        res.status(500).json({ error: 'خطا در قانون بررسی. دوباره تلاش کنید.' });
      }
    }
  };
  app.post('/api/automations', requireAuth, requireRole(['owner', 'accountant']), (req: AuthenticatedRequest, res) => {
    const { promptText, title } = req.body ?? {};
    const actor = automationActor(req);
    answerAutomation(res, () =>
      executeIdempotentMutation(db, {
        businessId: actor.businessId,
        idempotencyKey: req.header('Idempotency-Key'),
        method: req.method,
        path: req.path,
        execute: () => ({
          statusCode: 200,
          body: createAutomationTx(db, actor, { promptText: String(promptText ?? ''), title: typeof title === 'string' ? title : undefined }),
        }),
      }).body
    );
  });
  app.post('/api/automations/:id/run', requireAuth, requireRole(['owner', 'accountant']), (req: AuthenticatedRequest, res) =>
    answerAutomation(res, () => runAutomation(db, automationActor(req), String(req.params.id)))
  );
  app.post('/api/automations/:id/toggle', requireAuth, requireRole(['owner', 'accountant']), (req: AuthenticatedRequest, res) =>
    answerAutomation(res, () => setAutomationEnabled(db, automationActor(req), String(req.params.id)))
  );

  // 5. Warehouses, Batch/FEFO, Transfers & Recall Traceability
  app.post(
    '/api/warehouses',
    requireAuth,
    requireRole(['owner', 'warehouse', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { name, code, location = '' } = req.body ?? {};
      if (!name) {
        res.status(400).json({ error: 'نام انبار الزامی است.' });
        return;
      }
      const wh: Warehouse = {
        id: `wh_${crypto.randomUUID()}`,
        businessId: s.businessId,
        name: String(name).trim(),
        code: String(code || `WH-${Math.floor(10 + Math.random() * 89)}`).trim(),
        location: String(location).trim(),
        isDefault: false,
        createdAt: new Date().toISOString(),
      };
      db.prepare(
        `INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`
      ).run(wh.id, wh.businessId, wh.name, wh.code, wh.location, wh.createdAt);
      repairPlaceholderWarehousePolicies(db, s.businessId);
      res.json({ warehouse: wh });
    }
  );

  app.post(
    '/api/inventory/batches',
    requireAuth,
    requireRole(['owner', 'warehouse', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { productId, warehouseId, lotNumber, mfgDateIso, expiryDateIso, qty, costPriceRial, supplierId } =
        req.body ?? {};
      const qtyInt = Number(qty);
      if (!productId || !warehouseId || !lotNumber || !expiryDateIso || !Number.isSafeInteger(qtyInt) || qtyInt <= 0) {
        res.status(400).json({ error: 'اطلاعات بچ (کالا، انبار، شماره لات، تاریخ انقضا و تعداد صحیح) کامل نیست.' });
        return;
      }
      if (!isIsoDate(expiryDateIso)) {
        res.status(400).json({ error: 'تاریخ انقضای بچ خوانا نیست.' });
        return;
      }
      // Goods that are out of date are not received. Ones that are already in stock still get their lot, so they can be found.
      if (req.body?.existingStock !== true && expiryDateIso < todayIsoDate()) {
        res.status(400).json({ error: 'تاریخ انقضای این کالا گذشته است و به انبار وارد نمی‌شود.' });
        return;
      }

      try {
        if (req.body?.existingStock === true) {
          const assigned = assignExistingStockToBatchTx(
            db,
            { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
            {
              productId: String(productId),
              warehouseId: String(warehouseId),
              qty: qtyInt,
              lotNumber: String(lotNumber),
              expiryDateIso: String(expiryDateIso),
              mfgDateIso: mfgDateIso ? String(mfgDateIso) : undefined,
            }
          );
          res.json({ batch: assigned });
          return;
        }
        const batch = runInTransaction(db, () => {
          if (!listBusinessWarehouses(db, s.businessId).some((w) => w.id === String(warehouseId))) {
            throw new HttpServiceError(404, 'انبار انتخاب‌شده در این کسب‌وکار یافت نشد.');
          }
          assertActorPermission(db, s, 'inventory.movement.create', { warehouseId: String(warehouseId) });
          const prod = db
            .prepare('SELECT id, name, stock_qty, cost_price_rial, kind FROM products WHERE id = ? AND business_id = ?')
            .get(String(productId), s.businessId) as
            | { id: string; name: string; stock_qty: number; cost_price_rial: number; kind: string }
            | undefined;
          if (!prod) {
            throw new HttpServiceError(404, 'کالا یافت نشد.');
          }
          assertKeepsStock(prod);

          const nowIso = new Date().toISOString();
          const unitCost =
            Number.isSafeInteger(Number(costPriceRial)) && Number(costPriceRial) >= 0
              ? Number(costPriceRial)
              : prod.cost_price_rial;
          const sodException = assertUnpurchasedStockValue(db, s, qtyInt * unitCost);
          const batchObj: ProductBatch = {
            id: `bat_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            businessId: s.businessId,
            productId: prod.id,
            warehouseId: String(warehouseId),
            lotNumber: String(lotNumber).trim(),
            mfgDateIso: String(mfgDateIso || todayIsoDate()),
            expiryDateIso: String(expiryDateIso),
            qtyOnHand: qtyInt,
            costPriceRial: unitCost,
            supplierId: supplierId ? String(supplierId) : undefined,
            recallStatus: 'active',
            createdAt: nowIso,
          };

          db.prepare(
            `INSERT INTO product_batches (id, business_id, product_id, warehouse_id, lot_number, mfg_date_iso, expiry_date_iso, qty_on_hand, cost_price_rial, supplier_id, recall_status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
          ).run(
            batchObj.id,
            batchObj.businessId,
            batchObj.productId,
            batchObj.warehouseId,
            batchObj.lotNumber,
            batchObj.mfgDateIso,
            batchObj.expiryDateIso,
            batchObj.qtyOnHand,
            batchObj.costPriceRial,
            batchObj.supplierId ?? null,
            batchObj.createdAt
          );

          db.prepare(
            `INSERT INTO stock_valuation_layers (
              id, business_id, product_id, warehouse_id, batch_id, source_type, source_id,
              unit_cost_rial, initial_qty, remaining_qty, acquired_date_iso, created_at
            ) VALUES (?, ?, ?, ?, ?, 'purchase', ?, ?, ?, ?, ?, ?)`
          ).run(
            `svl_bat_${batchObj.id}`,
            s.businessId,
            prod.id,
            batchObj.warehouseId,
            batchObj.id,
            batchObj.id,
            unitCost,
            qtyInt,
            qtyInt,
            todayIsoDate(),
            nowIso
          );

          const layerStats = db
            .prepare(
              'SELECT COALESCE(SUM(remaining_qty), 0) as qty, COALESCE(SUM(remaining_qty * unit_cost_rial), 0) as val FROM stock_valuation_layers WHERE business_id = ? AND product_id = ? AND remaining_qty > 0'
            )
            .get(s.businessId, prod.id) as { qty: number; val: number };
          const nextCostPrice = layerStats.qty > 0 ? roundHalfUp(layerStats.val, layerStats.qty) : unitCost;

          db.prepare(
            'UPDATE products SET stock_qty = stock_qty + ?, cost_price_rial = ?, track_batches = 1, updated_at = ? WHERE id = ? AND business_id = ?'
          ).run(qtyInt, nextCostPrice, nowIso, prod.id, s.businessId);
          postStockValueJournalTx(
            db,
            { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
            {
              valueDeltaRial: qtyInt * unitCost,
              counterAccount: '3100',
              referenceType: 'opening',
              referenceId: batchObj.id,
              description: `ورود بچ ${batchObj.lotNumber} کالای «${prod.name}» بدون فاکتور خرید`,
              dateIso: todayIsoDate(),
            }
          );

          db.prepare(
            `INSERT INTO inventory_movements (id, business_id, product_id, warehouse_id, batch_id, movement_type, qty_delta, unit_cost_rial, reference_type, reference_id, notes, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, 'purchase_receipt', ?, ?, 'batch_receipt', ?, ?, ?, ?)`
          ).run(
            `mov_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            s.businessId,
            prod.id,
            batchObj.warehouseId,
            batchObj.id,
            qtyInt,
            unitCost,
            batchObj.id,
            `ثبت رسید بچ ${batchObj.lotNumber}`,
            s.userId,
            nowIso
          );

          insertAuditLogRow(db, {
            businessId: s.businessId,
            userId: s.userId,
            userName: s.name,
            userRole: s.role,
            action: 'ورود بچ کالا به انبار',
            targetType: 'batch',
            targetId: batchObj.id,
            summary: `ورود ${qtyInt} واحد ${prod.name} (لات ${batchObj.lotNumber})`,
            afterJson: JSON.stringify({ ...batchObj, ...sodAudit(sodException) }),
          });

          return batchObj;
        });

        res.json({ batch });
      } catch (err) {
        if (err instanceof HttpServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در ثبت بچ کالا.' });
      }
    }
  );

  app.post(
    '/api/inventory/transfer',
    requireAuth,
    requireRole(['owner', 'warehouse', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { productId, fromWarehouseId, toWarehouseId, qty, notes = '' } = req.body ?? {};
      const qtyInt = Number(qty);
      if (!productId || !fromWarehouseId || !toWarehouseId || fromWarehouseId === toWarehouseId || !Number.isSafeInteger(qtyInt) || qtyInt <= 0) {
        res.status(400).json({ error: 'انبار مبدأ، مقصد، کالا و تعداد معتبر لازم است.' });
        return;
      }

      try {
        const result = transferStockTx(db, { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, {
          productId: String(productId),
          fromWarehouseId: String(fromWarehouseId),
          toWarehouseId: String(toWarehouseId),
          qty: qtyInt,
          notes: String(notes),
        });
        res.json(result);
      } catch (err) {
        if (err instanceof HttpServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در انتقال بین انبارها.' });
      }
    }
  );

  // A load of several goods: one request, one transaction, and a repeat of it moves nothing again.
  app.post(
    '/api/inventory/transfers',
    requireAuth,
    requireRole(['owner', 'warehouse', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { fromWarehouseId, toWarehouseId, lines, notes = '' } = req.body ?? {};
      if (typeof fromWarehouseId !== 'string' || typeof toWarehouseId !== 'string' || !fromWarehouseId || !toWarehouseId || fromWarehouseId === toWarehouseId) {
        res.status(400).json({ error: 'انبار مبدأ و مقصد را جدا از هم انتخاب کنید.' });
        return;
      }
      if (!Array.isArray(lines) || lines.length === 0) {
        res.status(400).json({ error: 'دست‌کم یک کالا برای انتقال بفرستید.' });
        return;
      }
      if (lines.length > TRANSFER_LINES_MAX) {
        res.status(400).json({ error: `یک انتقال بیشتر از ${formatNumberFa(TRANSFER_LINES_MAX)} کالا نمی‌برد؛ آن را دو بار بفرستید.` });
        return;
      }
      const wanted: Array<{ productId: string; qty: number }> = [];
      for (const line of lines as Array<{ productId?: unknown; qty?: unknown }>) {
        if (!line || typeof line.productId !== 'string' || !line.productId || typeof line.qty !== 'number' || !Number.isSafeInteger(line.qty) || line.qty <= 0) {
          res.status(400).json({ error: 'تعداد هر کالا باید عدد درستِ بیشتر از صفر باشد.' });
          return;
        }
        wanted.push({ productId: line.productId, qty: line.qty });
      }
      try {
        const result = executeIdempotentMutation(db, {
          businessId: s.businessId,
          idempotencyKey: req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined),
          method: req.method,
          path: req.path,
          requestBody: { fromWarehouseId, toWarehouseId, lines: wanted, notes },
          execute: () => ({
            body: transferManyTx(db, { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, {
              fromWarehouseId, toWarehouseId, lines: wanted, notes: String(notes).slice(0, 200),
            }),
          }),
        });
        res.status(result.statusCode).json(result.body);
      } catch (err) {
        if (err instanceof HttpServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'انتقال ثبت نشد.' });
      }
    }
  );

  app.post(
    '/api/inventory/batches/:id/recall',
    requireAuth,
    requireRole(['owner', 'warehouse', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { status = 'recalled', reason = 'فراخوان کیفی / قرنطینه' } = req.body ?? {};
      const nextStatus = status === 'active' || status === 'quarantined' ? status : 'recalled';
      try {
        res.json(recallBatchTx(db, { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, String(req.params.id), nextStatus, String(reason)));
      } catch (err) {
        if (err instanceof HttpServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در ثبت فراخوان بچ.' });
      }
    }
  );

  // 6. Institutional Contracts (Medical Hospitals / Clinics / Enterprise Buyers)
  app.post(
    '/api/contracts',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { partyId, title, discountBps = 0, paymentTermsDays = 30, startDateIso, endDateIso, notes = '' } = req.body ?? {};
      const party = db
        .prepare('SELECT id, name FROM parties WHERE id = ? AND business_id = ?')
        .get(String(partyId), s.businessId) as { id: string; name: string } | undefined;
      if (!party || !title) {
        res.status(400).json({ error: 'طرف‌حساب و عنوان قرارداد الزامی است.' });
        return;
      }
      if (!Number.isInteger(discountBps) || discountBps < 0 || discountBps > 5000) {
        res.status(400).json({ error: 'تخفیف قرارداد باید عددی از صفر تا ۵۰ درصد باشد.' });
        return;
      }
      if (!Number.isInteger(paymentTermsDays) || paymentTermsDays < 0 || paymentTermsDays > 3650) {
        res.status(400).json({ error: 'مهلت تسویهٔ قرارداد باید عدد صحیح روز باشد؛ برای فروش نقدی صفر.' });
        return;
      }

      const contract: InstitutionalContract = {
        id: `ctr_${crypto.randomUUID()}`,
        businessId: s.businessId,
        partyId: party.id,
        partyName: party.name,
        title: String(title).trim(),
        discountBps,
        paymentTermsDays,
        startDateIso: String(startDateIso || todayIsoDate()),
        endDateIso: String(endDateIso || todayIsoDate()),
        status: 'active',
        notes: String(notes),
        createdAt: new Date().toISOString(),
      };

      runInTransaction(db, () => {
        db.prepare(
          `INSERT INTO institutional_contracts (id, business_id, party_id, party_name, title, discount_bps, payment_terms_days, start_date_iso, end_date_iso, status, notes, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`
        ).run(
          contract.id,
          contract.businessId,
          contract.partyId,
          contract.partyName,
          contract.title,
          contract.discountBps,
          contract.paymentTermsDays,
          contract.startDateIso,
          contract.endDateIso,
          contract.notes ?? '',
          contract.createdAt
        );

        // The sale form offers what the file of the customer says, so the days go there beside the discount.
        db.prepare(
          'UPDATE parties SET pricing_tier = ?, contract_discount_bps = ?, payment_terms_days = COALESCE(?, payment_terms_days) WHERE id = ? AND business_id = ?'
        ).run('institutional', contract.discountBps, req.body?.paymentTermsDays ?? null, party.id, s.businessId);
      });

      appendAuditLog({
        businessId: s.businessId,
        userId: s.userId,
        userName: s.name,
        userRole: s.role,
        action: 'ثبت قرارداد سازمانی',
        targetType: 'contract',
        targetId: contract.id,
        summary: `قرارداد «${contract.title}» با ${party.name}`,
      });

      res.json({ contract });
    }
  );

  // 7. Convert Quotation / Proforma / Order to Confirmed Invoice (Atomic + Idempotent + FEFO + COGS)
  app.post(
    '/api/invoices/:id/convert',
    requireAuth,
    requireRole(['owner', 'accountant', 'salesperson']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const idemKey = req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined);
      try {
        const result = executeIdempotentMutation(db, {
          businessId: s.businessId,
          idempotencyKey: idemKey,
          method: req.method,
          path: req.path,
          execute: () => ({
            statusCode: 200,
            body: convertDocumentToInvoiceTx(db, {
              actor: { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
              sourceInvoiceId: String(req.params.id),
            }),
          }),
        });
        res.status(result.statusCode).json(result.body);
      } catch (err) {
        if (err instanceof HttpServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در تبدیل پیش‌فاکتور.' });
      }
    }
  );

  // 8. Manual Balanced Double-Entry Journal Entry (Accountant / Owner Pro Mode)
  app.post(
    '/api/journal/manual',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const biz = getBusinessById(s.businessId);
      if (!biz) {
        res.status(404).json({ error: 'کسب‌وکار یافت نشد.' });
        return;
      }

      const { dateIso = todayIsoDate(), description, lines } = req.body ?? {};
      if (!description || String(description).trim().length < 3) {
        res.status(400).json({ error: 'شرح سند حسابداری الزامی است.' });
        return;
      }
      if (!Array.isArray(lines) || lines.length < 2) {
        res.status(400).json({ error: 'سند حسابداری باید حداقل دو ردیف بدهکار و بستانکار داشته باشد.' });
        return;
      }

      try {
        const result = executeIdempotentMutation(db, {
          businessId: s.businessId,
          idempotencyKey: req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined),
          method: req.method,
          path: req.path,
          execute: () => ({
            statusCode: 200,
            body: {
              entry: createManualJournalTx(db, { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, {
                dateIso: String(dateIso),
                description: String(description).trim(),
                lines,
                lockedUntilIso: biz.settings.lockedUntilIso,
              }),
            },
          }),
        });
        res.status(result.statusCode).json(result.body);
      } catch (err) {
        res.status(err instanceof HttpServiceError ? err.statusCode : 400).json({ error: err instanceof Error ? err.message : 'خطا در ثبت سند حسابداری.' });
      }
    }
  );

  // Takes back the last step of a cheque that was pressed by mistake; before any step, its registration
  app.post(
    '/api/checks/:id/step-back',
    requireAuth,
    requirePermission('finance.check.manage'),
    serviceMutation('این اصلاح انجام نشد.', (actor, id, body) =>
      stepBackCheckTx(db, actor, { checkId: id, expectedStatus: body.expectedStatus, reason: body.reason })
    )
  );

  // Takes back a manual entry or an expense with a mirror entry
  for (const [path, failFa, run] of [
    ['/api/journal/:id/reverse', 'برگرداندن سند انجام نشد.', (actor, id, body) => reverseEntryTx(db, actor, { entryId: id }, body.reason)],
    ['/api/expenses/:id/reverse', 'برگرداندن هزینه انجام نشد.', (actor, id, body) => reverseEntryTx(db, actor, { expenseId: id }, body.reason)],
  ] as MutationRoute[]) {
    app.post(path, requireAuth, requirePermission('finance.journal.reverse'), serviceMutation(failFa, run));
  }

  // Cheque payments posted by older versions without a cheque record, and recording their cheque
  app.get('/api/checks/missing', requireAuth, requireRole(['owner', 'accountant']), (req: AuthenticatedRequest, res) => {
    res.json({ missing: findChequePaymentsWithoutCheque(db, req.session!.businessId) });
  });

  app.post(
    '/api/checks/missing',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { documentType, documentId, cheque } = req.body ?? {};
      try {
        const result = executeIdempotentMutation(db, {
          businessId: s.businessId,
          idempotencyKey: req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined),
          method: req.method,
          path: req.path,
          execute: () => ({
            statusCode: 201,
            body: registerMissingChequeTx(
              db,
              { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
              {
                documentType: documentType === 'settlement' ? 'settlement' : 'invoice',
                documentId: String(documentId ?? ''),
                cheque: cheque ?? {},
              }
            ),
          }),
        });
        res.status(result.statusCode).json(result.body);
      } catch (err) {
        const status = err instanceof HttpServiceError ? err.statusCode : 400;
        res.status(status).json({ error: err instanceof Error ? err.message : 'خطا در ثبت چک.' });
      }
    }
  );

  // Stock value against account 1200, and the owner-confirmed correction of what older versions left out
  app.get('/api/accounting/inventory-position', requireAuth, requireRole(['owner', 'accountant']), (req: AuthenticatedRequest, res) => {
    res.json(computeInventoryLedgerPosition(db, req.session!.businessId));
  });

  app.post(
    '/api/accounting/inventory-correction',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const expectedGapRial = Number(req.body?.expectedGapRial);
      if (!Number.isSafeInteger(expectedGapRial)) {
        res.status(400).json({ error: 'مبلغ اختلافی را که تأیید می‌کنید ارسال کنید.' });
        return;
      }
      try {
        const result = executeIdempotentMutation(db, {
          businessId: s.businessId,
          idempotencyKey: req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined),
          method: req.method,
          path: req.path,
          execute: () => ({
            statusCode: 201,
            body: postInventoryLedgerCorrectionTx(
              db,
              { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
              { expectedGapRial }
            ),
          }),
        });
        res.status(result.statusCode).json(result.body);
      } catch (err) {
        const status = err instanceof HttpServiceError ? err.statusCode : 400;
        res.status(status).json({ error: err instanceof Error ? err.message : 'خطا در ثبت سند اصلاحی.' });
      }
    }
  );

  // 9. Payment Promises Tracking
  type PromiseParty = { id: string; name: string; type: PartyType; assigned_salesperson_id: string | null };
  const createPromiseTx = (actor: Actor, body: Record<string, unknown>) => {
    const { partyId, checkId, amountRial, notes = '' } = body;
    const party = db
      .prepare('SELECT id, name, type, assigned_salesperson_id FROM parties WHERE id = ? AND business_id = ?')
      .get(String(partyId), actor.businessId) as PromiseParty | undefined;
    if (!party) throw new HttpServiceError(400, 'طرف‌حساب انتخاب‌شده یافت نشد.');
    assertCanEditParty(db, actor, { type: party.type, assignedSalespersonId: party.assigned_salesperson_id });
    if (checkId && !db.prepare('SELECT 1 FROM checks WHERE id = ? AND business_id = ?').get(String(checkId), actor.businessId)) {
      throw new HttpServiceError(400, 'چک انتخاب‌شده یافت نشد.');
    }
    const amt = Number(amountRial);
    if (!Number.isSafeInteger(amt) || amt <= 0) {
      throw new HttpServiceError(400, 'مبلغ قول پرداخت باید عدد صحیح مثبت (ریال) باشد.');
    }
    const promisedDateIso = optionalComingDay(body.promisedDateIso, 'تاریخ قول پرداخت') ?? todayIsoDate();

    const promise: PaymentPromise = {
      id: `prm_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      businessId: actor.businessId,
      partyId: party.id,
      partyName: party.name,
      checkId: checkId ? String(checkId) : undefined,
      promisedDateIso,
      amountRial: amt,
      status: 'open',
      notes: String(notes).trim(),
      createdAt: new Date().toISOString(),
    };
    db.prepare(
      `INSERT INTO payment_promises (id, business_id, party_id, party_name, check_id, promised_date_iso, amount_rial, status, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`
    ).run(
      promise.id,
      promise.businessId,
      promise.partyId,
      promise.partyName,
      promise.checkId ?? null,
      promise.promisedDateIso,
      promise.amountRial,
      promise.notes ?? '',
      promise.createdAt
    );
    appendAuditLog({
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ثبت قول پرداخت',
      targetType: 'promise',
      targetId: promise.id,
      summary: `قول پرداخت ${party.name} به مبلغ ${formatToman(amt)} تا ${promise.promisedDateIso}`,
    });
    return { promise };
  };

  const setPromiseStatusTx = (actor: Actor, promiseId: string, status: unknown) => {
    const nextStatus: PaymentPromise['status'] = status === 'kept' ? 'kept' : status === 'broken' ? 'broken' : 'open';
    const existing = db
      .prepare(
        `SELECT pp.id, pp.party_name, p.type, p.assigned_salesperson_id
         FROM payment_promises pp LEFT JOIN parties p ON p.id = pp.party_id AND p.business_id = pp.business_id
         WHERE pp.id = ? AND pp.business_id = ?`
      )
      .get(promiseId, actor.businessId) as
      | (Pick<PromiseParty, 'id' | 'assigned_salesperson_id'> & { party_name: string; type: PartyType | null })
      | undefined;
    if (!existing) throw new HttpServiceError(404, 'قول پرداخت یافت نشد.');
    assertCanEditParty(db, actor, { type: existing.type ?? 'customer', assignedSalespersonId: existing.assigned_salesperson_id });

    db.prepare('UPDATE payment_promises SET status = ? WHERE id = ? AND business_id = ?').run(nextStatus, existing.id, actor.businessId);
    appendAuditLog({
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'به‌روزرسانی قول پرداخت',
      targetType: 'promise',
      targetId: existing.id,
      summary: `تغییر وضعیت قول پرداخت ${existing.party_name} به «${statusLabelFa(nextStatus)}»`,
    });
    return { ok: true, status: nextStatus };
  };

  for (const [path, failFa, run] of [
    ['/api/checks/promises', 'خطا در ثبت قول پرداخت.', (actor, _id, body) => createPromiseTx(actor, body)],
    ['/api/checks/promises/:id/status', 'خطا در تغییر وضعیت قول پرداخت.', (actor, id, body) => setPromiseStatusTx(actor, id, body.status)],
  ] as MutationRoute[]) {
    app.post(path, requireAuth, requireRole(['owner', 'accountant', 'salesperson']), serviceMutation(failFa, run));
  }

  // 10. Mobile Stocktake / Cycle Count
  app.post(
    '/api/inventory/stocktake',
    requireAuth,
    requireRole(['owner', 'warehouse', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { warehouseId, counts, sentAt, notes = 'انبارگردانی دوره‌ای' } = req.body ?? {};
      if (!Array.isArray(counts) || counts.length === 0) {
        res.status(400).json({ error: 'حداقل یک ردیف شمارش ارسال کنید.' });
        return;
      }

      try {
        const result = executeIdempotentMutation(db, {
          businessId: s.businessId,
          idempotencyKey: req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined),
          method: req.method,
          path: req.path,
          // A retry is sent later than the first attempt; the rest of it must be the same.
          requestBody: { warehouseId, counts, notes },
          execute: (): { statusCode?: number; body: Record<string, unknown> } => {
            // A count worth more than its counter may post alone is kept for the owner, not refused.
            const { updatedItems, held } = stocktakeTx(
              db,
              { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
              { warehouseId, counts, sentAt, notes: String(notes) },
              { holdAboveValue: true }
            );
            return held ? { statusCode: 202, body: { ok: true, held: true, request: held, updatedItems } } : { body: { ok: true, updatedItems } };
          },
        });
        res.status(result.statusCode).json(result.body);
      } catch (err) {
        if (err instanceof HttpServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در ثبت انبارگردانی.' });
      }
    }
  );

  // A count that waits for an approval: posted or sent back by one who may approve a correction, taken back by its counter.
  const heldCountRoute = (run: (actor: Actor, id: string, body: Record<string, unknown>) => Record<string, unknown>) =>
    (req: AuthenticatedRequest, res: Response) => {
      const s = req.session!;
      try {
        const done = runInTransaction(db, () =>
          run({ userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, String(req.params.id), (req.body ?? {}) as Record<string, unknown>)
        );
        res.json({ ok: true, ...done });
      } catch (err) {
        if (err instanceof HttpServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در ثبت شمارش.' });
      }
    };
  app.post(
    '/api/inventory/stock-counts/:id/post',
    requireAuth,
    heldCountRoute((actor, id) => {
      const held = waitingCountFor(db, actor, id);
      const { updatedItems } = stocktakeTx(
        db,
        actor,
        {
          warehouseId: held.warehouseId,
          counts: held.rows.map((row) => ({ productId: row.productId, countedQty: row.countedQty, countedAt: row.countedAt })),
          notes: held.notes || 'انبارگردانی دوره‌ای',
        },
        { countedBy: { userId: held.countedBy, name: held.countedByName } }
      );
      markHeldCountPosted(db, actor, id);
      return { updatedItems };
    })
  );
  app.post('/api/inventory/stock-counts/:id/return', requireAuth, heldCountRoute((actor, id, body) => (returnHeldStockCountTx(db, actor, id, body.note), {})));
  app.post('/api/inventory/stock-counts/:id/withdraw', requireAuth, heldCountRoute((actor, id) => (withdrawHeldStockCountTx(db, actor, id), {})));

  app.get('/api/parties/merge-preview', requireAuth, requireRole(['owner', 'accountant']), (req: AuthenticatedRequest, res) => {
    const [first, second] = [String(req.query.a ?? ''), String(req.query.b ?? '')];
    if (!first || !second || first === second) {
      res.status(400).json({ error: 'دو طرف‌حساب متفاوت برای ادغام انتخاب کنید.' });
      return;
    }
    try {
      res.json(previewPartyMerge(db, req.session!.businessId, first, second));
    } catch (err) {
      if (!(err instanceof HttpServiceError)) throw err;
      res.status(err.statusCode).json({ error: err.message });
    }
  });

  // 11. Controlled Duplicate Party Merge (Atomic SQLite Transaction)
  app.post(
    '/api/parties/merge',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { primaryPartyId, duplicatePartyId } = req.body ?? {};
      if (!primaryPartyId || !duplicatePartyId || primaryPartyId === duplicatePartyId) {
        res.status(400).json({ error: 'دو طرف‌حساب متفاوت برای ادغام انتخاب کنید.' });
        return;
      }

      const primary = db
        .prepare('SELECT id, name FROM parties WHERE id = ? AND business_id = ?')
        .get(String(primaryPartyId), s.businessId) as { id: string; name: string } | undefined;
      const duplicate = db
        .prepare('SELECT id, name FROM parties WHERE id = ? AND business_id = ?')
        .get(String(duplicatePartyId), s.businessId) as { id: string; name: string } | undefined;

      if (!primary || !duplicate) {
        res.status(404).json({ error: 'یکی از طرف‌حساب‌ها یافت نشد.' });
        return;
      }

      try {
        mergePartiesTx(db, { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, primary, duplicate);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'خطا در ادغام طرف‌حساب.' });
        return;
      }

      res.json({ ok: true, primaryPartyId: primary.id });
    }
  );

  // 12. HR & Payroll (Optional Module)
  for (const [path, failFa, run] of [
    ['/api/hr/employees', 'خطا در ثبت همکار.', (actor, _id, body) => createEmployeeTx(db, actor, body)],
    ['/api/hr/employees/:id', 'خطا در ویرایش پرونده همکار.', (actor, id, body) => updateEmployeeTx(db, actor, id, body)],
    ['/api/hr/employees/:id/status', 'خطا در تغییر وضعیت همکار.', (actor, id, body) => setEmployeeStatusTx(db, actor, id, body)],
  ] as MutationRoute[]) {
    app.post(path, requireAuth, requirePermission('hr.employee.manage'), serviceMutation(failFa, run));
  }

  app.post(
    '/api/hr/payslip-preview',
    requireAuth,
    requirePermission('hr.payroll.read'),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { employeeId, overtimeRial = 0, bonusRial = 0, deductionRial = 0, applyInsurance7Pct = true } =
        req.body ?? {};

      const emp = db
        .prepare('SELECT * FROM employees WHERE id = ? AND business_id = ?')
        .get(String(employeeId), s.businessId) as
        | {
            id: string;
            full_name: string;
            role_title: string;
            base_salary_rial: number;
            advances_rial: number;
          }
        | undefined;
      if (!emp) {
        res.status(404).json({ error: 'پرونده همکار یافت نشد.' });
        return;
      }

      const overtime = Math.max(0, Math.round(Number(overtimeRial) || 0));
      const bonus = Math.max(0, Math.round(Number(bonusRial) || 0));
      const deduction = Math.max(0, Math.round(Number(deductionRial) || 0));
      const grossRial = emp.base_salary_rial + overtime + bonus;
      const insuranceEmployeeRial = applyInsurance7Pct ? Math.round(emp.base_salary_rial * 0.07) : 0;
      const totalDeductionsRial = insuranceEmployeeRial + emp.advances_rial + deduction;
      const netPayableRial = Math.max(0, grossRial - totalDeductionsRial);

      res.json({
        preview: {
          employeeId: emp.id,
          fullName: emp.full_name,
          roleTitle: emp.role_title,
          baseSalaryRial: emp.base_salary_rial,
          overtimeRial: overtime,
          bonusRial: bonus,
          grossRial,
          insuranceEmployeeRial,
          advancesRial: emp.advances_rial,
          otherDeductionRial: deduction,
          netPayableRial,
          disclaimerFa:
            'این پیش‌نویس بر اساس فرمول پایه محاسبه شده و پیش از پرداخت نهایی باید با ضوابط بیمه تأمین اجتماعی و مالیات حقوق بررسی شود.',
        },
      });
    }
  );

  // 13. Fixed Assets & Loan Obligations: each is saved together with its journal entry
  for (const [path, failFa, run] of [
    ['/api/assets', 'خطا در ثبت دارایی ثابت.', (actor, _id, body) => createFixedAssetTx(db, actor, body)],
    ['/api/assets/:id/opening-entry', 'خطا در ثبت دارایی در دفتر.', (actor, id) => postAssetOpeningTx(db, actor, id)],
    ['/api/loans', 'خطا در ثبت وام.', (actor, _id, body) => createLoanTx(db, actor, body)],
    ['/api/loans/:id/opening-entry', 'خطا در ثبت وام در دفتر.', (actor, id, body) => postLoanOpeningTx(db, actor, id, body.balanceRial)],
    ['/api/loans/:id/payments', 'خطا در ثبت قسط.', (actor, id, body) => payLoanInstalmentTx(db, actor, id, body)],
  ] as MutationRoute[]) {
    app.post(path, requireAuth, requireRole(['owner', 'accountant']), serviceMutation(failFa, run));
  }

  // 14. Reads a text aloud on the local speech model
  app.post('/api/ai/tts', requireAuth, aiAgentLimiter, async (req: AuthenticatedRequest, res) => {
    const { text, lang } = req.body ?? {};
    if (!text || String(text).trim().length < 2) {
      res.status(400).json({ error: 'متنی برای خواندن ارسال نشده است.' });
      return;
    }
    try {
      const ai = await localAiFor(db, req.session!.businessId);
      // The browser may still read it with a voice installed on the device.
      const audioBase64 = ai?.transport.speak ? await ai.transport.speak(String(text).slice(0, 1500), lang === 'en' ? 'en' : 'fa') : null;
      res.json(audioBase64 ? { audioDataUrl: `data:audio/wav;base64,${audioBase64}`, provider: ai!.label } : { fallbackToBrowser: true });
    } catch (err) {
      noteAiFailure(err);
      res.json({ fallbackToBrowser: true });
    }
  });

  // 15. Read-Only External Accountant Share Links (Create, List, Revoke, Public View)
  const sharePublicLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 40,
    message: 'تعداد درخواست‌های لینک گزارش حسابدار بیش از حد مجاز است.',
    db,
    bucketPrefix: 'share_public',
  });

  type ShareRow = { id: string; token: string; label: string; expires_at: string; revoked: number; created_at: string };
  const shareOf = (r: ShareRow) => ({
    id: r.id,
    token: r.token,
    label: r.label,
    expiresAt: r.expires_at,
    revoked: r.revoked === 1,
    createdAt: r.created_at,
  });

  app.get(
    '/api/accountant/shares',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const rows = db
        .prepare(
          'SELECT id, token, label, expires_at, revoked, created_at FROM accountant_shares WHERE business_id = ? ORDER BY created_at DESC'
        )
        .all(s.businessId) as unknown as ShareRow[];
      res.json({ shares: rows.map(shareOf) });
    }
  );

  const createShareTx = (s: Actor, input: Record<string, unknown>): { shareId: string } => {
    const { label = 'لینک گزارش برای حسابدار رسمی', expiresInDays = 30 } = input;
    const days = Math.max(1, Math.min(90, Number(expiresInDays) || 30));
    const expiresAt = addDaysIso(todayIsoDate(), days);
    const id = `shr_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    db.prepare(
      `INSERT INTO accountant_shares (id, token, business_id, label, expires_at, revoked, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)`
    ).run(
      id, crypto.randomBytes(24).toString('hex'), s.businessId, String(label).trim().slice(0, 80) || 'گزارش حسابدار',
      expiresAt, s.userId, new Date().toISOString()
    );
    appendAuditLog({
      businessId: s.businessId,
      userId: s.userId,
      userName: s.name,
      userRole: s.role,
      action: 'ایجاد لینک اشتراک حسابدار',
      targetType: 'accountant_share',
      targetId: id,
      summary: `ایجاد لینک فقط‌خواندنی برای حسابدار (${String(label).trim()}) تا ${expiresAt}`,
    });
    return { shareId: id };
  };

  app.post(
    '/api/accountant/shares',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      // The kept answer names the link only by its id, so its secret stays in one table.
      const result = executeIdempotentMutation<{ shareId: string } | { error: string }>(db, {
        businessId: s.businessId,
        idempotencyKey: req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined),
        method: req.method,
        path: req.path,
        execute: () => ({
          body: createShareTx({ userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, req.body ?? {}),
        }),
      });
      if (!('shareId' in result.body)) {
        res.status(result.statusCode).json(result.body);
        return;
      }
      const row = db
        .prepare('SELECT id, token, label, expires_at, revoked, created_at FROM accountant_shares WHERE id = ? AND business_id = ?')
        .get(result.body.shareId, s.businessId) as ShareRow;
      res.json({ share: shareOf(row) });
    }
  );

  app.delete(
    '/api/accountant/shares/:id',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const existing = db
        .prepare('SELECT id, label FROM accountant_shares WHERE id = ? AND business_id = ?')
        .get(String(req.params.id), s.businessId) as { id: string; label: string } | undefined;
      if (!existing) {
        res.status(404).json({ error: 'لینک اشتراک یافت نشد.' });
        return;
      }
      db.prepare('UPDATE accountant_shares SET revoked = 1 WHERE id = ? AND business_id = ?').run(
        existing.id,
        s.businessId
      );
      appendAuditLog({
        businessId: s.businessId,
        userId: s.userId,
        userName: s.name,
        userRole: s.role,
        action: 'لغو لینک اشتراک حسابدار',
        targetType: 'accountant_share',
        targetId: existing.id,
        summary: `لغو دسترسی لینک «${existing.label}»`,
      });
      res.json({ ok: true });
    }
  );

  // Public Read-Only Shared Financial Report (no user credentials or private PII exposed)
  app.get('/api/accountant/shared/:token', sharePublicLimiter, (req, res) => {
    const token = String(req.params.token || '').trim();
    if (!token || token.length < 16) {
      res.status(404).json({ error: 'لینک گزارش نامعتبر است.' });
      return;
    }
    const share = db
      .prepare('SELECT * FROM accountant_shares WHERE token = ?')
      .get(token) as
      | {
          id: string;
          business_id: string;
          label: string;
          expires_at: string;
          revoked: number;
          created_at: string;
        }
      | undefined;

    if (!share) {
      res.status(404).json({ error: 'لینک گزارش یافت نشد.' });
      return;
    }
    if (share.revoked === 1) {
      res.status(410).json({ error: 'این لینک توسط مالک کسب‌وکار لغو شده است.' });
      return;
    }
    if (share.expires_at < todayIsoDate()) {
      res.status(410).json({ error: 'مهلت اعتبار این لینک به پایان رسیده است.' });
      return;
    }

    const payload = buildSharedAccountantReport(db, token, share, todayIsoDate());
    if (!payload) {
      res.status(404).json({ error: 'کسب‌وکار یافت نشد.' });
      return;
    }
    res.json(payload);
  });
}
