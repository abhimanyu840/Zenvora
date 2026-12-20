import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PageHeader, TechnicalDetails } from '@zenvora/design-system';
import { AppShell } from '../layout/AppShell';
import { setAuthSession } from '../store/authSlice';
import { createAppStore } from '../store/store';
import {
  selectBrandConfig,
  setUiDensity,
  setWhiteLabelSettings,
  uiShellSlice,
} from '../store/uiShellSlice';

vi.mock('echarts', () => ({
  init: vi.fn(() => ({ setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() })),
  graphic: { LinearGradient: vi.fn() },
}));

vi.mock('@microsoft/fetch-event-source', () => ({
  fetchEventSource: vi.fn(async () => undefined),
}));

vi.mock('cytoscape', () => ({
  default: vi.fn(() => ({
    on: vi.fn(),
    getElementById: vi.fn(() => ({ select: vi.fn() })),
    style: vi.fn(() => ({ fromJson: vi.fn(() => ({ update: vi.fn() })) })),
    destroy: vi.fn(),
  })),
}));

class MockResizeObserver {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}

function renderWithRole(role: string, initialEntry = '/home') {
  const store = createAppStore();
  store.dispatch(
    setAuthSession({
      token: 'hb_test_token',
      authMethod: 'token',
      userLabel: `Test ${role}`,
      role,
    }),
  );
  const result = render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <AppShell />
      </MemoryRouter>
    </Provider>,
  );
  return { ...result, store };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/overview') {
        return new Response(
          JSON.stringify({
            tenant_id: 'default',
            active_hosts: 5,
            online_hosts: 4,
            stale_hosts: 1,
            offline_hosts: 0,
            agent_hosts: 5,
            agentless_hosts: 0,
            metrics_per_sec: 100,
            open_incidents: 1,
            firing_rules: 0,
            alerts_total: 2,
            noise_reduction_ratio: 0.9,
            data_sources: [],
            connectors: [],
            ai_engine: {
              provider: 'deterministic',
              model_name: 'local-rag',
              pii_masking_enabled: true,
              rag_enabled: true,
              status: 'healthy',
            },
            agent_footprint: {
              max_binary_mb: 7.0,
              max_rss_mb: 10.0,
              enrolled_agents: 5,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/v1/hosts')) {
        return new Response(JSON.stringify({ hosts: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('/api/v1/workspace-status')) {
        return new Response(
          JSON.stringify({
            tenant_id: 'default',
            overall: 'healthy',
            checked_at: '2026-12-12T00:00:00Z',
            components: [
              { id: 'api', name: 'Control Plane API', status: 'healthy', detail: 'OK' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
});

describe('NavigationAndI18n — U1 Role-Based Nav, Workspace Switcher, Help & Title', () => {
  it('enforces role-based nav for viewer (<=11 items, no Connect/Admin)', async () => {
    renderWithRole('viewer');
    const nav = screen.getByRole('navigation', { name: 'Primary sections' });
    const links = within(nav).getAllByRole('link');

    expect(links.length).toBeLessThanOrEqual(11);
    expect(within(nav).getByRole('link', { name: 'Home' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Servers & Devices' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Service Map' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Metrics' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Logs' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Traces' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Storage' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Problems' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Alert Rules' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Dashboards & Reports' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Service Health (SLOs)' })).toBeInTheDocument();

    expect(within(nav).queryByRole('link', { name: 'Add Data / Integrations' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Users & Access' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Audit Log' })).not.toBeInTheDocument();

    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
  });

  it('enforces role-based nav for operator (Connect visible, no Admin)', async () => {
    renderWithRole('operator');
    const nav = screen.getByRole('navigation', { name: 'Primary sections' });

    expect(within(nav).getByRole('link', { name: 'Add Data / Integrations' })).toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Users & Access' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Data & Privacy' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Audit Log' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Settings & License' })).not.toBeInTheDocument();

    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
  });

  it('enforces role-based nav for auditor (Audit Log only in Admin)', async () => {
    renderWithRole('auditor');
    const nav = screen.getByRole('navigation', { name: 'Primary sections' });

    expect(within(nav).queryByRole('link', { name: 'Add Data / Integrations' })).not.toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Audit Log' })).toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Users & Access' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Data & Privacy' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Settings & License' })).not.toBeInTheDocument();

    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
  });

  it('enforces role-based nav for admin (all 4 Admin items visible)', async () => {
    renderWithRole('admin');
    const nav = screen.getByRole('navigation', { name: 'Primary sections' });

    expect(within(nav).getByRole('link', { name: 'Add Data / Integrations' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Users & Access' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Data & Privacy' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Audit Log' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Settings & License' })).toBeInTheDocument();

    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
  });

  it('redirects direct URL visit by viewer to /admin/users or /integrations to /home', async () => {
    const { unmount } = renderWithRole('viewer', '/admin/users');
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
    expect(screen.queryByText('Access restricted')).not.toBeInTheDocument();
    unmount();

    const res2 = renderWithRole('viewer', '/integrations');
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
    res2.unmount();

    const res3 = renderWithRole('auditor', '/admin/users');
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
    res3.unmount();

    renderWithRole('operator', '/admin/settings');
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
  });

  it('redirects unauthenticated live-mode visits to /home to /login', async () => {
    const store = createAppStore();
    store.dispatch({ type: 'auth/signOut' });
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/home']}>
          <AppShell />
        </MemoryRouter>
      </Provider>,
    );
    await waitFor(() => {
      expect(document.title).toMatch(/^Sign in/);
    });
  });

  it('hides restricted recent commands in CommandPalette for viewer', async () => {
    window.localStorage.setItem(
      'zenvora.recentCommands.default',
      JSON.stringify([
        { id: 'nav:/admin/users', label: 'Users & Access' },
        { id: 'nav:/integrations', label: 'Add Data / Integrations' },
        { id: 'nav:/metrics', label: 'Metrics' },
      ]),
    );
    renderWithRole('viewer', '/home');
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByText('Metrics').length).toBeGreaterThan(0);
    expect(within(dialog).queryByText('Users & Access')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Add Data / Integrations')).not.toBeInTheDocument();
  });

  it('hides workspace switcher when tenants.length <= 1 and shows it when > 1 (U1-06)', async () => {
    const baseUiShell = uiShellSlice.getInitialState();
    const singleStore = createAppStore({
      uiShell: {
        ...baseUiShell,
        tenants: [{ id: 'default', name: 'Global Prod (Default)', tier: 'Enterprise' }],
      },
    });
    const { unmount } = render(
      <Provider store={singleStore}>
        <MemoryRouter initialEntries={['/home']}>
          <AppShell />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.queryByRole('button', { name: /Switch workspace/i })).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
    unmount();

    const multiStore = createAppStore();
    render(
      <Provider store={multiStore}>
        <MemoryRouter initialEntries={['/home']}>
          <AppShell />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getAllByRole('button', { name: /Switch workspace/i })[0]).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
  });

  it('renders Help > Scope (3 promises, 4 non-goals) and filters Help > Glossary (U1-03, U1-07)', async () => {
    renderWithRole('viewer', '/help/scope');

    expect(await screen.findByRole('heading', { name: 'Help' })).toBeInTheDocument();
    expect(screen.getByText('Three promises')).toBeInTheDocument();
    expect(screen.getByText('One place to see everything')).toBeInTheDocument();
    expect(screen.getByText('Know what is wrong and why')).toBeInTheDocument();
    expect(screen.getByText('Your data stays with you')).toBeInTheDocument();

    expect(screen.getByText('What this app does NOT do')).toBeInTheDocument();
    expect(screen.getByText('Does not replace deep code-level APM')).toBeInTheDocument();
    expect(
      screen.getByText('Does not do browser/mobile user monitoring or session replay'),
    ).toBeInTheDocument();
    expect(screen.getByText('Does not do security scanning or SIEM')).toBeInTheDocument();
    expect(screen.getByText('Does not manage end-user devices')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Glossary' }));
    const searchBox = await screen.findByRole('searchbox', { name: 'Filter glossary terms...' });
    expect(screen.getByText('PromQL')).toBeInTheDocument();

    fireEvent.change(searchBox, { target: { value: 'PromQL' } });
    expect(screen.getByText('PromQL')).toBeInTheDocument();
    expect(screen.queryByText('mTLS')).not.toBeInTheDocument();
    expect(screen.getByText('1 / 10')).toBeInTheDocument();
  });

  it('updates document.title to "{PageName} · Zenvora" across routes (U1-08)', async () => {
    renderWithRole('admin', '/home');
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
    expect(document.title).toBe('Home · Zenvora');

    fireEvent.click(screen.getByRole('link', { name: 'Servers & Devices' }));
    expect(
      await screen.findByRole('heading', { name: 'Servers & Devices' }, { timeout: 5000 }),
    ).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('Servers & Devices · Zenvora'));

    const rail = screen.getByRole('complementary', { name: 'Workspace navigation rail' });
    fireEvent.click(within(rail).getByRole('link', { name: 'Help' }));
    expect(await screen.findByRole('heading', { name: 'Help' })).toBeInTheDocument();
    expect(document.title).toBe('Help · Zenvora');
  });

  it('renders PageHeader and toggles TechnicalDetails disclosure cleanly', () => {
    render(
      <MemoryRouter>
        <div>
          <PageHeader
            title="Service Map"
            description="Explore dependencies"
            helpTo="/help/glossary"
          />
          <TechnicalDetails
            summary="Show technical details"
            hideSummary="Hide technical details"
          >
            <div>Cytoscape.js engine details</div>
          </TechnicalDetails>
        </div>
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Service Map' })).toBeInTheDocument();
    expect(screen.getByText('Explore dependencies')).toBeInTheDocument();
    expect(screen.queryByText('Cytoscape.js engine details')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Show technical details/i }));
    expect(screen.getByText('Cytoscape.js engine details')).toBeInTheDocument();
  });

  it('opens KeyboardShortcutsModal on "?" unless typing inside an input, and navigates on "g" -> "s" chord (U15-04)', async () => {
    renderWithRole('viewer', '/home');
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    fireEvent.keyDown(input, { key: '?', shiftKey: true });
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).not.toBeInTheDocument();
    document.body.removeChild(input);

    fireEvent.keyDown(window, { key: '?', shiftKey: true });
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'g' });
    fireEvent.keyDown(window, { key: 's' });
    expect(
      await screen.findByRole('heading', { name: 'Servers & Devices' }, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it('opens CommandPalette via Ctrl+K with quick actions, keyboard hints, and persists recent items (U15-03)', async () => {
    renderWithRole('operator', '/home');
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const palette = await screen.findByRole('dialog', { name: 'Command palette' });
    expect(palette).toBeInTheDocument();
    expect(within(palette).getByText('Create alert rule')).toBeInTheDocument();
    expect(within(palette).getByText('Add server')).toBeInTheDocument();
    expect(within(palette).getByText(/Esc Close/i)).toBeInTheDocument();

    const searchInput = within(palette).getByRole('combobox', { name: 'Search commands' });
    fireEvent.change(searchInput, { target: { value: 'System status' } });
    fireEvent.click(within(palette).getByRole('option', { name: /System status/i }));

    expect(await screen.findByRole('heading', { name: 'Help' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const reopened = await screen.findByRole('dialog', { name: 'Command palette' });
    expect(within(reopened).getByText('Recent')).toBeInTheDocument();
    expect(
      within(reopened).getAllByRole('option', { name: /System status/i }).length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('ensures every icon-only button in AppShell has non-empty aria-label and title (U15-08)', async () => {
    renderWithRole('admin', '/home');
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();

    const buttons = screen.getAllByRole('button');
    const iconOnlyButtons = buttons.filter((btn) => (btn.textContent ?? '').trim() === '');
    expect(iconOnlyButtons.length).toBeGreaterThan(0);
    for (const btn of iconOnlyButtons) {
      expect(btn.getAttribute('aria-label')?.trim().length).toBeGreaterThan(0);
      expect(btn.getAttribute('title')?.trim().length).toBeGreaterThan(0);
    }
  });

  it('persists global uiDensity to localStorage and sets data-density on AppShell (U16-06)', async () => {
    const store = createAppStore();
    expect(store.getState().uiShell.uiDensity).toBe('comfortable');

    store.dispatch(setUiDensity('compact'));
    expect(store.getState().uiShell.uiDensity).toBe('compact');
    expect(window.localStorage.getItem('zenvora.uiDensity')).toBe('compact');

    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/home']}>
          <AppShell />
        </MemoryRouter>
      </Provider>,
    );

    expect(screen.getByTestId('app-shell')).toHaveAttribute('data-density', 'compact');
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
  });

  it('resolves dynamic whiteLabel brand tokens via selectBrandConfig and renders custom brandName in AppShell (U16-11)', async () => {
    const store = createAppStore();
    expect(selectBrandConfig(store.getState()).name).toBe('Zenvora');

    store.dispatch(
      setWhiteLabelSettings({
        brandName: 'Acme Observe',
        brandAccent: '#2563EB',
      }),
    );

    const brand = selectBrandConfig(store.getState());
    expect(brand.name).toBe('Acme Observe');
    expect(brand.accent).toBe('#2563EB');

    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/home']}>
          <AppShell />
        </MemoryRouter>
      </Provider>,
    );

    expect(screen.getAllByText('Acme Observe').length).toBeGreaterThanOrEqual(1);
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('Home · Acme Observe'));
  });
});
