import { describe, expect, it } from 'vitest';
import type { InvoiceRecord, Party, PartyBalanceSummary } from '../../engine/types.ts';
import { docLine, moneyLines, partyKind, partyMay, settleWord, tradeFacts } from '../partyCard.ts';
import type { OwedAge } from '../partyOwed.ts';

const TODAY = '2026-06-10';

const party = (over: Partial<Party> = {}): Party =>
  ({ id: 'p', businessId: 'b', name: 'خواربار نگار', type: 'customer', phone: '', creditLimitRial: 0, createdAt: '2026-01-01', ...over }) as Party;

const balance = (netReceivableRial: number, over: Partial<PartyBalanceSummary> = {}, overdue = 0): PartyBalanceSummary =>
  ({
    partyId: 'p', partyName: '', partyType: 'customer', netReceivableRial, openChecksCount: 0, bouncedChecksCount: 0, maxOverdueDays: 0,
    aging: { currentRial: Math.max(0, netReceivableRial) - overdue, days1To30Rial: overdue, days31To60Rial: 0, days61To90Rial: 0, over90DaysRial: 0 },
    riskScore: 0, riskLevel: 'کم', trace: {}, ...over,
  }) as unknown as PartyBalanceSummary;

const who = (over: Record<string, unknown> = {}) =>
  ({ userId: 'u_me', active: true, isOwnerOrAdmin: false, effectiveRoleId: 'sales', activeRoles: ['sales'], permissions: [], ...over }) as never;

const invoice = (id: string, over: Partial<InvoiceRecord> = {}): InvoiceRecord =>
  ({
    id, businessId: 'b', number: id, type: 'sale', status: 'confirmed', partyId: 'p', partyName: '', issueDateIso: '2026-06-01', dueDateIso: '2026-07-01',
    grandTotalRial: 10_000_000, remainingCreditRial: 0, lines: [], createdBy: 'u', createdAt: `${over.issueDateIso ?? '2026-06-01'}T08:00:00.000Z`, ...over,
  }) as unknown as InvoiceRecord;

describe('what a party is called', () => {
  it('says which of the two it is, and the group only when somebody gave one', () => {
    expect(partyKind(party())).toBe('مشتری');
    expect(partyKind(party({ type: 'supplier' }))).toBe('تأمین‌کننده');
    expect(partyKind(party({ type: 'both' }))).toBe('مشتری و تأمین‌کننده');
    expect(partyKind(party({ customerGroup: 'wholesale' as never }))).toBe('مشتری، عمده‌فروش');
    // What the server starts every party with is not a group that somebody chose.
    expect(partyKind(party({ organizationType: 'retail' as never }))).toBe('مشتری');
  });
});

describe('what each person may do with a party', () => {
  const NOTHING = { edit: false, settle: false, promise: false, remind: false, log: false };

  it('gives the owner and the accountant everything', () => {
    const all = { edit: true, settle: true, promise: true, remind: true, log: true };
    expect(partyMay(who({ isOwnerOrAdmin: true, effectiveRoleId: 'admin', activeRoles: ['admin'] }), party())).toEqual(all);
    expect(partyMay(who({ effectiveRoleId: 'accountant', activeRoles: ['accountant'], permissions: ['finance.settlement.create'] }), party({ type: 'supplier' }))).toEqual(all);
  });

  it('lets a seller follow up and remind, edit a customer that is theirs, and take no money', () => {
    const seller = who({ permissions: ['sales.customer.manage'] });
    expect(partyMay(seller, party({ assignedSalespersonId: 'u_me' }))).toEqual({ edit: true, settle: false, promise: true, remind: true, log: true });
    expect(partyMay(seller, party({ assignedSalespersonId: 'u_other' })).edit).toBe(false);
    expect(partyMay(seller, party({ type: 'supplier', assignedSalespersonId: 'u_me' })).edit).toBe(false);
  });

  it('lets a buyer edit and note a supplier, and neither promise nor remind', () => {
    const buyer = who({ effectiveRoleId: 'buyer', activeRoles: ['buyer'] });
    expect(partyMay(buyer, party({ type: 'supplier' }))).toEqual({ edit: true, settle: false, promise: false, remind: false, log: true });
    expect(partyMay(buyer, party({ type: 'both' })).edit).toBe(true);
    expect(partyMay(buyer, party()).edit).toBe(false);
  });

  it('gives a keeper, somebody switched off and somebody unknown nothing', () => {
    expect(partyMay(who({ effectiveRoleId: 'warehouse', activeRoles: ['warehouse'] }), party({ type: 'supplier' }))).toEqual(NOTHING);
    expect(partyMay(who({ active: false, isOwnerOrAdmin: true }), party())).toEqual(NOTHING);
    expect(partyMay(undefined, party())).toEqual(NOTHING);
    expect(partyMay(null, party())).toEqual(NOTHING);
  });

  it('lets anybody the server gave it take or give money', () => {
    expect(partyMay(who({ permissions: ['finance.settlement.create'] }), party()).settle).toBe(true);
  });
});

