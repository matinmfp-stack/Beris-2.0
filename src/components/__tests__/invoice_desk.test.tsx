// @vitest-environment jsdom
// The list of invoices: found by a word, cut down to what is owed or late, laid out by day, and read beside the list.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addDaysIso, todayIsoDate } from '../../engine/jalali.ts';
import type { InvoiceRecord } from '../../engine/types.ts';
import { copyStore } from '../../lib/invoiceCopies.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { InvoicesListView } from '../InvoicesAndInventoryView.tsx';

const TODAY = todayIsoDate();
const line = (description: string, netRial = 1_000_000) => ({ productId: description, description, qty: 2, unit: 'کارتن', unitPriceRial: netRial / 2, discountRial: 0, grossRial: netRial, netRial });
const inv = (id: string, over: Partial<InvoiceRecord> = {}): InvoiceRecord =>
  ({
    id, number: `F-${id}`, type: 'sale', docKind: 'invoice', status: 'confirmed', partyId: 'p', partyName: `مشتری ${id}`, issueDateIso: TODAY,
    dueDateIso: addDaysIso(TODAY, 30), grossTotalRial: 10_000_000, invoiceDiscountRial: 0, grandTotalRial: 10_000_000, paidTotalRial: 0,
    remainingCreditRial: 10_000_000, lines: [line('برنج طارم')], trace: { label: `فاکتور ${id}`, details: [], documentIds: [], timestampIso: '' },
    createdAt: `${TODAY}T08:00:00Z`,
    ...over,
  }) as unknown as InvoiceRecord;

const handlers = () => ({ onSelectInvoice: vi.fn(), onConfirmDraft: vi.fn(), onCreateInvoice: vi.fn(), onSendAgain: vi.fn(), onInspectTrace: vi.fn() });
function show(invoices: InvoiceRecord[], over: Partial<WorkspaceSnapshot> = {}) {
  const h = handlers();
  const workspace = {
    invoices, parties: [], products: [], batches: [], warehouses: [], checks: [], expenses: [], users: [],
    business: { name: 'پخش نمونه', settings: {} }, ...over,
  } as unknown as WorkspaceSnapshot;
  render(<InvoicesListView mode="sales" workspace={workspace} searchQuery="" {...h} />);
  return h;
}
const rows = () => screen.queryAllByRole('button', { name: /، فاکتور F-/ }).map((b) => b.getAttribute('aria-label')!.replace(/^.*فاکتور /, ''));
const chip = (name: RegExp) => within(screen.getByRole('group', { name: 'صافی فاکتورها' })).getByRole('button', { name });
const wide = () => {
  window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as never;
};

afterEach(() => {
  cleanup();
  delete (window as { matchMedia?: unknown }).matchMedia;
  localStorage.clear();
});

describe('finding an invoice in the list', () => {
  const list = [
    inv('1', { partyName: 'پخش سپیدار', lines: [line('برنج طارم'), line('روغن آفتابگردان')] as never }),
    inv('2', { partyName: 'سوپرمارکت بوستان', lines: [line('چای کیسه‌ای')] as never }),
  ];

  it('has a search of its own, which looks at the goods too', () => {
    show(list);
    fireEvent.change(screen.getByRole('searchbox', { name: 'جست‌وجو در فاکتورها' }), { target: { value: 'روغن' } });
    expect(rows()).toEqual(['F-1']);
  });

  it('says so when nothing is found, and one press brings the list back', () => {
    show(list);
    fireEvent.change(screen.getByRole('searchbox', { name: 'جست‌وجو در فاکتورها' }), { target: { value: 'ماکارونی' } });
    expect(rows()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'نشان دادن همهٔ فاکتورها' }));
    expect(rows()).toEqual(['F-1', 'F-2']);
  });
});

