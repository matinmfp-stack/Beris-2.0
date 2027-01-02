import { describe, expect, it } from 'vitest';
import type { CheckRecord, InteractionMessage, InvoiceRecord, Party, PartyActivity, PartyBalanceSummary, PaymentPromise } from '../../engine/types.ts';
import { agingParts, buyingLines, chequeLine, contactLog, partyDocs, priceChangeWords, suppliedGoodWords, suppliedGoods, supplyLines, termLines } from '../partyPage.ts';

const TODAY = '2026-06-10';
const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;

const party = (over: Partial<Party> = {}): Party =>
  ({ id: 'p', businessId: 'b', name: 'خواربار نگار', type: 'customer', phone: '', creditLimitRial: 0, createdAt: '2026-01-01', ...over }) as Party;

const balance = (netReceivableRial: number, aging: Partial<PartyBalanceSummary['aging']> = {}): PartyBalanceSummary =>
  ({
    partyId: 'p', partyName: '', partyType: 'customer', netReceivableRial, openChecksCount: 0, bouncedChecksCount: 0, maxOverdueDays: 0,
    aging: { currentRial: 0, days1To30Rial: 0, days31To60Rial: 0, days61To90Rial: 0, over90DaysRial: 0, ...aging },
    riskScore: 0, riskLevel: 'کم', trace: {},
  }) as unknown as PartyBalanceSummary;

const invoice = (id: string, over: Partial<InvoiceRecord> = {}): InvoiceRecord =>
  ({
    id, businessId: 'b', number: id, type: 'sale', status: 'confirmed', partyId: 'p', partyName: '', issueDateIso: '2026-06-01', dueDateIso: '2026-07-01',
    grandTotalRial: 10_000_000, remainingCreditRial: 0, lines: [], createdBy: 'u', createdAt: `${over.issueDateIso ?? '2026-06-01'}T08:00:00.000Z`, ...over,
  }) as unknown as InvoiceRecord;

describe('how old a debt is', () => {
  const parts = (b: PartyBalanceSummary | undefined) => agingParts(b).map((part) => `${part.tone}: ${part.label} ${part.rial}`);

  it('splits what is owed by how long past its day, leaving out what is nothing', () => {
    expect(parts(balance(90, { currentRial: 40, days1To30Rial: 30, days61To90Rial: 15, over90DaysRial: 5 }))).toEqual([
      'plain: هنوز سررسید نشده 40',
      'late: تا ۳۰ روز گذشته 30',
      'danger: بیش از ۶۰ روز گذشته 20',
    ]);
    expect(parts(balance(50, { days31To60Rial: 50 }))).toEqual(['danger: ۳۱ تا ۶۰ روز گذشته 50']);
  });

  it('says nothing when nothing is late, when nothing is owed, and when the balance is not shown', () => {
    expect(parts(balance(40, { currentRial: 40 }))).toEqual([]);
    expect(parts(balance(0, { days1To30Rial: 30 }))).toEqual([]);
    expect(parts(balance(-10, { days1To30Rial: 30 }))).toEqual([]);
    expect(parts(undefined)).toEqual([]);
  });

  it('splits what the business owes the same way, from what was worked out for it', () => {
    const owed = (aging: Partial<PartyBalanceSummary['aging']>) =>
      ({ owedRial: 90, lateRial: 0, lateDays: 0, nextDueRial: 0, soonRial: 0, undatedRial: 0, aging: { currentRial: 0, days1To30Rial: 0, days31To60Rial: 0, days61To90Rial: 0, over90DaysRial: 0, ...aging } });
    const said = (aging: Partial<PartyBalanceSummary['aging']>, undatedRial = 0) =>
      agingParts(balance(-90), { ...owed(aging), undatedRial }).map((part) => `${part.tone}: ${part.label} ${part.rial}`);
    expect(said({ currentRial: 40, days1To30Rial: 30, over90DaysRial: 20 })).toEqual(['plain: هنوز سررسید نشده 40', 'late: تا ۳۰ روز گذشته 30', 'danger: بیش از ۶۰ روز گذشته 20']);
    expect(said({ currentRial: 90 })).toEqual([]);
    // What is in no invoice this person is shown is not called «not yet due»: nobody here knows its day.
    expect(said({ currentRial: 60, days31To60Rial: 30 }, 45)).toEqual(['plain: هنوز سررسید نشده 15', 'unknown: سررسید نامعلوم 45', 'danger: ۳۱ تا ۶۰ روز گذشته 30']);
    expect(said({ currentRial: 45, days31To60Rial: 45 }, 45)).toEqual(['unknown: سررسید نامعلوم 45', 'danger: ۳۱ تا ۶۰ روز گذشته 45']);
    // A part with no day is no delay: with nothing late there is nothing to split.
    expect(said({ currentRial: 90 }, 45)).toEqual([]);
    // What a customer owes is never read from it.
    expect(agingParts(balance(90, { currentRial: 90 }), owed({ days1To30Rial: 90 }))).toEqual([]);
  });
});

