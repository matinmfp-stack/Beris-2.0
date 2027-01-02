// @vitest-environment jsdom
// The page of an invoice says when it was sold under the price list, and why.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InvoiceRecord } from '../../engine/types.ts';
import { DetailPanel } from '../ModalsAndPanels.tsx';

const invoice = (over: Partial<InvoiceRecord> = {}) => ({
  id: 'inv_1', number: 'DRAFT-101', type: 'sale', docKind: 'invoice', status: 'draft', partyId: 'p_1', partyName: 'فروشگاه امید',
  issueDateIso: '2026-12-16', dueDateIso: '2026-12-16', grandTotalRial: 4_600_000, paidTotalRial: 0, paidCashRial: 0,
  paidBankRial: 0, paidCheckRial: 0, remainingCreditRial: 4_600_000, createdBy: 'u1',
  lines: [{ productId: 'prd_1', description: 'برنج طارم', qty: 2, unit: 'کیسه', unitPriceRial: 2_300_000, netRial: 4_600_000 }], ...over,
}) as unknown as InvoiceRecord;
const panel = (inv: InvoiceRecord) =>
  render(
    <DetailPanel
      item={{ kind: 'invoice', invoice: inv }} parties={[]} checks={[]} onClose={vi.fn()}
      onChangeCheckStatus={vi.fn(async () => {})} onSendReminder={vi.fn(async () => {})} onConfirmDraft={vi.fn(async () => {})}
    />
  );

afterEach(cleanup);

describe('the page of an invoice', () => {
  it('says which rows are under the list, by how much, why, and who wrote the reason', () => {
    panel(invoice({
      priceChange: {
        lines: [{ description: 'برنج طارم', listUnitPriceRial: 2_500_000, unitPriceRial: 2_300_000 }],
        extraDiscountRial: 100_000, reason: 'خرید عمده', byName: 'فروشندهٔ یک',
      },
    }));
    const note = screen.getByRole('note', { name: 'قیمت پایین‌تر از فهرست' });
    expect(note.textContent).toContain('برنج طارم: ۲۳۰٬۰۰۰ به جای ۲۵۰٬۰۰۰ (۸٪ کمتر)');
    expect(note.textContent).toContain('تخفیف کل فاکتور ۱۰٬۰۰۰ تومان بیشتر از قرارداد مشتری');
    expect(note.textContent).toContain('دلیل (فروشندهٔ یک): خرید عمده');
  });

  it('says so of the owner\'s own sale too, with no reason to show', () => {
    panel(invoice({ status: 'confirmed', priceChange: { lines: [{ description: 'برنج طارم', listUnitPriceRial: 2_500_000, unitPriceRial: 2_300_000 }], extraDiscountRial: 0 } }));
    const note = screen.getByRole('note', { name: 'قیمت پایین‌تر از فهرست' });
    expect(note.textContent).not.toContain('دلیل');
  });

  it('says nothing of a sale at the list price', () => {
    panel(invoice());
    expect(screen.queryByRole('note', { name: 'قیمت پایین‌تر از فهرست' })).toBeNull();
  });
});