describe('what is owed and what is late', () => {
  const list = [
    inv('paid', { paidTotalRial: 10_000_000, remainingCreditRial: 0 }),
    inv('open'),
    inv('late', { issueDateIso: addDaysIso(TODAY, -40), dueDateIso: addDaysIso(TODAY, -12) }),
    inv('draft', { status: 'draft' }),
  ];

  it('are counted on the filters, and a press shows only them', () => {
    show(list);
    expect(rows()).toHaveLength(4);
    fireEvent.click(chip(/^مانده‌دار \(۲\)$/));
    expect(rows().sort()).toEqual(['F-late', 'F-open']);
    fireEvent.click(chip(/^سررسید گذشته \(۱\)$/));
    expect(rows()).toEqual(['F-late']);
    fireEvent.click(chip(/^منتظر تأیید \(۱\)$/));
    expect(rows()).toEqual(['F-draft']);
    fireEvent.click(chip(/^همه/));
    expect(rows()).toHaveLength(4);
  });

  it('a row says how late it is, and a settled one only that it is settled', () => {
    show(list);
    const row = (id: string) => screen.getByRole('button', { name: new RegExp(`فاکتور F-${id}$`) }).closest('[data-invoice-row]')!;
    expect(row('late').textContent).toContain('۱۲ روز از سررسید گذشته');
    expect(row('paid').textContent).toContain('تسویه شد');
    expect(row('paid').textContent).not.toContain('مانده');
    // The usual state is not labelled; only what differs from it is.
    expect(row('paid').textContent).not.toContain('ثبت قطعی');
    expect(row('draft').textContent).toContain('منتظر تأیید شما');
  });

  it('a filter says how much it adds up to', () => {
    show(list);
    fireEvent.click(chip(/^مانده‌دار/));
    expect(screen.getByRole('status').textContent).toBe('۲ فاکتور، جمع ۲٬۰۰۰٬۰۰۰ تومان، مانده ۲٬۰۰۰٬۰۰۰ تومان');
  });
});

describe('the list itself', () => {
  it('is laid out by day, each day with what was sold on it', () => {
    show([inv('a'), inv('b', { grandTotalRial: 5_000_000 }), inv('c', { issueDateIso: addDaysIso(TODAY, -1) })]);
    const today = screen.getByRole('heading', { name: /^امروز/ });
    expect(today.textContent).toBe('امروز۲ فاکتور، ۱٬۵۰۰٬۰۰۰ تومان');
    expect(screen.getByRole('heading', { name: /^دیروز/ }).textContent).toBe('دیروز۱ فاکتور، ۱٬۰۰۰٬۰۰۰ تومان');
  });

  it('shows forty invoices and then the rest at a press, not eight to a page', () => {
    show(Array.from({ length: 50 }, (_, i) => inv(String(i + 1))));
    expect(rows()).toHaveLength(40);
    fireEvent.click(screen.getByRole('button', { name: '۱۰ فاکتور دیگر' }));
    expect(rows()).toHaveLength(50);
  });

  it('never puts the separating dot beside a number, where it reads as a zero', () => {
    show([inv('1'), inv('2', { status: 'draft' }), inv('3', { dueDateIso: addDaysIso(TODAY, -3) })]);
    expect(document.body.textContent).not.toMatch(/[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/);
  });

  it('on a narrow screen a row opens the invoice, and a draft is approved from its row', () => {
    const h = show([inv('1'), inv('2', { status: 'draft' })]);
    fireEvent.click(screen.getByRole('button', { name: 'مشتری 1، فاکتور F-1' }));
    expect(h.onSelectInvoice).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('region', { name: 'برگهٔ فاکتور' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'تأیید و ثبت' }));
    expect(h.onConfirmDraft).toHaveBeenCalledExactlyOnceWith('2');
    expect(h.onSelectInvoice).toHaveBeenCalledTimes(1);
  });
});

