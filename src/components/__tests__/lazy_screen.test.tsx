// @vitest-environment jsdom
import { Suspense, type ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { lazyScreen, loadScreensAhead, ScreenBoundary } from '../os/lazyScreen.tsx';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Loaded = { default: ComponentType<{ name?: string; onClose?: () => void }> };
const page: Loaded = { default: ({ name }) => <p>صفحهٔ {name ?? 'چک‌ها'}</p> };
const offline = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/internal.js'));
const shown = (node: React.ReactNode) => render(<><nav>منو</nav><Suspense fallback={<p>در حال باز شدن</p>}>{node}</Suspense></>);

describe('DSN-06: a page that cannot be fetched does not take the app down', () => {
  it('keeps the menu, says what happened without the technical text, and opens on another try', async () => {
    const load = vi.fn<() => Promise<Loaded>>().mockImplementationOnce(offline).mockResolvedValue(page);
    const Checks = lazyScreen(load);
    shown(<Checks name="چک" />);
    const alert = await screen.findByRole('alert');
    expect(screen.getByText('منو')).toBeTruthy();
    expect(alert.textContent).toContain('این صفحه باز نشد');
    expect(alert.textContent).toContain('اینترنت');
    expect(alert.textContent).not.toContain('internal.js');
    fireEvent.click(screen.getByRole('button', { name: 'دوباره باز کن' }));
    expect(await screen.findByText('صفحهٔ چک')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('opens by itself when the internet is back', async () => {
    const load = vi.fn<() => Promise<Loaded>>().mockImplementationOnce(offline).mockResolvedValue(page);
    const Checks = lazyScreen(load);
    shown(<Checks />);
    await screen.findByRole('alert');
    act(() => void window.dispatchEvent(new Event('online')));
    expect(await screen.findByText('صفحهٔ چک‌ها')).toBeTruthy();
  });

  it('a window that cannot be fetched can be closed', async () => {
    const onClose = vi.fn();
    const Form = lazyScreen<Loaded['default']>(offline, { dialog: true });
    shown(<Form onClose={onClose} />);
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'بستن' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a page that fails while drawing leaves the rest working, and is not blamed on the internet', async () => {
    let broken = true;
    const Page = () => {
      if (broken) throw new Error('internal_detail');
      return <p>سالم</p>;
    };
    shown(<ScreenBoundary><Page /></ScreenBoundary>);
    const alert = screen.getByRole('alert');
    expect(screen.getByText('منو')).toBeTruthy();
    expect(alert.textContent).not.toContain('internal_detail');
    expect(alert.textContent).not.toContain('اینترنت');
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'دوباره باز کن' }));
    expect(screen.getByText('سالم')).toBeTruthy();
  });

  it('pages are fetched ahead while online, so they open later without the internet', async () => {
    const load = vi.fn<() => Promise<Loaded>>().mockResolvedValueOnce(page).mockImplementation(offline);
    const Checks = lazyScreen(load);
    await loadScreensAhead();
    expect(load).toHaveBeenCalledTimes(1);
    shown(<Checks />);
    expect(await screen.findByText('صفحهٔ چک‌ها')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
  });
});
