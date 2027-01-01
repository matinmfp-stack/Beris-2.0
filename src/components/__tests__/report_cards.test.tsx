// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AccountCode, JournalEntry } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { ReportsView } from '../InvoicesAndInventoryView.tsx';

afterEach(cleanup);

const entry = (id: string, debit: AccountCode, credit: AccountCode, amountRial: number) =>
  ({
    id, businessId: 'b', dateIso: '2026-12-01', description: '', referenceType: 'manual', referenceId: id, createdBy: 'u', createdAt: '',
    lines: [
      { accountCode: debit, accountName: '', debitRial: amountRial, creditRial: 0 },
      { accountCode: credit, accountName: '', debitRial: 0, creditRial: amountRial },
    ],
  }) as JournalEntry;

it('WRK-46: what stands between sales and profit is what the card beside them says', () => {
  const workspace = {
    business: { id: 'b', name: 'نمونه', settings: {} }, invoices: [], checks: [], parties: [], products: [], expenses: [], warehouses: [], batches: [],
    journalEntries: [
      entry('bought', '1200', '2100', 820_000_000),
      entry('sold', '1100', '4100', 500_000_000),
      entry('cost', '5200', '1200', 300_000_000),
      entry('rent', '6100', '1020', 80_000_000),
      entry('missing', '5300', '1200', 20_000_000),
    ],
  } as unknown as WorkspaceSnapshot;
  render(<ReportsView {...({ workspace, onInspectTrace: vi.fn(), onDownloadBackup: vi.fn(), fullBackup: false } as unknown as Parameters<typeof ReportsView>[0])} />);
  const card = screen.getByText('بهای کالای فروش‌رفته و هزینه‌ها').parentElement;
  expect(card?.textContent).toContain('۴۰٬۰۰۰٬۰۰۰ تومان');
  expect(screen.getByText('سود (زیان) عملیاتی').closest('.soft-card')?.textContent).toContain('۱۰٬۰۰۰٬۰۰۰ تومان');
});
