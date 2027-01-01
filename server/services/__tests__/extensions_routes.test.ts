import { beforeEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from '../../migrations.ts';
import {
  buildSharedAccountantReport,
  clearSharedAccountantReportCache,
  createBusinessMemoryTx,
  createManualJournalTx,
  mergePartiesTx,
  previewPartyMerge,
  recallBatchTx,
  SHARED_REPORT_MAX_JOURNALS,
  stocktakeTx,
  transferStockTx,
} from '../../routes/extensions.ts';

const actor = { userId: 'u1', businessId: 'biz_a', name: 'مدیر', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';

function makeDb() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  for (const id of ['biz_a', 'biz_b']) {
    db.prepare(
      `INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
       VALUES (?, ?, 'general', 'مالک', '{}', 0, ?)`
    ).run(id, `کسب‌وکار ${id}`, NOW);
  }
  const insWh = db.prepare(
    `INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES (?, ?, ?, ?, '', ?, ?)`
  );
  insWh.run('wh_main', 'biz_a', 'مرکزی', 'W1', 1, NOW);
  insWh.run('wh_two', 'biz_a', 'دوم', 'W2', 0, NOW);
  insWh.run('wh_other', 'biz_b', 'بیگانه', 'W3', 1, NOW);
  const insProd = db.prepare(
    `INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
     VALUES (?, ?, ?, ?, 'عدد', 200, 100, ?, 1, 0)`
  );
  insProd.run('prd_1', 'biz_a', 'S1', 'کالا', 10);
  const insParty = db.prepare(
    `INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
     VALUES (?, ?, ?, 'customer', '', '', 0, ?)`
  );
  insParty.run('pty_a', 'biz_a', 'مشتری الف', NOW);
  insParty.run('pty_dup', 'biz_a', 'مشتری تکراری', NOW);
  insParty.run('pty_foreign', 'biz_b', 'مشتری بیگانه', NOW);
  return db;
}

const count = (db: DatabaseSync, sql: string, ...args: string[]) =>
  (db.prepare(sql).get(...args) as { c: number }).c;

describe('stock transfer', () => {
  let db: DatabaseSync;
  beforeEach(() => {
    db = makeDb();
  });

  it('rejects a quantity the source warehouse does not hold', () => {
    expect(() =>
      transferStockTx(db, actor, { productId: 'prd_1', fromWarehouseId: 'wh_two', toWarehouseId: 'wh_main', qty: 1 })
    ).toThrow(/کافی نیست/);
    expect(() =>
      transferStockTx(db, actor, { productId: 'prd_1', fromWarehouseId: 'wh_main', toWarehouseId: 'wh_two', qty: 11 })
    ).toThrow(/کافی نیست/);
    expect(count(db, 'SELECT COUNT(*) c FROM inventory_movements')).toBe(0);
  });

  it('rejects warehouses of another business', () => {
    expect(() =>
      transferStockTx(db, actor, { productId: 'prd_1', fromWarehouseId: 'wh_main', toWarehouseId: 'wh_other', qty: 1 })
    ).toThrow();
  });

  it('creates collision-free movement ids and tracks per-warehouse stock', () => {
    for (let i = 0; i < 3; i++) {
      transferStockTx(db, actor, { productId: 'prd_1', fromWarehouseId: 'wh_main', toWarehouseId: 'wh_two', qty: 2 });
    }
    expect(count(db, 'SELECT COUNT(*) c FROM inventory_movements')).toBe(6);
    // 6 left in main, 6 moved: moving 5 more from main must fail, from the second warehouse must work
    expect(() =>
      transferStockTx(db, actor, { productId: 'prd_1', fromWarehouseId: 'wh_main', toWarehouseId: 'wh_two', qty: 5 })
    ).toThrow(/کافی نیست/);
    transferStockTx(db, actor, { productId: 'prd_1', fromWarehouseId: 'wh_two', toWarehouseId: 'wh_main', qty: 6 });
  });
});

describe('batch recall', () => {
  it('404s before any UPDATE for unknown or foreign batches', () => {
    const db = makeDb();
    db.prepare(
      `INSERT INTO product_batches (id, business_id, product_id, warehouse_id, lot_number, mfg_date_iso, expiry_date_iso, qty_on_hand, cost_price_rial, created_at)
       VALUES ('bat_b', 'biz_b', 'prd_x', 'wh_other', 'L1', '2026-01-01', '2027-01-01', 5, 1, ?)`
    ).run(NOW);
    expect(() => recallBatchTx(db, actor, 'nope', 'recalled', 'r')).toThrow(/بچ یافت نشد/);
    expect(() => recallBatchTx(db, actor, 'bat_b', 'recalled', 'r')).toThrow(/بچ یافت نشد/);
    const row = db.prepare("SELECT recall_status FROM product_batches WHERE id='bat_b'").get() as { recall_status: string };
    expect(row.recall_status).toBe('active');
  });

  it('updates own batch and traces affected invoices', () => {
    const db = makeDb();
    db.prepare(
      `INSERT INTO product_batches (id, business_id, product_id, warehouse_id, lot_number, mfg_date_iso, expiry_date_iso, qty_on_hand, cost_price_rial, created_at)
       VALUES ('bat_a', 'biz_a', 'prd_1', 'wh_main', 'LOT-9', '2026-01-01', '2027-01-01', 5, 1, ?)`
    ).run(NOW);
    const inv = {
      id: 'inv_1', number: 'F1', status: 'confirmed', type: 'sale', partyId: 'pty_a', partyName: 'مشتری الف',
      issueDateIso: '2026-12-01', batchAllocations: [{ batchId: 'bat_a', lotNumber: 'LOT-9', qty: 3 }],
    };
    db.prepare(
      `INSERT INTO invoices (id, business_id, number, type, status, party_id, party_name, issue_date_iso, due_date_iso, data_json, created_by, created_at)
       VALUES ('inv_1', 'biz_a', 'F1', 'sale', 'confirmed', 'pty_a', 'مشتری الف', '2026-12-01', '2026-12-01', ?, 'u1', ?)`
    ).run(JSON.stringify(inv), NOW);
    const res = recallBatchTx(db, actor, 'bat_a', 'recalled', 'نقص');
    expect(res.batch.recallStatus).toBe('recalled');
    expect(res.trace.totalDeliveredQty).toBe(3);
  });
});

describe('stocktake', () => {
  it('rejects negative / non-integer counts without writing anything', () => {
    const db = makeDb();
    expect(() => stocktakeTx(db, actor, { warehouseId: 'wh_main', counts: [{ productId: 'prd_1', countedQty: -1 }], notes: 'n' })).toThrow();
    expect(() => stocktakeTx(db, actor, { warehouseId: 'wh_main', counts: [{ productId: 'prd_1', countedQty: 2.5 }], notes: 'n' })).toThrow();
    expect(() => stocktakeTx(db, actor, { warehouseId: 'wh_main', counts: [{ productId: 'prd_1', countedQty: null }], notes: 'n' })).toThrow();
    expect(count(db, 'SELECT COUNT(*) c FROM inventory_movements')).toBe(0);
  });

  it('requires an explicit warehouse when the business has several', () => {
    const db = makeDb();
    expect(() => stocktakeTx(db, actor, { counts: [{ productId: 'prd_1', countedQty: 4 }], notes: 'n' })).toThrow(/انبار/);
    expect(() => stocktakeTx(db, actor, { warehouseId: 'wh_other', counts: [{ productId: 'prd_1', countedQty: 4 }], notes: 'n' })).toThrow(/انبار/);
  });

  it('compares against the chosen warehouse, not the global stock', () => {
    const db = makeDb();
    transferStockTx(db, actor, { productId: 'prd_1', fromWarehouseId: 'wh_main', toWarehouseId: 'wh_two', qty: 4 });
    // wh_two holds 4; counting 3 there is a delta of -1 and global stock goes 10 -> 9
    const res = stocktakeTx(db, actor, { warehouseId: 'wh_two', counts: [{ productId: 'prd_1', countedQty: 3 }], notes: 'n' });
    expect(res.updatedItems[0]).toMatchObject({ oldQty: 4, countedQty: 3, delta: -1 });
    const p = db.prepare("SELECT stock_qty FROM products WHERE id='prd_1'").get() as { stock_qty: number };
    expect(p.stock_qty).toBe(9);
  });

  it('single-warehouse business keeps the previous behaviour', () => {
    const db = makeDb();
    db.prepare("DELETE FROM warehouses WHERE id = 'wh_two'").run();
    const res = stocktakeTx(db, actor, { counts: [{ productId: 'prd_1', countedQty: 7 }], notes: 'n' });
    expect(res.updatedItems[0].delta).toBe(-3);
    const p = db.prepare("SELECT stock_qty FROM products WHERE id='prd_1'").get() as { stock_qty: number };
    expect(p.stock_qty).toBe(7);
  });
});

describe('a count corrects stock by the difference found at the moment of counting (STK-01, STK-02)', () => {
  const stockOf = (db: DatabaseSync) =>
    (db.prepare("SELECT stock_qty FROM products WHERE id = 'prd_1'").get() as { stock_qty: number }).stock_qty;
  const sell = (db: DatabaseSync, qty: number, atIso: string) => {
    db.prepare("UPDATE products SET stock_qty = stock_qty - ? WHERE id = 'prd_1'").run(qty);
    db.prepare(
      `INSERT INTO inventory_movements (id, business_id, product_id, warehouse_id, movement_type, qty_delta, unit_cost_rial, created_by, created_at)
       VALUES (?, 'biz_a', 'prd_1', 'wh_main', 'sale', ?, 100, 'u1', ?)`
    ).run(`mv_${qty}_${atIso}`, -qty, atIso);
  };
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

  it('leaves a sale made between counting and submitting alone', () => {
    const db = makeDb();
    sell(db, 4, ago(2));
    const res = stocktakeTx(db, actor, {
      warehouseId: 'wh_main',
      counts: [{ productId: 'prd_1', countedQty: 10, countedAt: ago(5) }],
      sentAt: new Date().toISOString(),
      notes: 'n',
    });
    expect(res.updatedItems[0]).toMatchObject({ oldQty: 10, countedQty: 10, delta: 0, newQty: 6 });
    expect(stockOf(db)).toBe(6);
    expect(count(db, 'SELECT COUNT(*) c FROM journal_entries')).toBe(0);
  });

  it('adds the difference to the stock of the moment it is posted', () => {
    const db = makeDb();
    sell(db, 4, ago(2));
    const res = stocktakeTx(db, actor, {
      warehouseId: 'wh_main',
      counts: [{ productId: 'prd_1', countedQty: 9, countedAt: ago(5) }],
      sentAt: new Date().toISOString(),
      notes: 'n',
    });
    expect(res.updatedItems[0]).toMatchObject({ oldQty: 10, countedQty: 9, delta: -1, newQty: 5 });
    expect(stockOf(db)).toBe(5);
  });

  it('does not depend on the clock of the device that counted', () => {
    const db = makeDb();
    sell(db, 4, ago(2));
    // The phone is three hours ahead; it counted five of its own minutes before sending.
    const phone = (minutesAgo: number) => new Date(Date.now() + 180 * 60_000 - minutesAgo * 60_000).toISOString();
    const res = stocktakeTx(db, actor, {
      warehouseId: 'wh_main',
      counts: [{ productId: 'prd_1', countedQty: 10, countedAt: phone(5) }],
      sentAt: phone(0),
      notes: 'n',
    });
    expect(res.updatedItems[0].delta).toBe(0);
    expect(stockOf(db)).toBe(6);
  });

  it('refuses a count that would leave less than nothing and changes no other row', () => {
    const db = makeDb();
    sell(db, 9, ago(2));
    expect(() =>
      stocktakeTx(db, actor, {
        warehouseId: 'wh_main',
        counts: [{ productId: 'prd_1', countedQty: 5, countedAt: ago(5) }],
        sentAt: new Date().toISOString(),
        notes: 'n',
      })
    ).toThrow(/دوباره بشمارید/);
    expect(stockOf(db)).toBe(1);
  });

  it('refuses an unreadable time and the same item twice', () => {
    const db = makeDb();
    const row = { productId: 'prd_1', countedQty: 5 };
    expect(() => stocktakeTx(db, actor, { warehouseId: 'wh_main', counts: [{ ...row, countedAt: 'دیروز' }], notes: 'n' })).toThrow(/زمان/);
    expect(() => stocktakeTx(db, actor, { warehouseId: 'wh_main', counts: [row, row], notes: 'n' })).toThrow(/دو بار/);
    expect(stockOf(db)).toBe(10);
  });
});

describe('manual journal and memories are atomic', () => {
  const lines = (partyId?: string) => [
    { accountCode: '1010', debitRial: 100, creditRial: 0, partyId },
    { accountCode: '4100', debitRial: 0, creditRial: 100 },
  ];

  it('rejects a party from another business and writes nothing', () => {
    const db = makeDb();
    expect(() =>
      createManualJournalTx(db, actor, { dateIso: '2026-12-22', description: 'سند آزمایشی', lines: lines('pty_foreign') })
    ).toThrow(/طرف‌حساب/);
    expect(count(db, 'SELECT COUNT(*) c FROM journal_entries')).toBe(0);
  });

  it('writes entry and audit log together', () => {
    const db = makeDb();
    createManualJournalTx(db, actor, { dateIso: '2026-12-22', description: 'سند آزمایشی', lines: lines('pty_a') });
    expect(count(db, 'SELECT COUNT(*) c FROM journal_entries')).toBe(1);
    expect(count(db, 'SELECT COUNT(*) c FROM audit_logs')).toBe(1);
  });

  it('is stored as a manual entry, not as an opening balance', () => {
    const db = makeDb();
    const entry = createManualJournalTx(db, actor, { dateIso: '2026-12-22', description: 'سند آزمایشی', lines: lines('pty_a') });
    expect(entry.referenceType).toBe('manual');
    expect(db.prepare('SELECT reference_type FROM journal_entries WHERE id = ?').get(entry.id)).toEqual({ reference_type: 'manual' });
  });

  it('FIN-03: refuses an amount it would have to change, and a date that is not one', () => {
    const db = makeDb();
    const entry = (debitRial: unknown, creditRial: unknown, dateIso = '2026-12-22') => () =>
      createManualJournalTx(db, actor, {
        dateIso,
        description: 'سند آزمایشی',
        // Balanced whenever an unreadable amount is read as zero.
        lines: [
          { accountCode: '1010', debitRial, creditRial: 500 },
          { accountCode: '1020', debitRial: 500, creditRial },
        ],
      });
    for (const bad of ['abc', '12,5', '125', null, Number.NaN, true]) expect(entry(bad, 0), String(bad)).toThrow();
    expect(entry(0, 0, '1405/10/01')).toThrow();
    expect(entry(0, 0, '2026-02-31')).toThrow();
    expect(count(db, 'SELECT COUNT(*) c FROM journal_entries')).toBe(0);
    entry(0, 0)();
    expect(count(db, 'SELECT COUNT(*) c FROM journal_entries')).toBe(1);
  });

  it('rolls back the journal row when the audit log insert fails', () => {
    const db = makeDb();
    db.exec('DROP TABLE audit_logs');
    expect(() =>
      createManualJournalTx(db, actor, { dateIso: '2026-12-22', description: 'سند آزمایشی', lines: lines() })
    ).toThrow();
    expect(count(db, 'SELECT COUNT(*) c FROM journal_entries')).toBe(0);
  });

  it('rolls back a memory when its audit log fails', () => {
    const db = makeDb();
    db.exec('DROP TABLE audit_logs');
    expect(() => createBusinessMemoryTx(db, actor, { title: 't', content: 'c', scope: 'business' })).toThrow();
    expect(count(db, 'SELECT COUNT(*) c FROM ai_memories')).toBe(0);
  });
});

describe('party merge', () => {
  it('keeps posted entries as they were and records who the party is now', () => {
    const db = makeDb();
    const ins = db.prepare(
      `INSERT INTO journal_entries (id, business_id, date_iso, reference_type, reference_id, description, lines_json, created_by, created_at)
       VALUES (?, ?, '2026-12-01', 'invoice', ?, 'd', ?, 'u1', ?)`
    );
    ins.run('j1', 'biz_a', 'r1', JSON.stringify([{ accountCode: '1100', accountName: 'x', partyId: 'pty_dup', debitRial: 5, creditRial: 0 }]), NOW);
    ins.run('j2', 'biz_a', 'r2', JSON.stringify([{ accountCode: '1100', accountName: 'x', partyId: 'pty_a', debitRial: 5, creditRial: 0 }]), NOW);
    mergePartiesTx(db, actor, { id: 'pty_a', name: 'مشتری الف' }, { id: 'pty_dup', name: 'مشتری تکراری' });
    const j1 = db.prepare("SELECT lines_json FROM journal_entries WHERE id='j1'").get() as { lines_json: string };
    expect(JSON.parse(j1.lines_json)[0].partyId).toBe('pty_dup');
    expect(db.prepare('SELECT merged_party_id AS m, primary_party_id AS p FROM party_merges').all()).toEqual([{ m: 'pty_dup', p: 'pty_a' }]);
    expect(count(db, "SELECT COUNT(*) c FROM parties WHERE id='pty_dup'")).toBe(0);
  });

  const invoice = (db: DatabaseSync, id: string, partyId: string, partyName: string, status: string) =>
    db.prepare(
      `INSERT INTO invoices (id, business_id, number, type, status, party_id, party_name, issue_date_iso, due_date_iso, data_json, created_by, created_at)
       VALUES (?, 'biz_a', ?, 'sale', ?, ?, ?, '2026-12-01', '2026-12-01', ?, 'u1', ?)`
    ).run(id, id.toUpperCase(), status, partyId, partyName, JSON.stringify({ id, status, partyId, partyName }), NOW);

  it('SAL-03: a posted invoice moves to the other file but keeps the name it was printed with', () => {
    const db = makeDb();
    for (const status of ['confirmed', 'reversed', 'draft']) invoice(db, `f_${status}`, 'pty_dup', 'مشتری تکراری', status);
    mergePartiesTx(db, actor, { id: 'pty_a', name: 'مشتری الف' }, { id: 'pty_dup', name: 'مشتری تکراری' });
    const rows = db.prepare("SELECT id, party_id, party_name, json_extract(data_json, '$.partyId') AS file, json_extract(data_json, '$.partyName') AS printed FROM invoices ORDER BY id").all();
    expect(rows).toEqual([
      { id: 'f_confirmed', party_id: 'pty_a', party_name: 'مشتری تکراری', file: 'pty_a', printed: 'مشتری تکراری' },
      { id: 'f_draft', party_id: 'pty_a', party_name: 'مشتری الف', file: 'pty_a', printed: 'مشتری الف' },
      { id: 'f_reversed', party_id: 'pty_a', party_name: 'مشتری تکراری', file: 'pty_a', printed: 'مشتری تکراری' },
    ]);
  });

  it('SAL-03: the preview counts what each file holds and proposes to keep the fuller one, then the older one', () => {
    const db = makeDb();
    db.exec("UPDATE parties SET created_at = '2026-01-01' WHERE id = 'pty_dup'");
    expect(previewPartyMerge(db, 'biz_a', 'pty_a', 'pty_dup')).toEqual({
      suggestedPrimaryId: 'pty_dup',
      files: [
        { id: 'pty_a', name: 'مشتری الف', createdAt: NOW, documents: [] },
        { id: 'pty_dup', name: 'مشتری تکراری', createdAt: '2026-01-01', documents: [] },
      ],
    });
    invoice(db, 'f1', 'pty_a', 'مشتری الف', 'confirmed');
    invoice(db, 'f2', 'pty_a', 'مشتری الف', 'draft');
    db.exec(`INSERT INTO payment_promises (id, business_id, party_id, party_name, promised_date_iso, amount_rial, status, notes, created_at)
      VALUES ('pr1', 'biz_a', 'pty_a', 'مشتری الف', '2026-12-30', 10, 'open', '', '${NOW}')`);
    const preview = previewPartyMerge(db, 'biz_a', 'pty_a', 'pty_dup');
    expect(preview.suggestedPrimaryId).toBe('pty_a');
    expect(preview.files[0].documents).toEqual([{ kindFa: 'فاکتور', count: 2 }, { kindFa: 'قول پرداخت', count: 1 }]);
    expect(() => previewPartyMerge(db, 'biz_a', 'pty_a', 'pty_foreign')).toThrow(/یافت نشد/);
  });
});

describe('public shared accountant report', () => {
  const share = { business_id: 'biz_a', label: 'گزارش', expires_at: '2099-01-01' };

  function addEntries(db: DatabaseSync, n: number, description = 'فروش') {
    const ins = db.prepare(
      `INSERT INTO journal_entries (id, business_id, date_iso, reference_type, reference_id, description, lines_json, created_by, created_at)
       VALUES (?, 'biz_a', '2026-12-01', 'invoice', ?, ?, ?, 'u1', ?)`
    );
    const lines = JSON.stringify([
      { accountCode: '1010', accountName: 'صندوق', debitRial: 10, creditRial: 0 },
      { accountCode: '4100', accountName: 'فروش', debitRial: 0, creditRial: 10 },
    ]);
    for (let i = 0; i < n; i++) ins.run(`${description}_${i}_${Math.random()}`, `ref_${description}_${i}`, description, lines, NOW);
  }

  it('caps journals, flags truncation and caches for 30 seconds', () => {
    clearSharedAccountantReportCache();
    const db = makeDb();
    addEntries(db, SHARED_REPORT_MAX_JOURNALS + 20);
    const p1 = buildSharedAccountantReport(db, 'tok_cap_1234567890', share, '2026-12-28', 1000) as {
      journals: unknown[]; journalsTruncated: boolean; journalsTotal: number;
    };
    expect(p1.journals).toHaveLength(SHARED_REPORT_MAX_JOURNALS);
    expect(p1.journalsTruncated).toBe(true);
    expect(p1.journalsTotal).toBe(SHARED_REPORT_MAX_JOURNALS + 20);
    addEntries(db, 5, 'بعدی');
    const p2 = buildSharedAccountantReport(db, 'tok_cap_1234567890', share, '2026-12-28', 20_000);
    expect(p2).toBe(p1); // cached
    const p3 = buildSharedAccountantReport(db, 'tok_cap_1234567890', share, '2026-12-28', 40_000) as { journalsTotal: number };
    expect(p3.journalsTotal).toBe(SHARED_REPORT_MAX_JOURNALS + 25);
  });

  it('FIN-02: counts payroll in every figure and shows it without its details', () => {
    clearSharedAccountantReportCache();
    const db = makeDb();
    addEntries(db, 2, 'فروش');
    addEntries(db, 3, 'پرداخت حقوق آذر علی نمونه');
    addEntries(db, 1, 'هزینه مشاوره حقوقی');
    const p = buildSharedAccountantReport(db, 'tok_payroll_1234567', share, '2026-12-28', 1) as {
      journals: Array<{ description: string; lines: Array<{ accountName: string }> }>; journalsTotal: number;
      trialBalance: Array<{ accountCode: string; debitTotalRial: number }>;
    };
    expect(p.journalsTotal).toBe(6);
    expect(p.trialBalance.find((r) => r.accountCode === '1010')?.debitTotalRial).toBe(60);
    expect(p.journals.map((j) => j.description).sort()).toEqual(
      ['سند با جزئیات محدود', 'سند با جزئیات محدود', 'سند با جزئیات محدود', 'فروش', 'فروش', 'هزینه مشاوره حقوقی'].sort()
    );
  });
});
