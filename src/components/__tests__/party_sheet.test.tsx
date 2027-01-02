// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Party, UserAccount } from '../../engine/types.ts';
import { PartyFormModal } from '../PartyFormModal.tsx';

vi.mock('../../contexts/WorkspaceContext.tsx', () => ({ useWorkspaceContext: () => ({ warehouses: [], authContext: undefined }) }));
afterEach(cleanup);

const party = (id: string, name: string, phone = '', over: Partial<Party> = {}) => ({ id, businessId: 'b', name, phone, type: 'customer', creditLimitRial: 0, createdAt: '2027-01-01', ...over }) as Party;
const USERS = [
  { id: 'u1', name: 'سارا', role: 'salesperson' },
  { id: 'u2', name: 'رضا', role: 'accountant' },
] as UserAccount[];

function open(props: Record<string, unknown> = {}) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  const onOpenExisting = vi.fn();
  render(<PartyFormModal open party={null} users={USERS} parties={[]} decides onClose={onClose} onSave={onSave} onOpenExisting={onOpenExisting} {...props} />);
  return { onSave, onClose, onOpenExisting };
}
const box = (name: string | RegExp) => screen.getByLabelText(name) as HTMLInputElement;
const type = (name: string | RegExp, value: string) => fireEvent.change(box(name), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const more = () => screen.getByRole('button', { name: /^بیشتر/ });

describe('a new customer or supplier, on a short sheet', () => {
  it('asks a customer for a name and a number, and nothing else until "more" is pressed', () => {
    open();
    expect(screen.getByRole('dialog', { name: 'مشتری تازه' })).toBeTruthy();
    const asked = [...document.querySelectorAll('input, select, textarea')].map((el) => el.getAttribute('aria-label') ?? document.querySelector(`label[for="${el.id}"]`)?.textContent);
    expect(asked).toEqual(['نام مشتری', 'شماره تماس (اختیاری)']);
    expect(more().getAttribute('aria-expanded')).toBe('false');
    // The button says what waits behind it.
    expect(more().textContent).toBe('بیشتر نشانی، گروه، سقف نسیه و فروشنده، یادداشت');
    expect(document.body.textContent).not.toMatch(/بیمارستان|درمانگاه|تجهیزات پزشکی|پرونده|طرف‌حساب/);
  });

  it('is a sheet for a supplier when that is what was asked for', () => {
    open({ kind: 'supplier' });
    expect(screen.getByRole('dialog', { name: 'تأمین‌کنندهٔ تازه' })).toBeTruthy();
    expect(box('نام تأمین‌کننده')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'ثبت تأمین‌کننده' })).toBeTruthy();
  });

  it('sends what was typed and makes nothing up: no group, no credit limit, no city, no seller', async () => {
    const { onSave, onClose } = open();
    type('نام مشتری', '  خواربار نگار ');
    type('شماره تماس (اختیاری)', '۰۹۱۲۱۱۱۲۲۳۳');
    press('ثبت مشتری');
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toEqual({ name: 'خواربار نگار', type: 'customer', phone: '09121112233' });
    expect(onClose).toHaveBeenCalled();
  });

  it('shows a number in Persian digits as it is typed, whatever the keyboard, and keeps it in Latin ones', async () => {
    const { onSave } = open();
    type('نام مشتری', 'خواربار نگار');
    type('شماره تماس (اختیاری)', '0912 111 2233');
    expect(box('شماره تماس (اختیاری)').value).toBe('۰۹۱۲ ۱۱۱ ۲۲۳۳');
    fireEvent.click(more());
    type('کد پستی', '1456');
    expect(box('کد پستی').value).toBe('۱۴۵۶');
    press('ثبت مشتری');
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({ phone: '0912 111 2233', postalCode: '1456' });
  });

  it('keeps the sheet open for the next one with "save and next", and puts the pen back in the name', async () => {
    const { onSave, onClose } = open({ kind: 'supplier' });
    type('نام تأمین‌کننده', 'پخش البرز');
    press('ثبت و بعدی');
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toEqual({ name: 'پخش البرز', type: 'supplier', phone: '' });
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(box('نام تأمین‌کننده').value).toBe(''));
    expect(screen.getByRole('status').textContent).toContain('«پخش البرز» ثبت شد');
    expect(document.activeElement).toBe(box('نام تأمین‌کننده'));
  });

  it('refuses a name of one letter, and says so beside the form', () => {
    const { onSave } = open();
    type('نام مشتری', 'ن');
    expect((screen.getByRole('button', { name: 'ثبت مشتری' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(screen.getByRole('dialog'));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('نام باید دست‌کم دو حرف باشد.');
  });

  it('says so while typing when the same number or name is already in the list, and opens that one', () => {
    const { onOpenExisting } = open({ parties: [party('a', 'خواربار نگار', '09121112233'), party('b', 'فروشگاه ستاره')] });
    type('شماره تماس (اختیاری)', '0912 111 2233');
    const note = screen.getByRole('note', { name: 'در فهرست هست' });
    expect(note.textContent).toContain('با همین شماره «خواربار نگار» در فهرست هست.');
    fireEvent.click(within(note).getByRole('button', { name: 'باز کردن «خواربار نگار»' }));
    expect(onOpenExisting).toHaveBeenCalledWith('a');
    type('شماره تماس (اختیاری)', '');
    type('نام مشتری', 'فروشگاه  ستاره');
    expect(screen.getByRole('note', { name: 'در فهرست هست' }).textContent).toContain('با همین نام «فروشگاه ستاره» در فهرست هست.');
    // Two shops can share a number: the sheet warns and does not forbid.
    expect((screen.getByRole('button', { name: 'ثبت مشتری' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('offers the rest under "more", with the groups of this trade and sellers named in Persian', async () => {
    const { onSave } = open();
    type('نام مشتری', 'هایپر نارون');
    fireEvent.click(more());
    expect(more().getAttribute('aria-expanded')).toBe('true');
    const group = box('گروه') as unknown as HTMLSelectElement;
    expect([...group.options].map((o) => o.textContent)).toEqual(['بدون گروه', 'شرکت پخش / همکار', 'عمده‌فروش', 'فروشگاه / خرد']);
    const seller = box('فروشندهٔ این مشتری') as unknown as HTMLSelectElement;
    expect([...seller.options].map((o) => o.textContent)).toEqual(['تعیین نشده', 'سارا، فروشنده', 'رضا، حسابدار']);
    expect(seller.value).toBe('');
    expect(box(/سقف نسیه/).value).toBe('');
    expect(box('شهر').value).toBe('');
    type('شهر', 'قم');
    fireEvent.change(group, { target: { value: 'retail' } });
    press('ثبت مشتری');
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toEqual({ name: 'هایپر نارون', type: 'customer', phone: '', city: 'قم', customerGroup: 'retail', organizationType: 'retail' });
  });

  it('shows the groups of a medical supplier only to a business that is one', () => {
    open({ medical: true });
    fireEvent.click(more());
    expect([...(box('گروه') as unknown as HTMLSelectElement).options].map((o) => o.textContent)).toContain('داروخانه');
  });

  it('does not ask one who may not decide them for credit, terms, discount or the seller', () => {
    open({ decides: false });
    fireEvent.click(more());
    for (const name of [/سقف نسیه/, /مهلت تسویه/, /تخفیف قراردادی/, 'فروشندهٔ این مشتری']) expect(screen.queryByLabelText(name)).toBeNull();
    expect(box('شهر')).toBeTruthy();
  });

  it('marks one who is both with a tick, and then asks what a supplier is asked', async () => {
    const { onSave } = open();
    type('نام مشتری', 'بازرگانی بوستان');
    fireEvent.click(more());
    expect(screen.queryByLabelText('کالاهایی که می‌آورد')).toBeNull();
    fireEvent.click(box('تأمین‌کننده هم هست'));
    type('کالاهایی که می‌آورد', 'برنج، چای');
    press('ثبت مشتری');
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({ type: 'both', suppliedCategories: ['برنج', 'چای'] });
  });
});

describe('the sheet of a party that is there already', () => {
  const old = party('p', 'خواربار نگار', '0912', { creditLimitRial: 2_000_000, paymentTermsDays: 15, city: 'قم', version: 4, assignedSalespersonId: 'u1' });

  it('opens with everything in sight and sends it all back, with the version it read', async () => {
    const { onSave } = open({ party: old });
    expect(screen.getByRole('dialog', { name: 'ویرایش خواربار نگار' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'ثبت و بعدی' })).toBeNull();
    expect(box('شهر').value).toBe('قم');
    expect(box('شماره تماس (اختیاری)').value).toBe('۰۹۱۲');
    expect((box('گروه') as unknown as HTMLSelectElement).value).toBe('');
    type('شهر', 'کاشان');
    press('ذخیره');
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toMatchObject({ name: 'خواربار نگار', type: 'customer', city: 'کاشان', creditLimitRial: 2_000_000, paymentTermsDays: 15, customerGroup: '', assignedSalespersonId: 'u1', expectedVersion: 4 });
    expect(onSave.mock.calls[0][1]).toBe(old);
  });

  it('lets one who decides change what it is, and nobody else: the server refuses it from them', () => {
    open({ party: old });
    expect([...(box('نوع') as unknown as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['مشتری', 'تأمین‌کننده', 'هم مشتری، هم تأمین‌کننده']);
    cleanup();
    open({ party: old, decides: false });
    expect(screen.queryByLabelText('نوع')).toBeNull();
    expect(screen.queryByLabelText('تأمین‌کننده هم هست')).toBeNull();
  });

  it('sends no terms back from one who does not decide them, so the server keeps its own', async () => {
    const { onSave } = open({ party: old, decides: false });
    type('شهر', 'کاشان');
    press('ذخیره');
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const sent = onSave.mock.calls[0][0];
    expect(sent).toMatchObject({ name: 'خواربار نگار', type: 'customer', city: 'کاشان', expectedVersion: 4 });
    for (const term of ['creditLimitRial', 'paymentTermsDays', 'pricingTier', 'contractDiscountBps', 'assignedSalespersonId', 'assignedSalespersonName']) expect(sent).not.toHaveProperty(term);
  });

  it('starts with the name that was searched for and not found, so that it is not typed twice', async () => {
    const { onSave } = open({ startName: 'لبنیات پگاه' });
    expect(box('نام مشتری').value).toBe('لبنیات پگاه');
    press('ثبت مشتری');
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0][0]).toEqual({ name: 'لبنیات پگاه', type: 'customer', phone: '' });
  });

  it('does not say a party is like itself', () => {
    open({ party: old, parties: [old] });
    expect(screen.queryByRole('note', { name: 'در فهرست هست' })).toBeNull();
  });
});
