// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InvoiceRecord, InvoiceType, Party, Product } from '../../engine/types.ts';
import { DetailPanel, QuickActionModal } from '../ModalsAndPanels.tsx';
import { InvoiceEditor } from '../invoice/InvoiceEditor.tsx';
import { PartyFormModal } from '../PartyFormModal.tsx';
import { ProductFormModal } from '../ProductFormModal.tsx';

vi.mock('../../contexts/WorkspaceContext.tsx', () => ({ useWorkspaceContext: () => ({ warehouses: [], authContext: undefined }) }));
afterEach(cleanup);

const parties = [{ id: 'cus', name: 'کلینیک نمونه', type: 'customer' }, { id: 'sup', name: 'پخش نمونه', type: 'supplier' }] as Party[];
const rice = { id: 'a', businessId: 'b', sku: 'a', name: 'برنج', unit: 'کیسه', unitPriceRial: 500_000, costPriceRial: 400_000, stockQty: 50 } as Product;
const noop = vi.fn();

type Quick = 'check' | 'expense' | 'settlement';
const quick = (modalType: Quick) => (onClose: () => void, open: boolean) => (
  <QuickActionModal
    modalType={open ? modalType : null} parties={parties} products={[rice]} onClose={onClose}
    onSubmitCheck={noop} onSubmitExpense={noop} onSubmitParty={noop} onSubmitSettlement={noop}
  />
);
/** An invoice or a return is written on its own screen, which keeps what was written instead of asking. */
const INVOICES = ['sale', 'purchase', 'sale_return', 'purchase_return'];
const invoice = (type: InvoiceType) => (onClose: () => void, open: boolean) =>
  open && <InvoiceEditor type={type} parties={parties} products={[rice]} invoices={[]} businessName="پخش نمونه" onClose={onClose} onSubmitInvoice={noop} />;
const FORMS: Record<string, (onClose: () => void, open: boolean) => ReactNode> = {
  sale: invoice('sale'), purchase: invoice('purchase'), sale_return: invoice('sale_return'), purchase_return: invoice('purchase_return'),
  check: quick('check'), expense: quick('expense'), settlement: quick('settlement'),
  party: (onClose, open) => open && <PartyFormModal open party={null} users={[]} onClose={onClose} onSave={noop} />,
  product: (onClose, open) => open && <ProductFormModal open product={null} allProducts={[rice]} onClose={onClose} onSave={noop} />,
};

function Page({ form }: { form: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>باز کن</button>
      {FORMS[form](() => setOpen(false), open)}
    </>
  );
}
function openForm(form: string) {
  render(<Page form={form} />);
  const opener = screen.getByRole('button', { name: 'باز کن' });
  opener.focus();
  fireEvent.click(opener);
  return { opener, dialog: screen.getByRole('dialog') };
}
const question = () => screen.queryByRole('alertdialog');
const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
const fill = (dialog: HTMLElement) => fireEvent.change(within(dialog).getAllByRole('textbox')[0], { target: { value: '۷' } });

/** What a screen reader calls a field or a button. A placeholder is not a name. */
const nameOf = (el: HTMLElement) =>
  (el.getAttribute('aria-label') ?? document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent
    ?? [...((el as HTMLInputElement).labels ?? [])].map((l) => l.textContent).join(' ')).trim() || (el.matches('button') ? el.textContent!.trim() : '');
const nameless = (dialog: HTMLElement) =>
  [...dialog.querySelectorAll<HTMLElement>('input, select, textarea, button')].filter((el) => !nameOf(el)).map((el) => el.outerHTML.slice(0, 160));

describe.each(Object.keys(FORMS))('the %s form', (form) => {
  it('DSN-13, STK-36: is a named dialog, and so is everything in it', () => {
    const { dialog } = openForm(form);
    expect(nameOf(dialog)).not.toBe('');
    expect(nameless(dialog)).toEqual([]);
    for (const tab of within(dialog).queryAllByRole('button').filter((b) => /^[۱-۹]\./.test(b.textContent ?? ''))) {
      fireEvent.click(tab);
      expect(nameless(dialog)).toEqual([]);
    }
  });

  it('SAL-17: the keyboard goes into it, stays in it, and comes back to where it was', async () => {
    const { opener, dialog } = openForm(form);
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    opener.focus();
    fireEvent.keyDown(opener, { key: 'Tab' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    escape();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it.skipIf(INVOICES.includes(form))('DSN-12: what was written is not thrown away by Escape or a click outside', async () => {
    const { dialog } = openForm(form);
    fill(dialog);
    escape();
    expect(question()?.textContent).toContain('پاک می‌شود');
    fireEvent.click(screen.getByRole('button', { name: 'ادامهٔ نوشتن' }));
    expect(question()).toBeNull();
    fireEvent.click(document.querySelector('.scrim-blur')!);
    expect(question()).not.toBeNull();
    expect(screen.getByRole('dialog')).toBe(dialog);
    fireEvent.click(screen.getByRole('button', { name: 'بستن بدون ثبت' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(question()).toBeNull();
  });
});

describe('the details of a document', () => {
  const invoice = { id: 'i1', type: 'sale', number: 'S-1', partyId: 'cus', partyName: 'کلینیک نمونه', status: 'issued', docKind: 'invoice', issueDateIso: '2027-01-01', dueDateIso: '2027-01-01', grossTotalRial: 10, lineDiscountTotalRial: 0, invoiceDiscountRial: 0, taxTotalRial: 0, taxRateBps: 0, taxableBaseRial: 10, grandTotalRial: 10, paidTotalRial: 0, paidCashRial: 0, paidBankRial: 0, paidCheckRial: 0, remainingCreditRial: 10, settledRial: 0, paymentMode: 'credit', lines: [], sourceTrace: {} } as unknown as InvoiceRecord;
  it('open as a dialog, take the keyboard, and close on Escape without a question', async () => {
    function Details() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>باز کن</button>
          <DetailPanel item={open ? { kind: 'invoice', invoice } : null} parties={parties} checks={[]} onClose={() => setOpen(false)} onChangeCheckStatus={noop} onSendReminder={noop} onConfirmDraft={noop} />
        </>
      );
    }
    render(<Details />);
    const opener = screen.getByRole('button', { name: 'باز کن' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'جزئیات انتخاب‌شده' });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(nameless(dialog)).toEqual([]);
    escape();
    expect(question()).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
});
