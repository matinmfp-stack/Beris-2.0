// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', () => ({
  OsShellLayout: (props: { onCreateAction: (kind: 'sale') => void; liveActivity?: { text: string } | null; children?: ReactNode }) => (
    <div>
      <button type="button" onClick={() => props.onCreateAction('sale')}>new sale</button>
      <output>{props.liveActivity?.text}</output>
      {props.children}
    </div>
  ),
}));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));

import App from '../../App.tsx';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('tells the person that the invoice they left is kept, and has it ready when they come back', async () => {
  stubAppServer(
    appSnapshot({
      authContext: { userId: 'usr_1', businessId: 'biz_1', permissions: ['sales.invoice.confirm'], scopes: { costPriceAllowed: true } },
      parties: [{ id: 'p_1', businessId: 'biz_1', name: 'امید', type: 'customer' }],
      products: [{ id: 'prd_1', businessId: 'biz_1', sku: 'S1', name: 'چای', unit: 'بسته', unitPriceRial: 1_000_000, costPriceRial: 1000, stockQty: 100, minStockThreshold: 0 }],
    })
  );
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'new sale' }));
  const find = await screen.findByRole('combobox', { name: 'جست‌وجوی کالا' });
  fireEvent.change(find, { target: { value: 'چای' } });
  fireEvent.keyDown(find, { key: 'Enter' });
  await screen.findByRole('group', { name: 'ردیف ۱: چای' });
  fireEvent.click(screen.getByRole('button', { name: 'بستن' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.queryByRole('group', { name: 'ردیف ۱: چای' })).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('نیمه‌کاره نگه داشته شد');

  fireEvent.click(screen.getByRole('button', { name: 'new sale' }));
  const kept = await screen.findByRole('region', { name: 'فاکتورهای نیمه‌کارهٔ من' });
  fireEvent.click(within(kept).getByRole('button', { name: /^ادامهٔ فاکتور نیمه‌کارهٔ/ }));
  expect(screen.getByRole('group', { name: 'ردیف ۱: چای' })).toBeTruthy();
}, 30000);
