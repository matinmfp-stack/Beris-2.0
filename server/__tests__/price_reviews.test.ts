import { beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { createInvoiceTx, confirmDraftInvoiceTx, reverseConfirmedInvoiceTx } from '../services/invoiceLifecycleService.ts';
import { listOpenPriceReviews, settlePriceReviewsTx } from '../services/priceReviewService.ts';
import { addMember, BIZ, DAY, makeTeamDb, type TeamActor } from './helpers/teamFixture.ts';

let db: DatabaseSync;
let buyer: TeamActor;
let owner: TeamActor;
beforeEach(() => {
  db = makeTeamDb();
  buyer = addMember(db, { id: 'u_buyer', role: 'buyer' });
  owner = addMember(db, { id: 'u_owner', role: 'admin' });
});

/** The fixture's product costs 700,000 and sells for 1,000,000. A buyer writes a purchase; the owner or the accountant posts it. */
const buy = (unitPriceRial: number, opts: { qty?: number; confirmNow?: boolean; productId?: string } = {}) =>
  createInvoiceTx(db, {
    actor: opts.confirmNow === false ? buyer : owner, type: 'purchase', partyId: 'pty_sup', issueDateIso: DAY, confirmNow: opts.confirmNow ?? true,
    lines: [{ productId: opts.productId ?? 'prd_x', description: 'کالا', qty: opts.qty ?? 10, unit: 'عدد', unitPriceRial }],
  }).invoice;
const open = () => listOpenPriceReviews(db, BIZ);

describe('a purchase that cost more than the goods did before asks for a look at the sale price', () => {
  it('keeps what the goods cost before and what they were bought at, with the invoice that said so', () => {
    const inv = buy(800_000);
    expect(open()).toEqual([
      expect.objectContaining({ productId: 'prd_x', invoiceId: inv.id, invoiceNumber: inv.number, costBeforeRial: 700_000, boughtAtRial: 800_000 }),
    ]);
  });

  it.each([700_000, 650_000, 706_000])('asks nothing for a purchase at the old cost, below it, or above it by less than a hundredth (%d)', (price) => {
    buy(price);
    expect(open()).toEqual([]);
  });

  it('asks nothing while the purchase is only a draft, and asks when it is posted', () => {
    const draft = buy(800_000, { confirmNow: false });
    expect(open()).toEqual([]);
    confirmDraftInvoiceTx(db, { actor: owner, invoiceId: draft.id });
    expect(open()).toHaveLength(1);
  });

  it('asks nothing for goods that have no price to sell at, or were never bought before', () => {
    const add = db.prepare(
      `INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
       VALUES (?, ?, ?, ?, 'عدد', ?, ?, 0, 0, 0)`
    );
    add.run('prd_free', BIZ, 'SKU-F', 'بی‌قیمت', 0, 500_000);
    add.run('prd_new', BIZ, 'SKU-N', 'تازه', 900_000, 0);
    buy(800_000, { productId: 'prd_free' });
    buy(800_000, { productId: 'prd_new' });
    expect(open()).toEqual([]);
  });

  it('keeps one question for a product: a later purchase moves the price it was bought at, not the cost it is measured from', () => {
    buy(800_000);
    const later = buy(900_000);
    expect(open()).toEqual([expect.objectContaining({ productId: 'prd_x', invoiceId: later.id, costBeforeRial: 700_000, boughtAtRial: 900_000 })]);
  });

  it('drops the question when the next purchase is back at the old cost', () => {
    buy(800_000);
    buy(700_000);
    expect(open()).toEqual([]);
  });

  it('drops the question when the purchase that raised it is reversed', () => {
    const inv = buy(800_000);
    reverseConfirmedInvoiceTx(db, { actor: owner, invoiceId: inv.id, reason: 'ثبت اشتباه' });
    expect(open()).toEqual([]);
  });

  it('is settled by the person who decided, whether the price changed or was kept', () => {
    buy(800_000);
    expect(settlePriceReviewsTx(db, BIZ, ['prd_x', 'prd_none'], owner.userId, 'kept')).toBe(1);
    expect(open()).toEqual([]);
    const row = db.prepare('SELECT outcome, settled_by FROM price_reviews').get() as { outcome: string; settled_by: string };
    expect(row).toEqual({ outcome: 'kept', settled_by: 'u_owner' });
  });

  it.each(['changed', 'kept'] as const)('after an answer (%s), measures the next purchase from the price that was answered for, not from the mix of old and new stock', (outcome) => {
    buy(800_000);
    settlePriceReviewsTx(db, BIZ, ['prd_x'], owner.userId, outcome);
    // the same goods at nearly the same price: the person has already looked at this
    buy(800_000);
    buy(805_000);
    expect(open()).toEqual([]);
    // small rises add up against the price that was answered for
    buy(812_000);
    expect(open()).toEqual([expect.objectContaining({ costBeforeRial: 800_000, boughtAtRial: 812_000 })]);
  });

  it('goes back to what the goods cost on average when the purchase that was answered for is reversed', () => {
    const inv = buy(800_000);
    settlePriceReviewsTx(db, BIZ, ['prd_x'], owner.userId, 'changed');
    reverseConfirmedInvoiceTx(db, { actor: owner, invoiceId: inv.id, reason: 'ثبت اشتباه' });
    expect(db.prepare('SELECT outcome FROM price_reviews').get()).toEqual({ outcome: 'reversed' });
    const costNow = Number((db.prepare("SELECT cost_price_rial AS cost FROM products WHERE id = 'prd_x'").get() as { cost: number }).cost);
    buy(costNow * 2);
    expect(open()).toEqual([expect.objectContaining({ costBeforeRial: costNow, boughtAtRial: costNow * 2 })]);
  });
});
