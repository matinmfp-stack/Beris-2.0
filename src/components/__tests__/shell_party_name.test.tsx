// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { WorkspaceProvider } from '../../contexts/WorkspaceContext.tsx';
import { OsShellLayout } from '../OsShellLayout.tsx';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function shell(navLabelsFa?: Record<string, string>) {
  render(
    <WorkspaceProvider
      activeUser={{ id: 'u1', name: 'کاربر', role: 'owner' }}
      activeRoleId="admin"
      canSwitchDemoRole={false}
      activeOrganization={{ id: 'b', name: 'بریس', demoUnlocked: false }}
      warehouses={[]}
      enabledModules={[]}
    >
      <OsShellLayout
        activePillar="business_space"
        activeSubTarget="parties"
        onSelectPillar={() => {}}
        businessName="بریس"
        businesses={[]}
        activeBusinessId="b"
        onSwitchBusiness={() => {}}
        userName="کاربر"
        activeRoleId="admin"
        onSwitchRole={() => {}}
        shiftLabelFa=""
        isInShift
        isOffline={false}
        pendingQueueCount={0}
        workflowBadgeCount={0}
        financeBadgeCount={0}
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
        navLabelsFa={navLabelsFa}
      >
        <div />
      </OsShellLayout>
    </WorkspaceProvider>
  );
}

describe('the name of a page in the menu', () => {
  it('is the one the app gives it for this person, in the menu and above the page', () => {
    shell({ biz_parties: 'تأمین‌کنندگان' });
    expect(screen.getAllByRole('button', { name: /^تأمین‌کنندگان/ }).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain('مشتریان و تأمین‌کنندگان');
  });

  it('is the one of the registry when nothing else is said', () => {
    shell();
    expect(screen.getAllByRole('button', { name: /^مشتریان و تأمین‌کنندگان/ }).length).toBeGreaterThan(0);
  });
});
