// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';

const { send } = vi.hoisted(() => ({ send: vi.fn().mockResolvedValue({}) }));
vi.mock('../../lib/apiClient.ts', () => ({ mutateApiJson: send, fetchApiJson: vi.fn(), createIdempotencyKey: () => 'k', ConflictHttpError: class extends Error {} }));
import { SupportReturnsTab } from '../enterprise/SupportReturnsTab.tsx';

afterEach(() => { cleanup(); send.mockClear(); });

const workspace = {
  parties: [{ id: 'sup', name: 'پخش نمونه', type: 'supplier' }, { id: 'cus', name: 'کلینیک نمونه', type: 'customer' }],
  warehouses: [{ id: 'w1', name: 'انبار یک' }, { id: 'w2', name: 'انبار دو' }],
  products: [{ id: 'a', name: 'برنج' }, { id: 'b', name: 'شکر' }],
} as unknown as WorkspaceSnapshot;
const show = () => {
  const onError = vi.fn();
  render(<SupportReturnsTab data={{ tickets: [], returns: [] }} workspace={workspace} authToken="t" onSuccess={vi.fn(async () => {})} onError={onError} />);
  return onError;
};
const choose = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('SAL-31: a ticket and a return are for whom was chosen', () => {
  it('a ticket without a party is written down without one', async () => {
    show();
    fireEvent.change(screen.getByPlaceholderText('موضوع شکایت یا درخواست'), { target: { value: 'تأخیر' } });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت تیکت' }));
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls[0][0].body.partyId).toBeNull();
  });

  it('a return asks for the customer, the warehouse and the goods', async () => {
    const onError = show();
    fireEvent.click(screen.getByRole('button', { name: 'ثبت مرجوعی در قرنطینه' }));
    expect(onError).toHaveBeenCalledWith('مشتری، انبار و کالا الزامی است.');
    expect(send).not.toHaveBeenCalled();
    // A supplier returns nothing to us.
    expect((screen.getByLabelText('مشتری مرجوعی') as HTMLSelectElement).textContent).not.toContain('پخش نمونه');
    choose('مشتری مرجوعی', 'cus');
    choose('انبار مرجوعی', 'w2');
    choose('کالای مرجوعی', 'b');
    fireEvent.click(screen.getByRole('button', { name: 'ثبت مرجوعی در قرنطینه' }));
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls[0][0].body).toMatchObject({ partyId: 'cus', warehouseId: 'w2', lines: [{ productId: 'b', qty: 1 }] });
  });
});
