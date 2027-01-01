// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';
import { formatToman } from '../../engine/money.ts';
import { useI18n } from '../../i18n/index.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', () => ({
  OsShellLayout: function Shell() {
    const { formatMoney } = useI18n();
    return <output>{formatMoney(1_250_000)}</output>;
  },
}));
import App from '../../App.tsx';
import { SettingsView } from '../SettingsView.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const inRial = () => {
  const snapshot = appSnapshot();
  return { ...snapshot, business: { ...snapshot.business, settings: { ...snapshot.business.settings, currencyDisplay: 'rial' } } };
};

describe('DSN-02, FIN-10: toman and rial never stand next to each other', () => {
  it('a business that once chose rial reads every amount in toman, as the forms and most pages write it', async () => {
    stubAppServer(inRial());
    render(<App />);
    expect((await screen.findByRole('status', {}, { timeout: 15000 })).textContent).toBe(formatToman(1_250_000));
  }, 20000);

  it('the settings say which unit is shown and do not offer one that most pages ignore', () => {
    const onUpdateSettings = vi.fn();
    render(
      <SettingsView
        {...({
          workspace: inRial(), currentRole: 'owner', aiProviderMode: 'beris', authToken: null, darkMode: false, simulateOffline: false,
          onUpdateSettings, onToggleDarkMode: vi.fn(), onChangeAiProvider: vi.fn(), onToggleSimulateOffline: vi.fn(),
        } as unknown as Parameters<typeof SettingsView>[0])}
      />
    );
    expect(screen.getByText(/همهٔ مبلغ‌ها به تومان/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'ریال' })).toBeNull();
  });
});
