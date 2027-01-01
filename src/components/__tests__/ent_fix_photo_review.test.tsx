// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { tomanToRial } from '../../engine/money.ts';
import type { OcrReviewItem, Party } from '../../engine/types.ts';
import { PhotoReviewView } from '../PhotoReviewView.tsx';

const party = {
  id: 'pty_1',
  businessId: 'biz_test',
  name: 'درمانگاه شفا',
  type: 'customer',
  phone: '09121112233',
  creditLimitRial: 0,
  createdAt: '2026-12-01',
} as Party;

function makeItem(overrides: Partial<OcrReviewItem> = {}): OcrReviewItem {
  return {
    id: 'rev_1',
    businessId: 'biz_test',
    kind: 'invoice_photo',
    title: 'فاکتور آزمایشی',
    invoiceType: 'sale',
    partyName: 'درمانگاه شفا',
    partyId: 'pty_1',
    issueDateIso: '2026-12-15',
    dueDateIso: '2026-12-15',
    lines: [{ description: 'سرنگ', qty: 5, unit: 'بسته', unitPriceRial: tomanToRial(120_000), confidence: 0.97, productId: 'prd_1' }],
    fields: [
      { key: 'partyName', label: 'نام', value: 'درمانگاه شفا', confidence: 0.97, needsReview: false },
      { key: 'issueDateIso', label: 'تاریخ', value: '2026-12-15', confidence: 0.97, needsReview: false },
      { key: 'line_0', label: 'ردیف ۱', value: '5', confidence: 0.97, needsReview: false },
    ],
    status: 'pending',
    createdAt: '2026-12-15T09:00:00.000Z',
    providerName: 'test',
    ...overrides,
  } as OcrReviewItem;
}

function renderView(item: OcrReviewItem, onResolveItem = vi.fn().mockResolvedValue(undefined)) {
  render(
    <PhotoReviewView
      items={[item]}
      parties={[party]}
      products={[{ id: 'prd_1', name: 'سرنگ ۵ سی‌سی', sku: 'S-5' }, { id: 'prd_2', name: 'ماسک', sku: 'M-1' }] as never}
      onUploadPhoto={vi.fn().mockResolvedValue(undefined)}
      onResolveItem={onResolveItem}
      onInspectTrace={vi.fn()}
    />
  );
  return onResolveItem;
}

afterEach(() => cleanup());

describe('PhotoReviewView fixes', () => {
  it('WRK-35: a sale row without a product waits until one is chosen, and only a draft is promised', async () => {
    const line = { description: 'سرنگ', qty: 5, unit: 'بسته', unitPriceRial: tomanToRial(120_000), confidence: 0.97 };
    const onResolve = renderView(makeItem({ lines: [{ ...line, productId: 'prd_2' }, line] }));
    const make = screen.getByRole('button', { name: 'ساخت پیش‌نویس فاکتور' }) as HTMLButtonElement;
    expect(make.disabled).toBe(true);
    // The row on screen is fine; the one that holds it back is named and can be opened.
    fireEvent.click(screen.getByRole('button', { name: /کالای ردیف ۲/ }));
    expect(screen.getByText('کالای این ردیف را انتخاب کنید.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('انتخاب کالای بریس برای ردیف 2'), { target: { value: 'prd_1' } });
    await waitFor(() => expect(make.disabled).toBe(false));
    fireEvent.click(make);
    await waitFor(() =>
      expect(onResolve).toHaveBeenCalledWith('rev_1', 'approve', expect.objectContaining({ editedLines: [expect.objectContaining({ productId: 'prd_2' }), expect.objectContaining({ productId: 'prd_1' })] }))
    );
  });

  it('shows a Persian error instead of an unhandled rejection when approve fails', async () => {
    const onResolve = vi.fn().mockRejectedValue(new Error('سرور پاسخ نداد.'));
    renderView(makeItem(), onResolve);
    fireEvent.click(screen.getByRole('button', { name: 'ساخت پیش‌نویس فاکتور' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('سرور پاسخ نداد.'));
  });

  it('guards Reject with a busy flag and shows the error when it fails', async () => {
    let rejectCall!: (reason: unknown) => void;
    const onResolve = vi.fn(
      () => new Promise<void>((_resolve, reject) => {
        rejectCall = reject;
      })
    );
    renderView(makeItem(), onResolve);
    const rejectButton = screen.getByRole('button', { name: 'رد' });
    fireEvent.click(rejectButton);
    fireEvent.click(rejectButton);
    expect(onResolve).toHaveBeenCalledTimes(1);
    rejectCall(new Error('رد سند انجام نشد.'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('رد سند انجام نشد.'));
  });

  it('does not invent today as the invoice date and blocks approval until the user enters it', async () => {
    const onResolve = renderView(
      makeItem({
        issueDateIso: '',
        fields: [
          { key: 'partyName', label: 'نام', value: 'درمانگاه شفا', confidence: 0.97, needsReview: false },
          { key: 'issueDateIso', label: 'تاریخ', value: '', confidence: 0, needsReview: true },
          { key: 'line_0', label: 'ردیف ۱', value: '5', confidence: 0.97, needsReview: false },
        ],
      })
    );
    const dateInput = screen.getByLabelText('تاریخ صدور سند') as HTMLInputElement;
    expect(dateInput.value).toBe('');
    expect(screen.getAllByText('نیاز به بررسی').length).toBeGreaterThan(0);
    const approve = screen.getByRole('button', { name: 'ساخت پیش‌نویس فاکتور' }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);

    fireEvent.change(dateInput, { target: { value: '۱۴۰۵/۰۹/۲۹' } });
    await waitFor(() => expect(approve.disabled).toBe(false));
    fireEvent.click(approve);
    await waitFor(() =>
      expect(onResolve).toHaveBeenCalledWith(
        'rev_1',
        'approve',
        expect.objectContaining({ editedIssueDateIso: '2026-12-20' })
      )
    );
  });

  it('DSN-04: a date that was emptied or cannot be read blocks approval, the one on the photo does not come back', () => {
    renderView(makeItem({ issueDateIso: '2026-12-20' }));
    const dateInput = screen.getByLabelText('تاریخ صدور سند') as HTMLInputElement;
    const approve = screen.getByRole('button', { name: 'ساخت پیش‌نویس فاکتور' }) as HTMLButtonElement;
    expect(dateInput.value).toBe('۱۴۰۵/۰۹/۲۹');
    for (const text of ['', '۱۴۰۵/۱۳/۰۱']) {
      fireEvent.change(dateInput, { target: { value: text } });
      expect(dateInput.value).toBe(text);
      expect(approve.disabled).toBe(true);
    }
  });
});