describe('what was agreed with a party', () => {
  const lines = (p: Party) => termLines(p).map((line) => `${line.label}: ${line.value}`);

  // The words are those of the sheet where they are set, so that a person finds them there.
  it('says only what somebody set', () => {
    expect(lines(party())).toEqual([]);
    expect(
      lines(party({ paymentTermsDays: 45, pricingTier: 'wholesale' as never, contractDiscountBps: 250, assignedSalespersonName: 'رضا کریمی', nationalOrEconomicId: '10101234567' }))
    ).toEqual(['مهلت تسویه: ۴۵ روز', 'قیمتی که برایش می‌آید: قیمت عمده / همکار', 'تخفیف قراردادی: ۲٫۵٪', 'فروشنده: رضا کریمی', 'کد ملی یا شناسهٔ اقتصادی: ۱۰۱۰۱۲۳۴۵۶۷']);
    // The usual price is no agreement, and cash on the day is said as it is.
    expect(lines(party({ paymentTermsDays: 0, pricingTier: 'standard' as never }))).toEqual(['مهلت تسویه: نقد']);
  });

  it('keeps what is about selling off a supplier', () => {
    expect(lines(party({ type: 'supplier', paymentTermsDays: 30, pricingTier: 'vip' as never, contractDiscountBps: 500, assignedSalespersonName: 'رضا' }))).toEqual(['مهلت تسویه: ۳۰ روز']);
  });

  it('puts no dot beside a digit', () => {
    for (const line of termLines(party({ paymentTermsDays: 45, contractDiscountBps: 250 }))) expect(`${line.label}: ${line.value}`).not.toMatch(DOT_BESIDE_DIGIT);
  });
});

describe('the buying of a customer, in sentences', () => {
  const metrics = { partyId: 'p', orderCount: 12, totalNetSalesRial: 480_000_000, averageOrderValueRial: 40_000_000, averageIntervalDays: 9, lastPurchaseDateIso: '2026-06-01', openOrdersCount: 0, returnsCount: 2, topProducts: [] };

  it('says how much, how often and how many came back', () => {
    expect(buyingLines(metrics as never)).toEqual([
      'تا امروز ۴۸٬۰۰۰٬۰۰۰ تومان خرید کرده، در ۱۲ فاکتور',
      'هر فاکتور به‌طور میانگین حدود ۴٬۰۰۰٬۰۰۰ تومان',
      'تقریباً هر ۹ روز یک بار خرید می‌کند',
      '۲ بار کالا برگردانده',
    ]);
  });

  it('rounds the average to a thousand toman, since nobody reads it to the last toman', () => {
    expect(buyingLines({ ...metrics, averageOrderValueRial: 237_573_330 } as never)[1]).toBe('هر فاکتور به‌طور میانگین حدود ۲۳٬۷۵۷٬۰۰۰ تومان');
    // A small average is left as it is.
    expect(buyingLines({ ...metrics, averageOrderValueRial: 8_750 } as never)[1]).toBe('هر فاکتور به‌طور میانگین حدود ۸۷۵ تومان');
  });

  it('makes no average out of one invoice, and says nothing of one who has bought nothing', () => {
    expect(buyingLines({ ...metrics, orderCount: 1, totalNetSalesRial: 40_000_000, averageIntervalDays: null, returnsCount: 0 } as never)).toEqual(['تا امروز ۴٬۰۰۰٬۰۰۰ تومان خرید کرده، در ۱ فاکتور']);
    expect(buyingLines({ ...metrics, orderCount: 0, totalNetSalesRial: 0, averageIntervalDays: null, returnsCount: 0 } as never)).toEqual([]);
    expect(buyingLines(null)).toEqual([]);
  });
});

