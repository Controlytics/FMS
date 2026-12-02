/**
 * F-09 (2026-12-02): the page error boundary resets on navigation and sits
 * INSIDE the layout.
 *
 * It wrapped the whole AppLayout (sidebar included) and never reset, so after
 * one page crashed every page showed "Something went wrong", sidebar gone,
 * until a full reload (report D7, verified in a browser).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MemoryRouter, Routes, Route, Outlet, Link } from 'react-router-dom';
import { RouteErrorBoundary, PageErrorBoundary } from '../route-error-boundary';

function Boom({ message = 'page exploded' }: { message?: string }): React.ReactElement {
  throw new Error(message);
}
function MaybeBoom({ crash }: { crash: boolean }) {
  if (crash) throw new Error('crashed');
  return <p>page body</p>;
}

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => { consoleError = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { consoleError.mockRestore(); });

describe('RouteErrorBoundary resetKey', () => {
  it('clears a caught error when the key changes', () => {
    const { rerender } = render(<RouteErrorBoundary resetKey="/a"><MaybeBoom crash /></RouteErrorBoundary>);
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    rerender(<RouteErrorBoundary resetKey="/b"><MaybeBoom crash={false} /></RouteErrorBoundary>);
    expect(screen.getByText('page body')).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong')).toBeNull();
  });

  it('keeps the error while the key stays the same (no reset loop)', () => {
    const { rerender } = render(<RouteErrorBoundary resetKey="/a"><MaybeBoom crash /></RouteErrorBoundary>);
    rerender(<RouteErrorBoundary resetKey="/a"><MaybeBoom crash={false} /></RouteErrorBoundary>);
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
  });

  it('"Try again" re-renders the page without a reload', () => {
    let crash = true;
    function Flaky() { return <MaybeBoom crash={crash} />; }
    render(<RouteErrorBoundary resetKey="/a"><Flaky /></RouteErrorBoundary>);
    expect(screen.getByText('crashed')).toBeInTheDocument();
    crash = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('page body')).toBeInTheDocument();
  });

  it('a key change with nothing caught does nothing', () => {
    const { rerender } = render(<RouteErrorBoundary resetKey="/a"><MaybeBoom crash={false} /></RouteErrorBoundary>);
    rerender(<RouteErrorBoundary resetKey="/b"><MaybeBoom crash={false} /></RouteErrorBoundary>);
    expect(screen.getByText('page body')).toBeInTheDocument();
  });
});

describe('PageErrorBoundary inside a layout route', () => {
  function Layout() {
    return (
      <div>
        <nav aria-label="Sidebar"><Link to="/ok">Go to the good page</Link><Link to="/boom">Go to the bad page</Link></nav>
        <main><Outlet /></main>
      </div>
    );
  }
  const tree = (start: string) => (
    <MemoryRouter initialEntries={[start]}>
      <Routes>
        <Route element={<Layout />}>
          <Route element={<PageErrorBoundary />}>
            <Route path="/boom" element={<Boom />} />
            <Route path="/ok" element={<p>good page</p>} />
          </Route>
        </Route>
      </Routes>
    </MemoryRouter>
  );

  it('a crashed page keeps the sidebar, and navigating away shows the next page', () => {
    render(tree('/boom'));
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    expect(screen.getByText('page exploded')).toBeInTheDocument();
    // the layout survived: its navigation is still there and works
    const sidebar = screen.getByRole('navigation', { name: 'Sidebar' });
    fireEvent.click(screen.getByRole('link', { name: 'Go to the good page' }));
    expect(screen.getByText('good page')).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong')).toBeNull();
    expect(sidebar).toBeInTheDocument();
    // and back to the bad page: caught again, still inside the layout
    fireEvent.click(screen.getByRole('link', { name: 'Go to the bad page' }));
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Sidebar' })).toBeInTheDocument();
  });
});

describe('main.tsx places the boundary inside AppLayout', () => {
  const main = readFileSync(resolve(__dirname, '../../main.tsx'), 'utf8');

  it('AppLayout is no longer wrapped by the boundary', () => {
    expect(main).not.toMatch(/<RouteErrorBoundary>\s*<AppLayout/);
  });

  it('the protected routes sit under AppLayout -> PageErrorBoundary', () => {
    expect(main).toMatch(/<Route element=\{<AppLayout \/>\}>\s*<Route element=\{<PageErrorBoundary \/>\}>\s*<Route path="\/" element=\{<DashboardPage \/>\} \/>/);
  });
});
