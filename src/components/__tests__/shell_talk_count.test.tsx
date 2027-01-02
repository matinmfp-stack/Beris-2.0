// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { WorkspaceProvider } from '../../contexts/WorkspaceContext.tsx';
import { getMobileTabsForRole, OsShellLayout } from '../OsShellLayout.tsx';

afterEach(cleanup);

describe('the phone bar and what is said in my groups', () => {
  const groupsTab = (tabs: ReturnType<typeof getMobileTabsForRole>) => tabs.filter((t) => t.pillar === 'work_center' && t.subTarget === 'pods');

  it('adds the new messages to the tab that already leads to the groups', () => {
    for (const role of ['buyer', 'warehouse', 'hr'] as const) {
      const tabs = getMobileTabsForRole(role, 2, 0, false, { groups: 1, unread: 3 });
      expect(tabs).toHaveLength(4);
      expect(groupsTab(tabs).map((t) => t.badge)).toEqual([5]);
    }
  });

  it('gives somebody whose bar has no way to the groups a tab for them, once they are in one', () => {
    for (const role of ['admin', 'sales', 'accountant'] as const) {
      const tabs = getMobileTabsForRole(role, 2, 0, false, { groups: 2, unread: 3 });
      expect(tabs).toHaveLength(5);
      expect(tabs[4]).toMatchObject({ id: 'groups', label: 'گروه‌ها', pillar: 'work_center', subTarget: 'pods', badge: 3 });
      // What waits for approval is still counted on its own tab, alone.
      expect(tabs.find((t) => t.subTarget === 'approvals')?.badge).toBe(2);
    }
  });

  it('adds nothing for somebody who is in no group', () => {
    for (const role of ['admin', 'sales', 'accountant', 'buyer'] as const) {
      expect(getMobileTabsForRole(role, 2, 0, false, { groups: 0, unread: 0 })).toHaveLength(4);
      expect(getMobileTabsForRole(role, 2, 0, false)).toHaveLength(4);
    }
  });
});

describe('the menu and what is said in my groups', () => {
  const shell = (talk: { unread: number; groups: number }) => (
    <WorkspaceProvider
      activeUser={{ id: 'u1', name: 'علی رضایی', role: 'owner' }}
      activeRoleId="admin"
      canSwitchDemoRole={false}
      activeOrganization={{ id: 'biz_test', name: 'بازرگانی تست', demoUnlocked: false }}
      warehouses={[]}
      enabledModules={[]}
    >
      <OsShellLayout
        activePillar="work_center"
        activeSubTarget="approvals"
        onSelectPillar={() => {}}
        businessName="بازرگانی تست"
        businesses={[]}
        activeBusinessId="biz_test"
        onSwitchBusiness={() => {}}
        userName="علی رضایی"
        activeRoleId="admin"
        onSwitchRole={() => {}}
        shiftLabelFa="شیفت مجاز"
        isInShift={true}
        isOffline={false}
        pendingQueueCount={0}
        workflowBadgeCount={0}
        approvalBadgeCount={2}
        financeBadgeCount={0}
        talkBadgeCount={talk.unread}
        talkGroupCount={talk.groups}
        darkMode={false}
        onToggleDarkMode={() => {}}
        commandInput=""
        onCommandInputChange={() => {}}
        onSubmitCommand={() => {}}
        commandBusy={false}
        isRecordingVoice={false}
        onToggleVoice={() => {}}
        onTriggerScanCamera={() => {}}
        onOpenCommandPalette={() => {}}
        onOpenQuickAdd={() => {}}
        primaryActionLabel="ایجاد جدید"
      >
        <div>محتوای صفحه</div>
      </OsShellLayout>
    </WorkspaceProvider>
  );
  const sideItem = (name: RegExp) => screen.getAllByRole('button', { name }).find((b) => b.closest('aside')) as HTMLElement;

  it('counts the new messages beside «گروه‌ها», and with the approvals on the work centre', () => {
    window.localStorage.clear();
    render(shell({ unread: 4, groups: 2 }));
    expect(sideItem(/^گروه‌ها/).textContent).toContain('۴');
    expect(sideItem(/^صندوق تأییدها/).textContent).toContain('۲');
    expect(sideItem(/^مرکز کار/).textContent).toContain('۶');
    const bar = screen.getByRole('navigation', { name: 'ناوبری پایین موبایل' });
    expect(within(bar).getAllByRole('button')).toHaveLength(5);
    expect(within(bar).getByRole('button', { name: /گروه‌ها/ }).textContent).toContain('۴');
    expect(bar.className).toContain('grid-cols-5');
  });

  it('cuts a long count on the phone bar, where there is little room', () => {
    window.localStorage.clear();
    render(shell({ unread: 240, groups: 2 }));
    const bar = screen.getByRole('navigation', { name: 'ناوبری پایین موبایل' });
    const tab = within(bar).getByRole('button', { name: /گروه‌ها/ });
    expect(tab.textContent).toContain('۹۹+');
    expect(tab.textContent).not.toContain('۲۴۰');
  });

  it('shows no count and no extra tab when nothing is new and I am in no group', () => {
    window.localStorage.clear();
    render(shell({ unread: 0, groups: 0 }));
    expect(sideItem(/^گروه‌ها/).textContent).not.toMatch(/[۰-۹]/);
    expect(sideItem(/^مرکز کار/).textContent).toContain('۲');
    const bar = screen.getByRole('navigation', { name: 'ناوبری پایین موبایل' });
    expect(within(bar).getAllByRole('button')).toHaveLength(4);
    expect(bar.className).toContain('grid-cols-4');
  });
});