describe('the buying from a supplier, in sentences', () => {
  it('says how much and how many went back, and gives no score', () => {
    const metrics = { partyId: 'p', purchaseCount: 7, totalNetPurchasesRial: 910_000_000, returnsCount: 1, lastPurchaseDateIso: '2026-06-01', linkedProductsCount: 3, averageLeadTimeDays: 4, fulfillmentScorePct: 88, recentPurchasedItems: [] };
    expect(supplyLines(metrics as never)).toEqual(['تا امروز ۹۱٬۰۰۰٬۰۰۰ تومان از او خرید شده، در ۷ فاکتور', '۱ بار کالا به او برگردانده شده']);
    expect(supplyLines({ ...metrics, purchaseCount: 0, totalNetPurchasesRial: 0, returnsCount: 0 } as never)).toEqual([]);
    expect(supplyLines(null)).toEqual([]);
  });
});

describe('the documents of a party', () => {
  const list = [
    invoice('s1', { issueDateIso: '2026-05-20', remainingCreditRial: 4_000_000 }),
    invoice('s2', { issueDateIso: '2026-06-09' }),
    invoice('s3', { issueDateIso: '2026-06-10', status: 'draft', remainingCreditRial: 9_000_000 }),
    invoice('r1', { type: 'sale_return', issueDateIso: '2026-06-08' }),
    invoice('x1', { partyId: 'other', issueDateIso: '2026-06-10', remainingCreditRial: 9_000_000 }),
  ];

  it('are theirs only, the newest first, and the unpaid can be asked for alone', () => {
    const docs = partyDocs('p', list);
    expect(docs.all.map((inv) => inv.id)).toEqual(['s3', 's2', 'r1', 's1']);
    // A half-done invoice owes nothing yet.
    expect(docs.unpaid.map((inv) => inv.id)).toEqual(['s1']);
    expect(partyDocs('nobody', list)).toEqual({ all: [], unpaid: [] });
  });
});

