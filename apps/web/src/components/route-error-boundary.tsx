import { Component, type ReactNode } from 'react';
import { Outlet, useLocation } from 'react-router-dom';

interface Props {
  children: ReactNode;
  /**
   * When this value changes, a caught error is cleared and the children render
   * again (2026-12-02, F-09). `PageErrorBoundary` passes the URL path, so
   * navigating away from a crashed page shows the next page instead of the
   * same "Something went wrong" panel on every page until a full reload.
   */
  resetKey?: unknown;
}
interface State { hasError: boolean; error?: Error; }

export class RouteErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidUpdate(prevProps: Props) {
    // Clear only a caught error, and only when the key really changed: an
    // unconditional reset would re-render the crashing child on every update and
    // loop. Not `key={pathname}` on the boundary either: that would remount
    // same-component routes (/filters -> /filters/stage/:k) and drop their state.
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: undefined });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex items-center justify-center py-20">
          <div role="alert" className="text-center space-y-3 max-w-md">
            <div className="w-16 h-16 rounded-full bg-red-100 flex items-center justify-center mx-auto">
              <svg className="w-8 h-8 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
              </svg>
            </div>
            <h2 className="text-lg font-semibold text-slate-800">Something went wrong</h2>
            <p className="text-sm text-slate-500">{this.state.error?.message || 'An unexpected error occurred'}</p>
            <div className="flex items-center justify-center gap-2">
              {/* Re-render the page without a reload (2026-12-02): the sidebar
                  stays, and a crash caused by data that has since changed clears. */}
              <button type="button" onClick={() => this.setState({ hasError: false, error: undefined })}
                className="px-4 py-2 border border-slate-200 bg-white text-slate-700 rounded-lg text-sm hover:bg-slate-50">
                Try again
              </button>
              <button type="button" onClick={() => { this.setState({ hasError: false }); window.location.reload(); }}
                className="px-4 py-2 bg-brand-600 text-white rounded-lg text-sm hover:bg-brand-700">
                Reload Page
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

/**
 * The page area's boundary (2026-12-02, F-09). A pathless layout route INSIDE
 * `AppLayout` renders it around the `<Outlet />` (`main.tsx`), so a page that
 * crashes leaves the sidebar and header working, and the error clears as soon
 * as the user goes to another page. It used to wrap the whole `AppLayout` and
 * never reset: after one crash every page showed "Something went wrong", sidebar
 * gone, until a reload. A crash in the layout itself still reaches the app-root
 * `ErrorBoundary`.
 */
export function PageErrorBoundary() {
  const { pathname } = useLocation();
  return (
    <RouteErrorBoundary resetKey={pathname}>
      <Outlet />
    </RouteErrorBoundary>
  );
}
