// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Product } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { buildI18nValue, I18nContext } from '../../i18n/index.tsx';
import { AnalyticsCenterView } from '../AnalyticsCenterView.tsx';
import { appSnapshot } from './appTestKit.tsx';

afterEach(cleanup);

const products = Array.from({ length: 3000 }, (_, i) => ({
  id: `prd_${i + 1}`, businessId: 'b', sku: `S${i + 1}`, name: `کالا ${i + 1}`, unit: 'عدد', category: 'عمومی',
  // Only the last one has run out.
  unitPriceRial: 1000, costPriceRial: 500, stockQty: i === 2999 ? 0 : 30, minStockThreshold: 1,
})) as Product[];

it('opens the overview of thousands of goods on one screenful, those to order first', () => {
  render(
    <I18nContext.Provider value={buildI18nValue('fa')}>
      <AnalyticsCenterView
        workspace={appSnapshot({ products }) as unknown as WorkspaceSnapshot}
        token="t"
        activeSubTab="overview"
        onChangeSubTab={vi.fn()}
        fullBackup
        onDownloadBackup={vi.fn()}
        onInspectTrace={vi.fn()}
        onRefreshWorkspace={vi.fn().mockResolvedValue(undefined)}
      />
    </I18nContext.Provider>
  );
  const names = () => within(screen.getByRole('table')).getAllByRole('row').slice(1).map((row) => row.firstElementChild!.textContent);
  expect(names()).toEqual(['کالا 3000', 'کالا 1', 'کالا 2', 'کالا 3', 'کالا 4', 'کالا 5', 'کالا 6', 'کالا 7']);
  fireEvent.click(screen.getByRole('button', { name: 'بعدی' }));
  expect(names()[0]).toBe('کالا 8');
  expect(screen.getByText('۹ تا ۱۶ از ۳۰۰۰')).toBeTruthy();
});