describe('what was said with a party and what is next', () => {
  const activity = (id: string, over: Partial<PartyActivity> = {}): PartyActivity =>
    ({ id, businessId: 'b', partyId: 'p', activityType: 'call', title: 'گفت هفتهٔ بعد می‌دهد', dateIso: '2026-06-05', createdBy: 'رضا کریمی', createdAt: '2026-06-05T09:00:00.000Z', ...over }) as PartyActivity;
  const promise = (id: string, over: Partial<PaymentPromise> = {}): PaymentPromise =>
    ({ id, businessId: 'b', partyId: 'p', partyName: '', promisedDateIso: '2026-06-20', amountRial: 50_000_000, status: 'open', createdAt: '2026-06-07T09:00:00.000Z', ...over }) as PaymentPromise;
  const message = (id: string, over: Partial<InteractionMessage> = {}): InteractionMessage =>
    ({ id, businessId: 'b', partyId: 'p', channel: 'sms', tone: 'رسمی', body: 'یادآوری مانده حساب', createdAt: '2026-06-06T09:00:00.000Z', ...over }) as InteractionMessage;

  it('is one list of calls, promises and reminders, the newest first', () => {
    const log = contactLog('p', { activities: [activity('a1'), activity('a2', { partyId: 'other' })], promises: [promise('pr1')], messages: [message('m1')] }, TODAY);
    expect(log.map((entry) => `${entry.kind} ${entry.dayIso}`)).toEqual(['promise 2026-06-07', 'message 2026-06-06', 'activity 2026-06-05']);
  });

  it('says a call in plain words, with who noted it and the day to call again', () => {
    const [entry] = contactLog('p', { activities: [activity('a1', { notes: 'با حسابدارشان هماهنگ شود', nextFollowUpIso: '2026-06-12' })], promises: [], messages: [] }, TODAY);
    expect(entry).toMatchObject({ title: 'تماس تلفنی: گفت هفتهٔ بعد می‌دهد', detail: 'با حسابدارشان هماهنگ شود', by: 'رضا کریمی', tone: 'plain' });
    expect(entry.next).toBe('پیگیری بعدی: ۲۲ خرداد');
    const kinds = (['visit', 'complaint', 'return_note', 'buyer_note', 'follow_up'] as const).map(
      (activityType) => contactLog('p', { activities: [activity('a', { activityType, title: 'x' })], promises: [], messages: [] }, TODAY)[0].title
    );
    expect(kinds).toEqual(['دیدار حضوری: x', 'شکایت: x', 'برگشت کالا: x', 'یادداشت خرید: x', 'پیگیری: x']);
  });

  it('says of a promise how much and by when, and where it stands', () => {
    const said = (over: Partial<PaymentPromise>) => {
      const [entry] = contactLog('p', { activities: [], promises: [promise('pr', over)], messages: [] }, TODAY);
      return `${entry.title} | ${entry.state} | ${entry.tone} | ${entry.openPromiseId ?? '-'}${entry.closedPromiseId ? ` | closed ${entry.closedPromiseId}` : ''}`;
    };
    expect(said({})).toBe('قول پرداخت ۵٬۰۰۰٬۰۰۰ تومان تا ۳۰ خرداد | منتظر | waiting | pr');
    expect(said({ promisedDateIso: TODAY })).toBe('قول پرداخت ۵٬۰۰۰٬۰۰۰ تومان تا امروز | منتظر | waiting | pr');
    // Still open after its day: it is for the person to say whether it was kept.
    expect(said({ promisedDateIso: '2026-06-08' })).toBe('قول پرداخت ۵٬۰۰۰٬۰۰۰ تومان تا ۱۸ خرداد | ۲ روز از روزش گذشته | danger | pr');
    expect(said({ status: 'kept' })).toBe('قول پرداخت ۵٬۰۰۰٬۰۰۰ تومان تا ۳۰ خرداد | پرداخت شد | good | - | closed pr');
    expect(said({ status: 'broken' })).toBe('قول پرداخت ۵٬۰۰۰٬۰۰۰ تومان تا ۳۰ خرداد | پرداخت نشد | danger | - | closed pr');
  });

  it('keeps the text of a reminder, and says how it was to be sent', () => {
    const [entry] = contactLog('p', { activities: [], promises: [], messages: [message('m', { channel: 'bale', tone: 'قاطع' })] }, TODAY);
    expect(entry).toMatchObject({ title: 'متن یادآوری بدهی، برای بله', detail: 'یادآوری مانده حساب', tone: 'plain' });
  });

  it('puts no dot beside a digit', () => {
    const log = contactLog('p', { activities: [activity('a1', { nextFollowUpIso: '2026-06-12' })], promises: [promise('p1'), promise('p2', { promisedDateIso: '2026-06-01' })], messages: [message('m1')] }, TODAY);
    for (const entry of log) expect([entry.title, entry.detail, entry.state, entry.next].join(' ')).not.toMatch(DOT_BESIDE_DIGIT);
  });
});

describe('one cheque of a party, in a line', () => {
  const cheque = (over: Partial<CheckRecord> = {}): CheckRecord =>
    ({ id: 'c', businessId: 'b', direction: 'receivable', partyId: 'p', partyName: '', sayadId: '1', serialNumber: '445566', bankName: 'ملت', amountRial: 70_000_000, issueDateIso: '2026-05-01', dueDateIso: '2026-06-20', status: 'in_flow', ...over }) as CheckRecord;

  it('says whose it is, the bank, the day and where it stands', () => {
    expect(chequeLine(cheque(), TODAY)).toEqual({ title: 'چک دریافتی، بانک ملت', words: 'سررسید ۳۰ خرداد، در جریان', tone: 'plain' });
    expect(chequeLine(cheque({ direction: 'payable', status: 'cleared' }), TODAY)).toEqual({ title: 'چک پرداختی، بانک ملت', words: 'سررسید ۳۰ خرداد، وصول شده', tone: 'plain' });
    expect(chequeLine(cheque({ status: 'bounced' }), TODAY)).toEqual({ title: 'چک دریافتی، بانک ملت', words: 'سررسید ۳۰ خرداد، برگشتی', tone: 'danger' });
    // One still on its way after its day is said so.
    expect(chequeLine(cheque({ dueDateIso: '2026-06-01' }), TODAY).words).toBe('سررسید ۱۱ خرداد، ۹ روز از سررسید گذشته');
    expect(chequeLine(cheque({ dueDateIso: '2026-06-01' }), TODAY).tone).toBe('danger');
    // One that was paid is not late, however long ago its day was.
    expect(chequeLine(cheque({ dueDateIso: '2026-06-01', status: 'cleared' }), TODAY)).toMatchObject({ words: 'سررسید ۱۱ خرداد، وصول شده', tone: 'plain' });
  });
});

