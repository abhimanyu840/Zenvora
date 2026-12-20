import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SavedViewItem } from '../api/savedViewsApi';
import { AppShell } from '../layout/AppShell';
import { setAuthSession, setSignInModalOpen, signOut } from '../store/authSlice';
import { createAppStore } from '../store/store';
import { routeFromHash, setWallboardActive } from '../store/uiShellSlice';

vi.mock('../router/AppRouter', () => ({
  AppRouter: () => <div data-testid="mock-router-outlet" />,
}));

const PINNED_VIEWS_FIXTURE: SavedViewItem[] = [
  {
    id: 'sv-servers-crit',
    scope: 'servers',
    name: 'Critical prod servers',
    filters: { status: 'critical', group: 'prod' },
    pinned_nav: true,
    pinned_home: false,
    visibility: 'workspace',
  },
  {
    id: 'sv-logs-errors',
    scope: 'logs',
    name: 'Error logs 6h',
    filters: { severity: ['error', 'fatal'], window: '6h' },
    pinned_nav: true,
    pinned_home: true,
    visibility: 'private',
  },
];

function stubFetchWithSavedViews(savedViews: SavedViewItem[]) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/api/v1/saved-views')) {
      return new Response(JSON.stringify({ saved_views: savedViews }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function renderShell(opts: {
  initialEntry?: string;
  role?: string;
  authenticated?: boolean;
  signInModalOpen?: boolean;
  wallboardActive?: boolean;
}) {
  const store = createAppStore();
  if (opts.authenticated === false) {
    store.dispatch(signOut());
  } else {
    store.dispatch(
      setAuthSession({
        token: 'hb_test_token',
        authMethod: 'token',
        userLabel: `Test ${opts.role ?? 'viewer'}`,
        role: opts.role ?? 'viewer',
      }),
    );
  }
  if (opts.signInModalOpen) {
    store.dispatch(setSignInModalOpen(true));
  }
  if (opts.wallboardActive) {
    store.dispatch(setWallboardActive(true));
  }
  const result = render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[opts.initialEntry ?? '/home']}>
        <AppShell />
      </MemoryRouter>
    </Provider>,
  );
  return { ...result, store };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  document.title = '';
});

describe('SavedViewsAndKiosk — U13-04 Pinned Views Landmark & U13-07 Kiosk Shell Mode', () => {
  it('omits Pinned views landmark when no views are pinned and keeps viewer Primary sections <= 11 links', async () => {
    const fetchMock = stubFetchWithSavedViews([]);
    renderShell({ role: 'viewer', initialEntry: '/home' });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/saved-views',
        expect.objectContaining({ method: 'GET' }),
      );
    });

    const primaryNav = screen.getByRole('navigation', { name: 'Primary sections' });
    expect(within(primaryNav).getAllByRole('link').length).toBeLessThanOrEqual(11);
    expect(screen.queryByRole('navigation', { name: 'Pinned views' })).not.toBeInTheDocument();
    expect(screen.getByTestId('mock-router-outlet')).toBeInTheDocument();
  });

  it('renders pinned servers and logs views in a separate Pinned views nav while keeping viewer Primary sections <= 11 links', async () => {
    stubFetchWithSavedViews(PINNED_VIEWS_FIXTURE);
    renderShell({ role: 'viewer', initialEntry: '/home' });

    const pinnedNav = await screen.findByRole('navigation', { name: 'Pinned views' });
    expect(pinnedNav).toHaveAttribute('data-testid', 'pinned-views-nav');

    const pinnedLinks = within(pinnedNav).getAllByRole('link');
    expect(pinnedLinks).toHaveLength(2);

    const serversLink = within(pinnedNav).getByRole('link', { name: /Critical prod servers/i });
    expect(serversLink.getAttribute('href')).toContain('/servers?status=critical&group=prod');
    expect(within(serversLink).getByText('Servers')).toBeInTheDocument();

    const logsLink = within(pinnedNav).getByRole('link', { name: /Error logs 6h/i });
    expect(logsLink.getAttribute('href')).toContain('/logs?severity=error%2Cfatal&window=6h');
    expect(within(logsLink).getByText('Logs')).toBeInTheDocument();

    const primaryNav = screen.getByRole('navigation', { name: 'Primary sections' });
    expect(within(primaryNav).getAllByRole('link').length).toBeLessThanOrEqual(11);
    expect(within(primaryNav).queryByRole('link', { name: /Critical prod servers/i })).not.toBeInTheDocument();

    // Collapsing the rail hides the Pinned views landmark, expanding restores it
    fireEvent.click(screen.getByRole('button', { name: /Collapse Sidebar/i }));
    expect(screen.queryByRole('navigation', { name: 'Pinned views' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Expand navigation rail' }));
    expect(await screen.findByRole('navigation', { name: 'Pinned views' })).toBeInTheDocument();
  });

  it.each([
    '/dashboards/dash-1?kiosk=1&token=hbk_test',
    '/kiosk/dashboards/dash-1?token=hbk_test',
  ])(
    'renders chrome-free kiosk-main without nav, wallboard HUD, or auth fetches for %s',
    (kioskEntry) => {
      const fetchMock = stubFetchWithSavedViews(PINNED_VIEWS_FIXTURE);
      renderShell({
        initialEntry: kioskEntry,
        authenticated: false,
        signInModalOpen: true,
        wallboardActive: true,
      });

      const kioskMain = screen.getByTestId('kiosk-main');
      expect(kioskMain.tagName).toBe('MAIN');
      expect(within(kioskMain).getByTestId('mock-router-outlet')).toBeInTheDocument();

      expect(screen.queryByRole('navigation', { name: 'Primary sections' })).not.toBeInTheDocument();
      expect(screen.queryByRole('navigation', { name: 'Pinned views' })).not.toBeInTheDocument();
      expect(screen.queryByTestId('wallboard-hud')).not.toBeInTheDocument();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(document.title).toBe('Dashboards · Zenvora');

      // Unauthenticated kiosk displays must not issue authenticated summary or saved-views fetches
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('resolves /dashboards/* and /kiosk/dashboards/* hash routes to dashboards', () => {
    expect(routeFromHash('#/dashboards/abc-123')).toBe('dashboards');
    expect(routeFromHash('#/kiosk/dashboards/abc-123?token=xyz')).toBe('dashboards');
  });
});
