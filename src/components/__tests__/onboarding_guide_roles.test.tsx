// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OnboardingGuideCard, useOnboardingGuideOpen } from '../experience/OnboardingGuideCard.tsx';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const step = { id: 'activity_type', titleFa: 'صنف و قابلیت‌ها', titleEn: 'Trade', descriptionFa: 'x', descriptionEn: 'x', completed: false, skipped: false, autoDetected: false, optional: false, actionKind: 'settings' };
function Page({ token }: { token: string }) {
  const open = useOnboardingGuideOpen(token);
  return (
    <>
      <output>{open ? 'open' : 'closed'}</output>
      <OnboardingGuideCard authToken={token} onTriggerAction={vi.fn()} onOpenQuickScan={vi.fn()} onOpenImportExcel={vi.fn()} onOpenNewSale={vi.fn()} />
    </>
  );
}
async function show(canEdit: boolean) {
  const fetched = vi.fn(async () => new Response(
    JSON.stringify({ steps: [step], completedCount: 0, totalCount: 1, requiredCount: 1, progressPct: 0, isComplete: false, dismissed: false, activeStepId: step.id, canEdit }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  ));
  vi.stubGlobal('fetch', fetched);
  render(<Page token={`t_${canEdit}`} />);
  await waitFor(() => expect(fetched).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 30));
}

describe('SHL-16: the setup guide is for those who set the business up', () => {
  it('is not shown to somebody whose settings would be refused', async () => {
    await show(false);
    expect(screen.queryByText('صنف و قابلیت‌ها')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('closed');
  });
  it('is shown to the owner and the accountant', async () => {
    await show(true);
    expect(screen.getAllByText('صنف و قابلیت‌ها').length).toBeGreaterThan(0);
    expect(screen.getByRole('status').textContent).toBe('open');
  });
});