describe('the goods a supplier brings', () => {
  const line = (productId: string | undefined, description: string, qty: number, unit: string, unitPriceRial: number) =>
    ({ productId, description, qty, unit, unitPriceRial, lineTotalRial: qty * unitPriceRial });
  const bought = (id: string, issueDateIso: string, lines: unknown[], over: Partial<InvoiceRecord> = {}) =>
    invoice(id, { type: 'purchase', partyId: 's', issueDateIso, lines: lines as never, ...over });
  const link = (productId: string, over: Record<string, unknown> = {}) =>
    ({ id: `l_${productId}`, businessId: 'b', productId, supplierId: 's', supplierName: '', lastQuotedPriceRial: 0, minOrderQty: 1, leadTimeDays: 0, paymentTermsDays: 0, isPrimary: false, lastQuotedDateIso: '', updatedAt: '', ...over }) as never;
  const products = [{ id: 'rice', name: 'برنج طارم' }, { id: 'oil', name: 'روغن مایع' }, { id: 'tea', name: 'چای' }, { id: 'salt', name: 'نمک' }];
  const invoices = [
    bought('B-1', '2026-05-01', [line('rice', 'برنج', 5, 'کیسه', 1_000_000), line('oil', 'روغن', 10, 'عدد', 500_000)]),
    bought('B-2', '2026-06-05', [line('rice', 'برنج', 8, 'کیسه', 1_200_000), line(undefined, 'کارتن خالی', 20, 'عدد', 10_000)]),
    bought('X-1', '2026-06-08', [line('salt', 'نمک', 3, 'بسته', 70_000)], { partyId: 'somebody-else' }),
    bought('D-1', '2026-06-09', [line('salt', 'نمک', 3, 'بسته', 70_000)], { status: 'draft' }),
    bought('S-1', '2026-06-09', [line('salt', 'نمک', 3, 'بسته', 70_000)], { type: 'sale' }),
    bought('R-1', '2026-06-09', [line('salt', 'نمک', 3, 'بسته', 70_000)], { type: 'purchase_return' }),
  ];
  const links = [link('rice', { minOrderQty: 10, leadTimeDays: 3, lastQuotedPriceRial: 1_300_000 }), link('tea', { lastQuotedPriceRial: 900_000, leadTimeDays: 2 }), link('salt', { supplierId: 'somebody-else' })];
  const goods = suppliedGoods('s', invoices, links, products);
  const good = (name: string) => goods.find((g) => g.name === name)!;

  it('lists what was really bought from them, the newest first, then what is only tied to them', () => {
    expect(goods.map((g) => g.name)).toEqual(['برنج طارم', 'کارتن خالی', 'روغن مایع', 'چای']);
    expect(good('برنج طارم')).toMatchObject({ productId: 'rice', lastDayIso: '2026-06-05', lastQty: 8, unit: 'کیسه', unitPriceRial: 1_200_000, changePct: 20, minOrderQty: 10, leadTimeDays: 3 });
    expect(good('روغن مایع')).toMatchObject({ productId: 'oil', lastDayIso: '2026-05-01', lastQty: 10, unitPriceRial: 500_000, changePct: 0 });
    // A line nobody tied to a good is called what the invoice called it.
    expect(good('کارتن خالی')).toMatchObject({ lastDayIso: '2026-06-05', unitPriceRial: 10_000, changePct: 0 });
    expect(good('کارتن خالی').productId).toBeUndefined();
    // Tied to them and not bought yet: the price is the one they last gave.
    expect(good('چای').lastDayIso).toBeUndefined();
    expect(good('چای')).toMatchObject({ productId: 'tea', unitPriceRial: 900_000, leadTimeDays: 2, changePct: 0 });
    expect(new Set(goods.map((g) => g.key)).size).toBe(goods.length);
  });

  it('compares a price only with an earlier invoice of the same supplier', () => {
    // Twice in one invoice at two prices is not a change.
    const once = suppliedGoods('s', [bought('B-1', '2026-06-01', [line('rice', 'برنج', 1, 'کیسه', 1_500_000), line('rice', 'برنج', 1, 'کیسه', 1_000_000)])], [], products);
    expect(once).toHaveLength(1);
    expect(once[0]).toMatchObject({ unitPriceRial: 1_500_000, changePct: 0 });
    // What somebody else sold it for is nothing to compare with.
    const elsewhere = suppliedGoods('s', [
      bought('X-1', '2026-05-01', [line('rice', 'برنج', 1, 'کیسه', 500_000)], { partyId: 'somebody-else' }),
      bought('B-1', '2026-06-01', [line('rice', 'برنج', 1, 'کیسه', 1_000_000)]),
    ], [], products);
    expect(elsewhere[0].changePct).toBe(0);
    // Of three buyings the last is set against the one right before it, not against the first.
    const thrice = suppliedGoods('s', [
      bought('B-1', '2026-04-01', [line('rice', 'برنج', 1, 'کیسه', 500_000)]),
      bought('B-2', '2026-05-01', [line('rice', 'برنج', 1, 'کیسه', 1_000_000)]),
      bought('B-3', '2026-06-01', [line('rice', 'برنج', 1, 'کیسه', 1_100_000)]),
    ], [], products);
    expect(thrice[0]).toMatchObject({ lastDayIso: '2026-06-01', changePct: 10 });
    // Cheaper than the time before.
    const cheaper = suppliedGoods('s', [bought('B-1', '2026-05-01', [line('rice', 'برنج', 1, 'کیسه', 1_000_000)]), bought('B-2', '2026-06-01', [line('rice', 'برنج', 1, 'کیسه', 950_000)])], [], products);
    expect(cheaper[0].changePct).toBe(-5);
    // A good somebody tied to them that is no longer in the list has no name to be shown by: it is left out.
    expect(suppliedGoods('s', [], [link('gone'), link('tea')], products).map((g) => g.name)).toEqual(['چای']);
    // A good that is no longer in the list keeps the name the invoice gave it.
    expect(suppliedGoods('s', [bought('B-1', '2026-06-01', [line('gone', 'شکر فله', 2, 'کیلو', 400_000)])], [], products)[0].name).toBe('شکر فله');
  });

  it('says each in a line, and what one of it cost only to somebody who sees what goods cost', () => {
    expect(suppliedGoodWords(good('برنج طارم'), TODAY, true)).toBe('آخرین خرید ۱۵ خرداد، ۸ کیسه، هر کیسه ۱۲۰٬۰۰۰ تومان، کمترین سفارش ۱۰، تحویل ۳ روزه');
    expect(suppliedGoodWords(good('برنج طارم'), TODAY, false)).toBe('آخرین خرید ۱۵ خرداد، ۸ کیسه، کمترین سفارش ۱۰، تحویل ۳ روزه');
    expect(suppliedGoodWords(good('روغن مایع'), TODAY, true)).toBe('آخرین خرید ۱۱ اردیبهشت، ۱۰ عدد، هر عدد ۵۰٬۰۰۰ تومان');
    expect(suppliedGoodWords(good('چای'), TODAY, true)).toBe('هنوز از او خریده نشده، آخرین قیمت ۹۰٬۰۰۰ تومان، تحویل ۲ روزه');
    expect(suppliedGoodWords(good('چای'), TODAY, false)).toBe('هنوز از او خریده نشده، تحویل ۲ روزه');
    // A price nobody wrote is not said as «۰ تومان».
    expect(suppliedGoodWords({ ...good('روغن مایع'), unitPriceRial: 0 }, TODAY, true)).toBe('آخرین خرید ۱۱ اردیبهشت، ۱۰ عدد');
    expect(suppliedGoodWords({ ...good('چای'), unitPriceRial: 0 }, TODAY, true)).toBe('هنوز از او خریده نشده، تحویل ۲ روزه');
    // A part of a unit is written the Persian way.
    expect(suppliedGoodWords({ ...good('روغن مایع'), lastQty: 2.5, unit: 'کیلو' }, TODAY, false)).toBe('آخرین خرید ۱۱ اردیبهشت، ۲٫۵ کیلو');
    for (const g of goods) expect(suppliedGoodWords(g, TODAY, true)).not.toMatch(DOT_BESIDE_DIGIT);
  });

  it('says a change of price against the buying before it, in words', () => {
    expect(priceChangeWords({ deltaPct: 12 })).toEqual({ words: '۱۲٪ گران‌تر از خرید قبل', tone: 'danger' });
    expect(priceChangeWords({ deltaPct: -5 })).toEqual({ words: '۵٪ ارزان‌تر از خرید قبل', tone: 'good' });
    expect(priceChangeWords({ deltaPct: 0 })).toBeNull();
  });
});