describe('on a wide screen the invoice is read beside the list', () => {
  const list = [
    inv('1', { partyName: 'پخش سپیدار', lines: [line('برنج طارم'), line('روغن آفتابگردان')] as never, createdAt: `${TODAY}T10:00:00Z` }),
    inv('2', { partyName: 'سوپرمارکت بوستان', lines: [line('چای کیسه‌ای')] as never, status: 'draft', createdAt: `${TODAY}T09:00:00Z` }),
    inv('3', { partyName: 'فروشگاه امید', lines: [line('قند')] as never, createdAt: `${TODAY}T08:00:00Z` }),
  ];
  const sheet = () => screen.getByRole('region', { name: 'برگهٔ فاکتور' });

  it('the first one is there at once, and a press on a row changes it without covering the list', () => {
    wide();
    const h = show(list);
    expect(sheet().textContent).toContain('روغن آفتابگردان');
    expect(sheet().textContent).toContain('پخش نمونه');
    fireEvent.click(screen.getByRole('button', { name: 'فروشگاه امید، فاکتور F-3' }));
    expect(sheet().textContent).toContain('قند');
    expect(sheet().textContent).not.toContain('روغن');
    expect(h.onSelectInvoice).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'فروشگاه امید، فاکتور F-3' }).closest('[data-invoice-row]')!.getAttribute('aria-current')).toBe('true');
  });

  it('everything else about it is one press away', () => {
    wide();
    const h = show(list);
    fireEvent.click(within(sheet()).getByRole('button', { name: 'همهٔ جزئیات' }));
    expect(h.onSelectInvoice).toHaveBeenCalledExactlyOnceWith(list[0]);
  });

  it('the arrow keys walk the list', () => {
    wide();
    show(list);
    const first = screen.getByRole('button', { name: 'پخش سپیدار، فاکتور F-1' });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement?.getAttribute('aria-label')).toBe('سوپرمارکت بوستان، فاکتور F-2');
    expect(sheet().textContent).toContain('چای کیسه‌ای');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(sheet().textContent).toContain('روغن آفتابگردان');
  });

  it('a draft is approved beside what it says, not from a row where its goods cannot be seen', () => {
    wide();
    const h = show(list);
    expect(screen.queryByRole('button', { name: 'تأیید و ثبت' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'سوپرمارکت بوستان، فاکتور F-2' }));
    fireEvent.click(within(sheet()).getByRole('button', { name: 'تأیید و ثبت' }));
    expect(h.onConfirmDraft).toHaveBeenCalledExactlyOnceWith('2');
  });

  it('says what was paid and what is left', () => {
    wide();
    show([inv('1', { paidTotalRial: 6_000_000, remainingCreditRial: 4_000_000 })]);
    expect(sheet().textContent).toContain('پرداخت‌شده۶۰۰٬۰۰۰');
    expect(sheet().textContent).toContain('مانده۴۰۰٬۰۰۰');
  });
});

describe('a sale under the price list', () => {
  const cut = {
    lines: [{ description: 'برنج طارم', listUnitPriceRial: 2_500_000, unitPriceRial: 2_300_000 }],
    extraDiscountRial: 0, reason: 'خرید عمده، مشتری قدیمی', byName: 'فروشندهٔ یک',
  };
  const list = [inv('1', { status: 'draft', priceChange: cut } as never), inv('2'), inv('3', { priceChange: cut } as never)];

  it('is marked on the row of a draft, so whoever approves does not compare prices by hand', () => {
    show(list);
    const row = (id: string) => screen.getByRole('button', { name: new RegExp(`فاکتور F-${id}$`) }).closest('[data-invoice-row]')!;
    expect(row('1').textContent).toContain('زیر قیمت فهرست');
    expect(row('2').textContent).not.toContain('زیر قیمت فهرست');
    // Once posted it is history: the sheet beside the list still says it, the row does not.
    expect(row('3').textContent).not.toContain('زیر قیمت فهرست');
  });

  it('is said beside the sheet with both prices, the reason and who wrote it, above the approve button', () => {
    wide();
    show(list);
    const note = within(screen.getByRole('region', { name: 'برگهٔ فاکتور' })).getByRole('note', { name: 'قیمت پایین‌تر از فهرست' });
    expect(note.textContent).toContain('برنج طارم: ۲۳۰٬۰۰۰ به جای ۲۵۰٬۰۰۰ (۸٪ کمتر)');
    expect(note.textContent).toContain('دلیل (فروشندهٔ یک): خرید عمده، مشتری قدیمی');
    fireEvent.click(screen.getByRole('button', { name: 'مشتری 2، فاکتور F-2' }));
    expect(within(screen.getByRole('region', { name: 'برگهٔ فاکتور' })).queryByRole('note', { name: 'قیمت پایین‌تر از فهرست' })).toBeNull();
  });
});

describe('half-written invoices of this device', () => {
  const who = { authContext: { businessId: 'b1', userId: 'u1' } } as unknown as Partial<WorkspaceSnapshot>;
  const keep = (id: string, type: 'sale' | 'purchase') =>
    copyStore({ businessId: 'b1', userId: 'u1' })!.put({
      id, type, partyId: '', warehouseId: '', lines: [{ productId: 'x', qty: 1, unitPriceRial: 10, typed: false }], paymentMode: 'credit',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });

  it('are counted above the list, and one press goes back to them', () => {
    keep('wc_1', 'sale');
    keep('wc_2', 'sale');
    keep('wc_3', 'purchase');
    const h = show([inv('1')], who);
    const note = screen.getByText(/۲ فاکتور نیمه‌کاره/);
    fireEvent.click(within(note.parentElement!).getByRole('button', { name: 'ادامه' }));
    expect(h.onCreateInvoice).toHaveBeenCalledTimes(1);
  });

  it('are not mentioned when there are none', () => {
    show([inv('1')], who);
    expect(screen.queryByText(/نیمه‌کاره/)).toBeNull();
  });
});
