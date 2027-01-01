// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { NoWarehouseNotice } from '../NoWarehouseNotice.tsx';

afterEach(cleanup);
const show = (role: string, warehouses: object[], activeRoles = [role]) =>
  render(<NoWarehouseNotice workspace={{ warehouses, authContext: { effectiveRoleId: role, activeRoles, isOwnerOrAdmin: role === 'admin' } } as unknown as WorkspaceSnapshot} />);

describe('STK-34: somebody without a warehouse is told why the pages are empty', () => {
  it.each(['sales', 'warehouse', 'buyer'])('tells a %s, and who can put it right', (role) => {
    show(role, []);
    expect(screen.getByRole('status').textContent).toMatch(/هنوز انباری برای شما تعیین نشده است.*مالک کسب‌وکار/);
  });
  it('is silent once there is one, and for roles that do not work in a warehouse', () => {
    show('sales', [{ id: 'wh_a' }]);
    show('admin', []);
    show('accountant', []);
    show('hr', []);
    show('sales', [], ['sales', 'accountant']);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
