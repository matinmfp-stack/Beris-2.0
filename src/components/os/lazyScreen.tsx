import { Component, lazy, useEffect, useState, type ComponentProps, type ComponentType, type ElementType, type ErrorInfo, type ReactNode } from 'react';
import { useI18n } from '../../i18n/index.tsx';

/** The code of a page did not arrive. Any other error is a fault of the page itself. */
class ScreenNotFetched extends Error {}

interface BoundaryProps {
  children: ReactNode;
  /** What to do before drawing again. */
  onRetry?: () => void;
  /** For a window over the page: shown in the middle, with a way to close it. */
  dialog?: boolean;
  onClose?: () => void;
}

/**
 * One page fails, the rest of the app stays: the menu, the waiting records and the sign-in are not lost (DSN-06).
 * AppErrorBoundary remains the last line of defence for everything around the pages.
 */
export class ScreenBoundary extends Component<BoundaryProps, { failure: 'none' | 'fetch' | 'draw' }> {
  state: { failure: 'none' | 'fetch' | 'draw' } = { failure: 'none' };

  static getDerivedStateFromError(error: unknown): { failure: 'fetch' | 'draw' } {
    return { failure: error instanceof ScreenNotFetched ? 'fetch' : 'draw' };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Beris: a page failed to open', error, info.componentStack);
  }

  retry = () => {
    this.props.onRetry?.();
    this.setState({ failure: 'none' });
  };

  render(): ReactNode {
    if (this.state.failure === 'none') return this.props.children;
    const card = <ScreenFailure notFetched={this.state.failure === 'fetch'} onRetry={this.retry} onClose={this.props.dialog ? this.props.onClose : undefined} />;
    return this.props.dialog ? <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/40">{card}</div> : card;
  }
}

function ScreenFailure({ notFetched, onRetry, onClose }: { notFetched: boolean; onRetry: () => void; onClose?: () => void }) {
  const { t } = useI18n();
  useEffect(() => {
    if (!notFetched) return;
    window.addEventListener('online', onRetry);
    return () => window.removeEventListener('online', onRetry);
  }, [notFetched, onRetry]);
  return (
    <div role="alert" className="glass-card max-w-md w-full mx-auto my-8 p-6 space-y-4 text-center">
      <h2 className="text-base font-bold text-[var(--text-primary)]">{t('این صفحه باز نشد', 'This page did not open')}</h2>
      <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
        {notFetched
          ? t('اینترنت را بررسی کنید. با وصل شدن، خودش باز می‌شود. بقیهٔ برنامه کار می‌کند.', 'Check the internet connection. The page opens by itself once you are back online; the rest of the app keeps working.')
          : t('هنگام نمایش این صفحه مشکلی پیش آمد. اطلاعات ثبت‌شده سر جایش است و بقیهٔ برنامه کار می‌کند.', 'Something went wrong while showing this page. What was recorded is safe, and the rest of the app keeps working.')}
      </p>
      <div className="flex justify-center gap-2">
        <button type="button" onClick={onRetry} className="min-h-[44px] px-6 rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer">
          {t('دوباره باز کن', 'Try again')}
        </button>
        {onClose && (
          <button type="button" onClick={onClose} className="min-h-[44px] px-5 rounded-full bg-[var(--bg-canvas)] text-[var(--text-primary)] text-sm font-medium cursor-pointer">
            {t('بستن', 'Close')}
          </button>
        )}
      </div>
    </div>
  );
}

const loaders = new Set<() => Promise<unknown>>();

/**
 * React.lazy remembers a failure for good. This keeps the page's own boundary beside it and starts a new fetch on
 * another try, so a page that was asked for without the internet opens when it is back. The bound on T is React.lazy's own.
 */
export function lazyScreen<T extends ComponentType<any>>(load: () => Promise<{ default: T }>, options: { dialog?: boolean } = {}): ComponentType<ComponentProps<T>> {
  let arriving: Promise<{ default: T }> | null = null;
  const fetchOnce = () => {
    arriving ??= load().catch((error: unknown) => {
      arriving = null;
      throw new ScreenNotFetched(error instanceof Error ? error.message : String(error));
    });
    return arriving;
  };
  loaders.add(fetchOnce);
  let View: ElementType = lazy(fetchOnce);
  return function LazyScreen(props: ComponentProps<T>) {
    const [, drawAgain] = useState(0);
    const Shown = View;
    return (
      <ScreenBoundary
        dialog={options.dialog}
        onClose={(props as { onClose?: () => void }).onClose}
        onRetry={() => {
          View = lazy(fetchOnce);
          drawAgain((n) => n + 1);
        }}
      >
        <Shown {...props} />
      </ScreenBoundary>
    );
  };
}

/** Fetches the pages one after another, so that they open later without the internet. One that fails is left for when it is opened. */
export async function loadScreensAhead(): Promise<void> {
  for (const fetchPage of loaders) {
    if (!navigator.onLine) return;
    await fetchPage().catch(() => undefined);
  }
}
