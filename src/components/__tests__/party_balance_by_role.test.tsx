// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computePartyBalances } from '../../engine/accounting.ts';
import type { JournalEntry, Party } from '../../engine/types.ts';
import { PartiesView } from '../PartiesView.tsx';

afterEach(cleanup);

const party = (id: string, name: string, type: Party['type'] = 'customer') =>
  ({ id, businessId: 'b', name, type, phone: '0912', creditLimitRial: 90_000_000, createdAt: '2026-01-01' }) as Party;
const owed = (partyId: string, amountRial: number): JournalEntry =>
  ({
    id: `j_${partyId}`, businessId: 'b', dateIso: '2026-01-01', description: '', referenceType: 'invoice', referenceId: 'inv',
    lines: [{ accountCode: '1100', accountName: '', debitRial: amountRial, creditRial: 0, partyId }],
  }) as unknown as JournalEntry;

function show(parties: Party[], over: Record<string, unknown>) {
  render(
    <PartiesView
      {...({
        parties, invoices: [], checks: [], journalEntries: [], messages: [], paymentPromises: [], products: [], productSuppliers: [], partyActivities: [],
        searchQuery: '', onInspectTrace: vi.fn(), onOpenNewParty: vi.fn(), onOpenSettlement: vi.fn(), onSendMessage: vi.fn(), ...over,
      } as unknown as Parameters<typeof PartiesView>[0])}
    />
  );
}

describe('SAL-01: what a person is told about a balance', () => {
  it('uses the balance the server worked out when the journal is not theirs to see', () => {
    const parties = [party('p1', 'کلینیک')];
    show(parties, { partyBalances: computePartyBalances(parties, [], [], [owed('p1', 25_000_000)], '2026-02-01') });
    expect(screen.getAllByText('بدهکار به شما').length).toBeGreaterThan(0);
    expect(screen.queryByText('تسویه')).toBeNull();
    // The page of the party says the same as its row.
    fireEvent.click(screen.getByRole('button', { name: 'کلینیک' }));
    expect(within(screen.getByRole('region', { name: 'کلینیک' })).getByText('بدهکار به شما')).toBeTruthy();
    expect(screen.queryByText('تسویه')).toBeNull();
  });

  it('says a balance is not shown instead of calling the account settled', () => {
    // One who has suppliers only is on their list without choosing it.
    show([party('p1', 'پخش البرز', 'supplier')], { partyBalances: [] });
    fireEvent.click(screen.getByRole('button', { name: 'پخش البرز' }));
    expect(within(screen.getByRole('region', { name: 'پخش البرز' })).getByText('مانده برای نقش شما نمایش داده نمی‌شود')).toBeTruthy();
    expect(screen.queryByText('تسویه')).toBeNull();
    expect(screen.queryByText(/امتیاز ریسک/)).toBeNull();
    expect(screen.queryByText(/باقی‌مانده:/)).toBeNull();
    expect(document.body.textContent).not.toContain('۰ تومان');
  });
});
