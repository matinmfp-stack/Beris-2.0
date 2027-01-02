// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', async () => ({ OsShellLayout: (await import('./appTestKit.tsx')).ShellStub }));
vi.mock('../simple/SimpleExperience.tsx', () => ({ SimpleExperience: (props: { children?: ReactNode }) => props.children }));
vi.mock('../TodayPulseView.tsx', () => ({
  TodayPulseView: (props: { onOpenStockCounts?: () => void }) => <button type="button" onClick={props.onOpenStockCounts}>desk: counts</button>,
}));

import App from '../../App.tsx';

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

const rice = { id: 'p1', businessId: 'biz_1', sku: 'K-1', name: 'برنج طارم', unit: 'کیسه', unitPriceRial: 17_000_000, costPriceRial: 15_000_000, stockQty: 40, minStockThreshold: 0 };
const waiting = {
  id: 'scr_1', warehouseId: 'wh_1', warehouseName: 'انبار مرکزی', countedBy: 'usr_k', countedByName: 'رضا انباردار', notes: '', createdAt: new Date().toISOString(),
  status: 'waiting', mine: false, mayDecide: true,
  rows: [{ productId: 'p1', name: 'برنج طارم', unit: 'کیسه', bookQty: 40, countedQty: 38, countedAt: new Date().toISOString() }],
};

describe('a stock count that waits for the owner, in the app', () => {
  it('opens from the desk on the count itself, and the answer goes to the server and brings the new stock', async () => {
    const sent: string[] = [];
    let loads = 0;
    // The owner: may post a count and sees what goods cost.
    const authContext = {
      active: true, businessId: 'biz_1', userId: 'usr_1', isOwnerOrAdmin: true, roles: ['admin'],
      permissions: ['inventory.adjustment.create', 'inventory.adjustment.approve'],
      scopes: { warehouseScope: 'all', allowedWarehouseIds: [], customerScope: 'all', costPriceAllowed: true },
      limits: {},
    };
    stubAppServer(appSnapshot({ products: [rice], stockCounts: [waiting], authContext }), (url, init) => {
      if (url.startsWith('/api/workspace')) loads += 1;
      if (!url.startsWith('/api/inventory/stock-counts/')) return undefined;
      sent.push(`${init?.method} ${url}`);
      return { ok: true, updatedItems: [] };
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'desk: counts' }));
    const card = await screen.findByRole('region', { name: 'شمارش‌های منتظر تأیید شما' }, { timeout: 5000 });
    fireEvent.click(within(card).getByRole('button', { name: 'بازبینی شمارش انبار مرکزی، رضا انباردار' }));
    const sheet = await screen.findByRole('dialog', { name: 'شمارش انبار مرکزی' });
    expect(sheet.textContent).toContain('در برنامه ۴۰، شمرده ۳۸');
    expect(sheet.textContent).toContain('ارزش کسری ۳٬۰۰۰٬۰۰۰ تومان به بهای خرید.');
    expect(sent).toEqual([]);
    const before = loads;
    fireEvent.click(within(sheet).getByRole('button', { name: 'تأیید و ثبت شمارش' }));
    await waitFor(() => expect(sent).toEqual(['POST /api/inventory/stock-counts/scr_1/post']));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(loads).toBeGreaterThan(before));
  });
});
