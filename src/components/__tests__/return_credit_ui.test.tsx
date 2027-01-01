// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nContext, buildI18nValue } from '../../i18n/index.tsx';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';

const { mutateApiJsonMock, ConflictHttpError } = vi.hoisted(() => {
  class ConflictHttpError extends Error {
    payload?: Record<string, unknown>;
    constructor(message: string, payload?: Record<string, unknown>) {
      super(message);
      this.payload = payload;
    }
  }
  return { mutateApiJsonMock: vi.fn(), ConflictHttpError };
});

vi.mock('../../lib/apiClient.ts', () => ({
  mutateApiJson: mutateApiJsonMock,
  fetchApiJson: vi.fn(),
  createIdempotencyKey: () => 'key-1',
  ConflictHttpError,
}));

import { SupportReturnsTab, type SupportOverview } from '../enterprise/SupportReturnsTab.tsx';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const wrap = (node: React.ReactNode) => (
  <I18nContext.Provider value={buildI18nValue('fa', 'toman')}>{node}</I18nContext.Provider>
);

const workspace = {
  parties: [{ id: 'party-1', name: 'فروشگاه بهار' }],
  warehouses: [{ id: 'wh-1', name: 'انبار مرکزی' }],
  products: [{ id: 'product-1', name: 'ماست' }],
} as unknown as WorkspaceSnapshot;

const ret = (over: Partial<SupportOverview['returns'][number]>): SupportOverview['returns'][number] => ({
  id: 'ret-1',
  number: 'RET-1001',
  partyName: 'فروشگاه بهار',
  reason: 'انصراف مشتری',
  status: 'quarantined',
  totalReturnRial: 1_000_000,
  lines: [{ productId: 'product-1', productName: 'ماست', qty: 2, unitPriceRial: 500_000 }],
  createdAtIso: '2026-12-22T08:00:00.000Z',
  ...over,
});

describe('the credit invoice of a warehouse return', () => {
  it('is made from the return itself, once quality control is done', async () => {
    mutateApiJsonMock.mockResolvedValue({ invoice: { number: 'DRAFT-101' } });
    const onSuccess = vi.fn().mockResolvedValue(undefined);
    render(wrap(
      <SupportReturnsTab
        data={{
          tickets: [],
          returns: [
            ret({ creditState: 'open' }),
            ret({ id: 'ret-2', number: 'RET-1002', creditState: 'waiting_qc' }),
            ret({ id: 'ret-3', number: 'RET-1003', creditState: 'credited', creditInvoiceNumber: 'SR-1004' }),
          ],
        }}
        workspace={workspace}
        authToken="t"
        onSuccess={onSuccess}
        onError={vi.fn()}
      />
    ));
    const buttons = screen.getAllByRole('button', { name: 'ساخت فاکتور برگشت' });
    expect(buttons).toHaveLength(1);
    expect(screen.getByText(/منتظر کنترل کیفیت/)).toBeTruthy();
    expect(screen.getByText(/SR-1004/)).toBeTruthy();

    fireEvent.click(buttons[0]);
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(mutateApiJsonMock.mock.calls[0][0]).toMatchObject({
      url: '/api/enterprise/support/returns/ret-1/credit-draft',
      method: 'POST',
    });
    expect(mutateApiJsonMock.mock.calls[0][0].idempotencyKey).toBeTruthy();
  });
});
