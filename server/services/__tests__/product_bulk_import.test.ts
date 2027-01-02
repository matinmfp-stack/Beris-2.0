// Five hundred goods from a price list: what the file says is what the catalogue holds, and stock is posted only
// when the person asked for it and gave its cost.
import { describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { addMember, BIZ, makeTeamDb } from '../../__tests__/helpers/teamFixture.ts';
import { commitOnboardingImportTx, getOnboardingImportBatchTx, stageOnboardingImportTx } from '../dataImportService.ts';

/** `byLot`: the business keeps its goods by lot and expiry, as a medical supplier does. */
const team = (byLot = false) => {
  const db = makeTeamDb();
  db.prepare("UPDATE businesses SET settings_json = json_set(settings_json, '$.enabledModules', json(?)) WHERE id = ?").run(byLot ? '["medical_supplies"]' : '[]', BIZ);
  return { db, owner: addMember(db, { id: 'u_owner', role: 'admin', warehouses: ['wh_a', 'wh_b'] }) };
};
const product = (db: DatabaseSync, name: string) =>
  db.prepare('SELECT id, sku, barcode, unit, category, brand, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold FROM products WHERE business_id = ? AND name = ?').get(BIZ, name) as
    { id: string; sku: string; barcode: string | null; unit: string; category: string | null; brand: string | null; unit_price_rial: number; cost_price_rial: number; stock_qty: number; min_stock_threshold: number };
const openings = (db: DatabaseSync, id: string) =>
  db.prepare("SELECT 1 FROM journal_entries WHERE business_id = ? AND reference_type = 'opening' AND reference_id = ?").all(BIZ, id);
const movements = (db: DatabaseSync, id: string) =>
  db.prepare("SELECT warehouse_id, qty_delta, unit_cost_rial FROM inventory_movements WHERE product_id = ? AND reference_type = 'opening'").all(id);

describe('goods from a price list', () => {
  it('keep the category, the brand and the barcode the file gives', () => {
    const { db, owner } = team();
    const staged = stageOnboardingImportTx(db, owner, {
      kind: 'products',
      rows: [{ name: 'برنج طارم ۱۰ کیلویی', unit: 'کیسه', unitPriceRial: 9_500_000, costPriceRial: 8_200_000, category: 'برنج', brand: 'بامداد', barcode: '6260000000017' }],
    });
    commitOnboardingImportTx(db, owner, staged.batchId);
    expect(product(db, 'برنج طارم ۱۰ کیلویی')).toMatchObject({
      unit: 'کیسه', category: 'برنج', brand: 'بامداد', barcode: '6260000000017', unit_price_rial: 9_500_000, cost_price_rial: 8_200_000,
    });
  });

  it('get a code as a hand-made product does, and no minimum stock nobody typed', () => {
    const { db, owner } = team();
    const staged = stageOnboardingImportTx(db, owner, {
      kind: 'products',
      rows: [{ name: 'نمک', unitPriceRial: 100_000, costPriceRial: 80_000 }, { name: 'شکر', unitPriceRial: 600_000, costPriceRial: 500_000 }],
    });
    // Two rows without a code are not doubles of each other, and an automatic code is nothing to warn about.
    expect(staged.previewRows.map((row) => [row.status, row.warnings])).toEqual([['ready', []], ['ready', []]]);
    commitOnboardingImportTx(db, owner, staged.batchId);
    const [salt, sugar] = [product(db, 'نمک'), product(db, 'شکر')];
    expect(salt.sku).toMatch(/^K-\d+$/);
    expect(sugar.sku).toMatch(/^K-\d+$/);
    expect(salt.sku).not.toBe(sugar.sku);
    expect([salt.min_stock_threshold, sugar.min_stock_threshold]).toEqual([0, 0]);
  });

  it('leave one entry in the history for the list, not one for each product', () => {
    const { db, owner } = team();
    const staged = stageOnboardingImportTx(db, owner, { kind: 'products', rows: [{ name: 'نمک', unitPriceRial: 100_000 }, { name: 'شکر', unitPriceRial: 600_000 }] });
    commitOnboardingImportTx(db, owner, staged.batchId);
    expect(db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE business_id = ? AND target_type = 'product'").get(BIZ)).toEqual({ c: 0 });
    expect(db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE business_id = ? AND action = 'ثبت قطعی بسته ورود داده'").get(BIZ)).toEqual({ c: 1 });
  });
});

describe('the opening stock of a price list', () => {
  const rows = [
    { name: 'با بها', unitPriceRial: 450_000, costPriceRial: 300_000, stockQty: 25 },
    { name: 'بی بها', unitPriceRial: 450_000, stockQty: 10 },
    { name: 'بی موجودی', unitPriceRial: 450_000, costPriceRial: 300_000 },
  ];

  it('is posted when the person asks, for the rows that give their cost, into the default warehouse', () => {
    const { db, owner } = team();
    const staged = stageOnboardingImportTx(db, owner, { kind: 'products', rows, openingStock: 'post' });
    // Said before anything is posted, so the person confirms a figure they saw.
    expect(staged.openingStock).toEqual({ rows: 1, valueRial: 7_500_000, withoutCost: 1 });

    const result = commitOnboardingImportTx(db, owner, staged.batchId);
    expect(result.importedCount).toBe(3);
    expect(result.openingStock).toEqual({ products: 1, valueRial: 7_500_000 });

    const known = product(db, 'با بها');
    expect(known.stock_qty).toBe(25);
    expect(movements(db, known.id)).toEqual([{ warehouse_id: 'wh_a', qty_delta: 25, unit_cost_rial: 300_000 }]);
    expect(openings(db, known.id)).toHaveLength(1);

    const unknown = product(db, 'بی بها');
    expect(unknown.stock_qty).toBe(0);
    expect(openings(db, unknown.id)).toEqual([]);
    expect(result.reviewRows?.find((row) => row.name === 'بی بها')?.reason.join(' ')).toContain('بهای خرید ندارد');
    expect(result.reviewRows?.some((row) => row.name === 'با بها' || row.name === 'بی موجودی')).toBe(false);
    // The history says in words what the list did to the stock.
    expect(db.prepare("SELECT summary FROM audit_logs WHERE business_id = ? AND action = 'ثبت قطعی بسته ورود داده'").get(BIZ))
      .toEqual({ summary: 'ثبت 3 کالا از فهرست؛ موجودی اولیهٔ 1 کالا به ارزش 7500000 ریال؛ 1 مورد ناتمام' });
  });

  it('is said again when the list is opened later from the history, before it is saved', () => {
    const { db, owner } = team();
    const staged = stageOnboardingImportTx(db, owner, { kind: 'products', rows, openingStock: 'post' });
    expect(getOnboardingImportBatchTx(db, owner, staged.batchId).openingStock).toEqual({ rows: 1, valueRial: 7_500_000, withoutCost: 1 });
  });

  it('is not posted unless asked', () => {
    const { db, owner } = team();
    const staged = stageOnboardingImportTx(db, owner, { kind: 'products', rows });
    expect(staged.openingStock).toEqual({ rows: 0, valueRial: 0, withoutCost: 0 });
    const result = commitOnboardingImportTx(db, owner, staged.batchId);
    expect(result.openingStock).toEqual({ products: 0, valueRial: 0 });
    expect(product(db, 'با بها').stock_qty).toBe(0);
    expect(db.prepare("SELECT COUNT(*) AS c FROM journal_entries WHERE business_id = ? AND reference_type = 'opening'").get(BIZ)).toEqual({ c: 0 });
  });

  it('is left to the product page where goods are kept by lot', () => {
    const { db, owner } = team(true);
    const staged = stageOnboardingImportTx(db, owner, { kind: 'products', rows, openingStock: 'post' });
    expect(staged.openingStock).toEqual({ rows: 0, valueRial: 0, withoutCost: 0 });
    expect(staged.previewRows[0].warnings.join(' ')).toContain('شماره لات');
    const result = commitOnboardingImportTx(db, owner, staged.batchId);
    expect(product(db, 'با بها').stock_qty).toBe(0);
    expect(result.reviewRows?.find((row) => row.name === 'با بها')?.reason.join(' ')).toContain('شماره لات');
  });
});
