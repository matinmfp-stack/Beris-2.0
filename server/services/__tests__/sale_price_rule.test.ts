// A sale under the price list: the seller says why, the server checks it against its own list, and the document keeps it.
import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { addMember, BIZ, DAY, makeTeamDb, statusOf, type TeamActor } from '../../__tests__/helpers/teamFixture.ts';
import { convertDocumentToInvoiceTx, createInvoiceTx, HttpServiceError } from '../invoiceLifecycleService.ts';

let db: DatabaseSync;
let owner: TeamActor;
let seller: TeamActor;
let buyer: TeamActor;

beforeEach(() => {
  db = makeTeamDb();
  owner = addMember(db, { id: 'u_owner', role: 'admin' });
  seller = addMember(db, { id: 'u_sales', role: 'sales' });
  buyer = addMember(db, { id: 'u_buyer', role: 'buyer' });
});

/** The list gives 1,000,000 for one of the goods. */
const sale = (actor: TeamActor, unitPriceRial: number, over: Record<string, unknown> = {}) =>
  createInvoiceTx(db, {
    actor, type: 'sale', partyId: 'pty_mine', issueDateIso: DAY, confirmNow: false,
    lines: [{ productId: 'prd_x', description: 'کالا', qty: 2, unit: 'عدد', unitPriceRial }],
    ...over,
  }).invoice;
const refusal = (fn: () => unknown): HttpServiceError => {
  try {
    fn();
  } catch (err) {
    return err as HttpServiceError;
  }
  throw new Error('it was not refused');
};
const invoices = () => Number((db.prepare('SELECT COUNT(*) AS n FROM invoices').get() as { n: number }).n);

describe('a seller who sells under the list price', () => {
  it('is asked why, with the rows and both prices, and nothing is written', () => {
    const error = refusal(() => sale(seller, 900_000));
    expect(error.statusCode).toBe(409);
    expect(error.message).toContain('«کالا»');
    expect(error.message).toContain('دلیل');
    expect(error.details).toMatchObject({
      priceChange: { lines: [{ description: 'کالا', listUnitPriceRial: 1_000_000, unitPriceRial: 900_000 }], extraDiscountRial: 0 },
    });
    expect(invoices()).toBe(0);
  });

  it('a reason that says nothing is no reason', () => {
    expect(statusOf(() => sale(seller, 900_000, { priceChangeReason: ' .. ' }))).toBe(409);
  });

  it('with a reason the draft is made, and it keeps what was changed, why and by whom', () => {
    const inv = sale(seller, 900_000, { priceChangeReason: '  مشتری قدیمی،   خرید عمده ' });
    expect(inv.status).toBe('draft');
    expect(inv.priceChange).toEqual({
      lines: [{ description: 'کالا', listUnitPriceRial: 1_000_000, unitPriceRial: 900_000 }],
      extraDiscountRial: 0,
      reason: 'مشتری قدیمی، خرید عمده',
      byName: seller.name,
    });
    const kept = JSON.parse((db.prepare('SELECT data_json FROM invoices WHERE id = ?').get(inv.id) as { data_json: string }).data_json);
    expect(kept.priceChange.reason).toBe('مشتری قدیمی، خرید عمده');
  });

  it('is asked nothing at the list price or above it, and the document carries no mark', () => {
    expect(sale(seller, 1_000_000).priceChange).toBeUndefined();
    expect(sale(seller, 1_100_000).priceChange).toBeUndefined();
  });

  it('is asked about a discount on the whole invoice that the contract of the customer does not give', () => {
    const error = refusal(() => sale(seller, 1_000_000, { invoiceDiscountRial: 150_000 }));
    expect(error.statusCode).toBe(409);
    expect(error.message).toContain('تخفیف');
    expect(error.details).toMatchObject({ priceChange: { lines: [], extraDiscountRial: 150_000 } });

    // Five per cent is the contract of this customer: 100,000 off 2,000,000 is theirs by right.
    db.prepare("UPDATE parties SET contract_discount_bps = 500 WHERE id = 'pty_mine'").run();
    expect(sale(seller, 1_000_000, { invoiceDiscountRial: 100_000 }).priceChange).toBeUndefined();
    expect(statusOf(() => sale(seller, 1_000_000, { invoiceDiscountRial: 100_001 }))).toBe(409);
  });

  it('is held against the price the list has for this customer, not the price on the card', () => {
    db.prepare("UPDATE products SET wholesale_price_rial = 800000 WHERE id = 'prd_x'").run();
    // An ordinary customer has no right to the wholesale price.
    expect(statusOf(() => sale(seller, 800_000))).toBe(409);
    db.prepare("UPDATE parties SET pricing_tier = 'wholesale' WHERE id = 'pty_mine'").run();
    expect(sale(seller, 800_000).priceChange).toBeUndefined();
    expect(refusal(() => sale(seller, 750_000)).details).toMatchObject({
      priceChange: { lines: [{ listUnitPriceRial: 800_000, unitPriceRial: 750_000 }] },
    });
  });

  it('cannot say for itself what the list price was', () => {
    const inv = sale(seller, 900_000, {
      priceChangeReason: 'خرید عمده',
      priceChange: { lines: [], extraDiscountRial: 0 },
      lines: [{ productId: 'prd_x', description: 'کالا', qty: 2, unit: 'عدد', unitPriceRial: 900_000, listUnitPriceRial: 900_000 }],
    });
    expect(inv.priceChange?.lines).toEqual([{ description: 'کالا', listUnitPriceRial: 1_000_000, unitPriceRial: 900_000 }]);
  });
});

describe('the owner', () => {
  it('sells at any price without being asked, and the document still shows that the price is not the list price', () => {
    const inv = sale(owner, 900_000, { confirmNow: true });
    expect(inv.status).toBe('confirmed');
    expect(inv.priceChange).toEqual({ lines: [{ description: 'کالا', listUnitPriceRial: 1_000_000, unitPriceRial: 900_000 }], extraDiscountRial: 0 });
  });
});

describe('what the rule leaves alone', () => {
  it('a purchase is not a sale: its price is what the supplier asked', () => {
    const supplier = (db.prepare("SELECT id FROM parties WHERE business_id = ? AND type = 'supplier' LIMIT 1").get(BIZ) as { id: string }).id;
    const inv = createInvoiceTx(db, {
      actor: buyer, type: 'purchase', partyId: supplier, issueDateIso: DAY, confirmNow: false,
      lines: [{ productId: 'prd_x', description: 'کالا', qty: 2, unit: 'عدد', unitPriceRial: 500_000 }],
    }).invoice;
    expect(inv.priceChange).toBeUndefined();
  });

  it('goods with no price in the list are sold at the price typed', () => {
    db.prepare("UPDATE products SET unit_price_rial = 0 WHERE id = 'prd_x'").run();
    expect(sale(seller, 10).priceChange).toBeUndefined();
  });

  it('a quotation turned into an invoice keeps the mark it was written with', () => {
    const quote = sale(seller, 900_000, { docKind: 'proforma', priceChangeReason: 'قیمت توافقی نمایشگاه' });
    const made = convertDocumentToInvoiceTx(db, { actor: owner, sourceInvoiceId: quote.id });
    expect(made.invoice.priceChange).toMatchObject({ reason: 'قیمت توافقی نمایشگاه', byName: seller.name });
  });
});