describe('what is said under the balance', () => {
  const texts = (lines: ReturnType<typeof moneyLines>) => lines.map((line) => `${line.tone}: ${line.text}`);

  it('says nothing for a settled party with no limit and no cheque', () => {
    expect(moneyLines(party(), balance(0))).toEqual([]);
    expect(moneyLines(party(), undefined)).toEqual([]);
  });

  it('says how much is past the due day and since when', () => {
    expect(texts(moneyLines(party(), balance(80_000_000, { maxOverdueDays: 43 }, 30_000_000)))).toEqual([
      'danger: ۳٬۰۰۰٬۰۰۰ تومان از سررسید گذشته، قدیمی‌ترین ۴۳ روز',
    ]);
    // When all of it is late the amount, which stands right above, is not said a second time.
    expect(texts(moneyLines(party(), balance(30_000_000, { maxOverdueDays: 43 }, 30_000_000)))).toEqual(['danger: همهٔ آن از سررسید گذشته، قدیمی‌ترین ۴۳ روز']);
    expect(texts(moneyLines(party(), balance(30_000_000, {}, 30_000_000)))).toEqual(['danger: همهٔ آن از سررسید گذشته']);
    // One who owes nothing is not late, whatever an old invoice says.
    expect(moneyLines(party(), balance(0, { maxOverdueDays: 43 }, 0))).toEqual([]);
    expect(moneyLines(party(), balance(-10_000_000, { maxOverdueDays: 43 }, 30_000_000))).toEqual([]);
  });

  it('says the cheques that came back before the ones on their way', () => {
    expect(texts(moneyLines(party(), balance(5_000_000, { bouncedChecksCount: 2, openChecksCount: 3 })))).toEqual([
      'danger: ۲ چک برگشتی',
      'plain: ۳ چک در جریان',
    ]);
  });

  it('says how much of the limit is left, or by how much it is passed, only when there is a limit', () => {
    const limited = party({ creditLimitRial: 500_000_000 });
    expect(texts(moneyLines(limited, balance(120_000_000)))).toEqual(['plain: سقف نسیه ۵۰٬۰۰۰٬۰۰۰ تومان، ۳۸٬۰۰۰٬۰۰۰ تومان آن مانده']);
    expect(texts(moneyLines(limited, balance(580_000_000)))).toEqual(['danger: ۸٬۰۰۰٬۰۰۰ تومان بالاتر از سقف نسیه (۵۰٬۰۰۰٬۰۰۰ تومان)']);
    expect(texts(moneyLines(limited, balance(-10_000_000)))).toEqual(['plain: سقف نسیه ۵۰٬۰۰۰٬۰۰۰ تومان، ۵۰٬۰۰۰٬۰۰۰ تومان آن مانده']);
    // A supplier sells to the business; its limit, if somebody typed one, says nothing about what the business owes it.
    expect(moneyLines(party({ type: 'supplier', creditLimitRial: 500_000_000 }), balance(-10_000_000))).toEqual([]);
  });

  describe('for somebody the business owes', () => {
    const supplier = party({ type: 'supplier' });
    const owed = (owedRial: number, over: Partial<OwedAge> = {}): OwedAge => ({
      owedRial, lateRial: 0, lateDays: 0, nextDueRial: 0, soonRial: 0, undatedRial: 0,
      aging: { currentRial: owedRial, days1To30Rial: 0, days31To60Rial: 0, days61To90Rial: 0, over90DaysRial: 0 },
      ...over,
    });
    const said = (rial: number, over: Partial<OwedAge> = {}) => texts(moneyLines(supplier, balance(-rial), owed(rial, over), TODAY));

    it('says how much of it the business is late with, and the day the rest falls due', () => {
      expect(said(90_000_000, { lateRial: 40_000_000, lateDays: 12, nextDueIso: '2026-06-15', nextDueRial: 30_000_000 })).toEqual([
        'danger: ۴٬۰۰۰٬۰۰۰ تومان از سررسید گذشته، قدیمی‌ترین ۱۲ روز',
        'plain: سررسید بعدی ۲۵ خرداد (۵ روز دیگر)، ۳٬۰۰۰٬۰۰۰ تومان',
      ]);
      expect(said(40_000_000, { lateRial: 40_000_000, lateDays: 46 })).toEqual(['danger: همهٔ آن از سررسید گذشته، قدیمی‌ترین ۴۶ روز']);
    });

    it('says the day alone when all of it falls due on one day', () => {
      expect(said(30_000_000, { nextDueIso: '2026-06-15', nextDueRial: 30_000_000 })).toEqual(['plain: سررسید ۲۵ خرداد (۵ روز دیگر)']);
      expect(said(30_000_000, { nextDueIso: '2026-06-10', nextDueRial: 30_000_000 })).toEqual(['plain: سررسید امروز']);
      expect(said(30_000_000, { nextDueIso: '2026-06-11', nextDueRial: 10_000_000 })).toEqual(['plain: سررسید بعدی فردا، ۱٬۰۰۰٬۰۰۰ تومان']);
    });

    it('says nothing of a day when nothing waits for one, or when nobody worked it out', () => {
      expect(said(30_000_000)).toEqual([]);
      expect(moneyLines(supplier, balance(-30_000_000))).toEqual([]);
    });

    it('does not call all of it late, or all of it due on a day, when a part of it has no day, and says how much that is', () => {
      // 40 is late and 60 is in no invoice this person is shown: «all of it» would be a guess, and so would silence
      // about the rest, which reads as «not yet due».
      expect(said(100_000_000, { lateRial: 40_000_000, lateDays: 46, undatedRial: 60_000_000 })).toEqual([
        'danger: ۴٬۰۰۰٬۰۰۰ تومان از سررسید گذشته، قدیمی‌ترین ۴۶ روز',
        'plain: سررسید ۶٬۰۰۰٬۰۰۰ تومان آن معلوم نیست',
      ]);
      expect(said(100_000_000, { nextDueIso: '2026-06-15', nextDueRial: 40_000_000, undatedRial: 60_000_000 })).toEqual([
        'plain: سررسید بعدی ۲۵ خرداد (۵ روز دیگر)، ۴٬۰۰۰٬۰۰۰ تومان',
        'plain: سررسید ۶٬۰۰۰٬۰۰۰ تومان آن معلوم نیست',
      ]);
      // With no day known for any of it there is nothing to set it against.
      expect(said(100_000_000, { undatedRial: 100_000_000 })).toEqual([]);
      // The page draws the same as a part of its bar, and asks for the line to be left out there.
      const lines = moneyLines(supplier, balance(-100_000_000), owed(100_000_000, { lateRial: 40_000_000, lateDays: 46, undatedRial: 60_000_000 }), TODAY);
      expect(lines.map((line) => line.kind)).toEqual([undefined, 'undated']);
    });

    it('says it for one who is both, and never for one who owes the business', () => {
      const late = owed(40_000_000, { lateRial: 40_000_000, lateDays: 46 });
      expect(texts(moneyLines(party({ type: 'both' }), balance(-40_000_000), late, TODAY))).toEqual(['danger: همهٔ آن از سررسید گذشته، قدیمی‌ترین ۴۶ روز']);
      expect(moneyLines(party(), balance(40_000_000), late, TODAY)).toEqual([]);
    });

    it('puts no dot beside a digit', () => {
      for (const line of moneyLines(supplier, balance(-90_000_000), owed(90_000_000, { lateRial: 40_000_000, lateDays: 12, nextDueIso: '2026-06-15', nextDueRial: 30_000_000 }), TODAY)) {
        expect(line.text).not.toMatch(/[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/);
      }
    });
  });

  it('puts no dot beside a digit', () => {
    const all = moneyLines(party({ creditLimitRial: 500_000_000 }), balance(580_000_000, { maxOverdueDays: 9, bouncedChecksCount: 1, openChecksCount: 1 }, 10_000_000));
    expect(all).toHaveLength(4);
    for (const line of all) expect(line.text).not.toMatch(/[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/);
  });
});

describe('the word on the button that takes or gives money', () => {
  it('follows who owes whom', () => {
    expect(settleWord(balance(5))).toBe('دریافت وجه');
    expect(settleWord(balance(-5))).toBe('پرداخت وجه');
    expect(settleWord(balance(0))).toBe('دریافت یا پرداخت');
    expect(settleWord(undefined)).toBe('دریافت یا پرداخت');
  });
});

describe('the trade with a party', () => {
  const list = [
    invoice('s1', { issueDateIso: '2026-05-20', remainingCreditRial: 4_000_000 }),
    invoice('s2', { issueDateIso: '2026-06-09' }),
    invoice('s3', { issueDateIso: '2026-06-10', status: 'draft' }),
    invoice('r1', { type: 'sale_return', issueDateIso: '2026-06-08', remainingCreditRial: 1_000_000 }),
    invoice('q1', { docKind: 'quote', issueDateIso: '2026-06-10', status: 'draft' }),
    invoice('b1', { type: 'purchase', issueDateIso: '2026-04-01', remainingCreditRial: 7_000_000 }),
    invoice('x1', { partyId: 'other', issueDateIso: '2026-06-10', remainingCreditRial: 9_000_000 }),
  ];

  it('says when the last sale to a customer was, and how many invoices are unpaid', () => {
    const facts = tradeFacts(party(), list, TODAY);
    expect(facts.lines).toEqual(['آخرین فروش به او: دیروز', '۱ فاکتور تسویه‌نشده']);
    // The newest first; a return and what is not yet an invoice are shown, somebody else's is not.
    expect(facts.recent.map((inv) => inv.id)).toEqual(['s3', 'q1', 's2']);
    expect(facts.count).toBe(6);
  });

  it('says the last purchase from a supplier, and both for one who is both', () => {
    expect(tradeFacts(party({ type: 'supplier' }), list, TODAY).lines).toEqual(['آخرین خرید از او: ۱۲ فروردین، ۷۰ روز پیش', '۱ فاکتور تسویه‌نشده']);
    expect(tradeFacts(party({ type: 'both' }), list, TODAY).lines).toEqual([
      'آخرین فروش به او: دیروز',
      'آخرین خرید از او: ۱۲ فروردین، ۷۰ روز پیش',
      '۲ فاکتور تسویه‌نشده',
    ]);
  });

  it('says nothing of what is unpaid to somebody the balance is not shown to', () => {
    const facts = tradeFacts(party({ type: 'supplier' }), list, TODAY, false);
    expect(facts.lines).toEqual(['آخرین خرید از او: ۱۲ فروردین، ۷۰ روز پیش']);
    expect(docLine(invoice('a', { issueDateIso: '2026-06-03', remainingCreditRial: 4_000_000, dueDateIso: '2026-06-05' }), TODAY, false)).toEqual({
      title: 'فروش، ۱۳ خرداد', words: '', late: false,
    });
    // That a document does not count yet is not about money.
    expect(docLine(invoice('e', { status: 'draft', issueDateIso: '2026-06-03' }), TODAY, false).words).toBe('هنوز ثبت نشده');
  });

  it('says nothing about a party nobody has traded with', () => {
    const none = tradeFacts(party({ id: 'new' }), list, TODAY);
    expect(none.lines).toEqual([]);
    expect(none.recent).toEqual([]);
    expect(none.count).toBe(0);
  });

  it('says today and the days since, in words', () => {
    expect(tradeFacts(party(), [invoice('t', { issueDateIso: TODAY })], TODAY).lines[0]).toBe('آخرین فروش به او: امروز');
    expect(tradeFacts(party(), [invoice('t', { issueDateIso: '2026-06-03' })], TODAY).lines[0]).toBe('آخرین فروش به او: ۱۳ خرداد، ۷ روز پیش');
  });
});

describe('one document of a party, in a line', () => {
  it('says what it is and when, and what is left of it', () => {
    expect(docLine(invoice('a', { issueDateIso: '2026-06-03', remainingCreditRial: 4_000_000, dueDateIso: '2026-06-05' }), TODAY)).toEqual({
      title: 'فروش، ۱۳ خرداد', words: 'مانده ۴۰۰٬۰۰۰، ۵ روز از سررسید گذشته', late: true,
    });
    expect(docLine(invoice('b', { type: 'purchase', issueDateIso: '2026-06-03' }), TODAY)).toEqual({ title: 'خرید، ۱۳ خرداد', words: 'تسویه شد', late: false });
    expect(docLine(invoice('c', { type: 'sale_return', issueDateIso: '2026-06-03' }), TODAY).title).toBe('برگشت از فروش، ۱۳ خرداد');
  });

  it('calls what is not yet an invoice by its own name, and says of a half-done one that it is not posted', () => {
    expect(docLine(invoice('d', { status: 'draft', docKind: 'proforma', issueDateIso: '2026-06-03' }), TODAY)).toEqual({ title: 'پیش‌فاکتور، ۱۳ خرداد', words: '', late: false });
    expect(docLine(invoice('e', { status: 'draft', issueDateIso: '2026-06-03' }), TODAY)).toEqual({ title: 'فروش، ۱۳ خرداد', words: 'هنوز ثبت نشده', late: false });
    expect(docLine(invoice('f', { status: 'reversed', issueDateIso: '2026-06-03' }), TODAY).words).toBe('برگردان‌شده');
  });
});
