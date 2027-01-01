// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', async () => ({ OsShellLayout: (await import('./appTestKit.tsx')).ShellStub }));
vi.mock('../simple/SimpleExperience.tsx', () => ({ SimpleExperience: (props: { children?: ReactNode }) => props.children }));
vi.mock('../TodayPulseView.tsx', () => ({
  TodayPulseView: (props: { onOpenPriceReviews?: () => void }) => <button type="button" onClick={props.onOpenPriceReviews}>desk: prices</button>,
}));

import App from '../../App.tsx';

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

const rice = { id: 'p1', businessId: 'biz_1', sku: 'K-1', name: 'برنج طارم', unit: 'کیسه', unitPriceRial: 17_000_000, costPriceRial: 15_900_000, stockQty: 40, minStockThreshold: 0 };
const review = { id: 'prv_1', productId: 'p1', invoiceId: 'inv_9', invoiceNumber: 'PUR-1009', costBeforeRial: 15_000_000, boughtAtRial: 16_500_000, createdAtIso: '2026-12-22T08:00:00.000Z' };

describe('sale prices after a dearer purchase, in the app', () => {
  it('opens from the desk with the offer written, and sends what the person confirmed', async () => {
    const sent: Array<{ url: string; body: unknown }> = [];
    stubAppServer(appSnapshot({ products: [rice], priceReviews: [review] }), (url, init) => {
      if (url !== '/api/products/prices') return undefined;
      sent.push({ url, body: JSON.parse(String(init?.body)) });
      return { ok: true, changed: 1, kept: 0 };
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'desk: prices' }));
    const sheet = await screen.findByRole('dialog');
    expect(sheet.textContent).toContain('برنج طارم');
    expect((screen.getByLabelText('قیمت فروش برنج طارم (تومان)') as HTMLInputElement).value).toBe('۱٬۸۷۰٬۰۰۰');
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'ثبت قیمت ۱ کالا' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ changes: [{ productId: 'p1', unitPriceRial: 18_700_000 }], kept: [] });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('draws nothing when no price is left to look at', async () => {
    stubAppServer(appSnapshot({ products: [rice], priceReviews: [] }));
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'desk: prices' }));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
