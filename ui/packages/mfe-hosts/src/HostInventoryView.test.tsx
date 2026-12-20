import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, setAuthSession, setDataMode } from '@zenvora/shell';
import { HostInventoryView } from './HostInventoryView';

function renderInventory(store = createAppStore()) {
  return render(
    <Provider store={store}>
      <MemoryRouter>
        <HostInventoryView />
      </MemoryRouter>
    </Provider>,
  );
}

describe('HostInventoryView VirtualTable (10k+ demo hosts), Drawer & Demo/Live parity', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('generates 10,000 deterministic hosts in demo mode with O(viewport) DOM nodes and filters by host ID', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const store = createAppStore();
    store.dispatch(setDataMode('demo'));
    renderInventory(store);

    expect(screen.getByRole('region', { name: 'Discovered hosts' })).toBeInTheDocument();
    const grid = screen.getByRole('grid');
    expect(grid).toHaveAttribute('aria-rowcount', '10000');

    const rows = grid.querySelectorAll('tbody tr');
    expect(rows.length).toBeLessThan(50);
    expect(screen.getByText('prod-core-00001')).toBeInTheDocument();

    // Filter down to a high-index host
    const filterInput = screen.getByLabelText('Filter hosts');
    fireEvent.change(filterInput, { target: { value: 'prod-core-09999' } });

    expect(grid).toHaveAttribute('aria-rowcount', '1');
    expect(screen.getByText('prod-core-09999')).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('opens native Drawer when a host row is activated and provides metrics/logs drill buttons', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const store = createAppStore();
    store.dispatch(setDataMode('demo'));
    renderInventory(store);

    const firstRow = screen.getByText('prod-core-00001').closest('tr');
    expect(firstRow).not.toBeNull();
    fireEvent.click(firstRow!);

    const dialog = document.querySelector('dialog') as HTMLDialogElement;
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute('open');
    expect(dialog).toHaveAttribute('closedby', 'any');
    expect(screen.getByRole('button', { name: 'Open Metrics' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Logs' })).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('triggers /api/v1/hosts fetch immediately when switching from demo to live mode', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          hosts: [
            {
              host_id: 'live-edge-01',
              last_seen: '2026-12-06T00:00:00Z',
              series_count: 1200,
              metrics_per_sec: 48.5,
              source: 'agent',
              status: 'online',
              os: 'Linux 6.8',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', mockFetch);

    const store = createAppStore();
    store.dispatch(setDataMode('demo'));
    renderInventory(store);

    expect(mockFetch).not.toHaveBeenCalled();

    await act(async () => {
      store.dispatch(setDataMode('live'));
    });

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledTimes(1);
      const url = String((mockFetch.mock.calls[0] as unknown[])[0]);
      expect(url).toContain('/api/v1/hosts');
    });

    await waitFor(() => {
      expect(screen.getByText('live-edge-01')).toBeInTheDocument();
    });
  });

  it('renders U5-01 KPI strip (Total, Healthy, Warning, Not reporting) and Add server button', () => {
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));
    renderInventory(store);

    expect(screen.getByRole('button', { name: 'Add server' })).toBeInTheDocument();
    expect(screen.getByLabelText('Total')).toHaveTextContent('10,000');
    expect(screen.getByLabelText('Healthy')).toHaveTextContent('8,800');
    expect(screen.getByLabelText('Warning')).toHaveTextContent('800');
    expect(screen.getByLabelText('Not reporting')).toHaveTextContent('400');
  });

  it('renders n/a truthfully when live host omits CPU/Memory/Disk/AgentVersion and shows ISO title on Last seen', async () => {
    const iso = '2026-12-06T12:00:00Z';
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          hosts: [
            {
              host_id: 'live-truth-01',
              last_seen: iso,
              series_count: 250,
              metrics_per_sec: 12.0,
              source: 'agent',
              status: 'online',
              os: 'Ubuntu 24.04 LTS',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', mockFetch);

    const store = createAppStore();
    store.dispatch(setDataMode('live'));
    renderInventory(store);

    await waitFor(() => {
      expect(screen.getByText('live-truth-01')).toBeInTheDocument();
    });

    // Omitted cpu_pct, memory_pct, disk_pct, agent_version, tags/group, owner render as n/a
    const naCells = screen.getAllByText('n/a');
    expect(naCells.length).toBeGreaterThanOrEqual(4);

    // Last seen has exact ISO timestamp in title attribute
    const lastSeenEl = screen.getByTitle(iso);
    expect(lastSeenEl).toBeInTheDocument();
  });

  it('supports density toggle, column chooser, and saved views (U5-02)', () => {
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));
    renderInventory(store);

    const wrapper = document.querySelector('[data-density]');
    expect(wrapper).toHaveAttribute('data-density', 'comfortable');

    fireEvent.click(screen.getByRole('button', { name: 'Compact' }));
    expect(document.querySelector('[data-density]')).toHaveAttribute('data-density', 'compact');

    // Column chooser toggles column visibility
    fireEvent.click(screen.getByRole('button', { name: 'Columns' }));
    expect(screen.getByRole('group', { name: 'Toggle columns' })).toBeInTheDocument();

    // Save view
    const viewNameInput = screen.getByLabelText('New saved view name');
    fireEvent.change(viewNameInput, { target: { value: 'Prod Ops View' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save view' }));
    fireEvent.click(screen.getByRole('combobox', { name: /Saved views/i }));
    expect(screen.getByRole('option', { name: 'Prod Ops View' })).toBeInTheDocument();
  });

  it('supports status, type, has-open-problem, outdated-agents filters and grouping (U5-03)', () => {
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));
    renderInventory(store);

    const grid = screen.getByRole('grid');

    // Filter by status = offline (Not reporting -> 400 of 10,000)
    fireEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    fireEvent.click(screen.getByRole('option', { name: 'Not reporting' }));
    expect(grid).toHaveAttribute('aria-rowcount', '400');

    // Filter by Has open problem
    fireEvent.click(screen.getByLabelText('Has open problem'));
    expect(grid).toHaveAttribute('aria-rowcount', '400');

    // Filter by Outdated agents
    fireEvent.click(screen.getByLabelText('Outdated agents'));
    expect(Number(grid.getAttribute('aria-rowcount'))).toBeLessThan(400);

    // Group by site
    fireEvent.click(screen.getByRole('combobox', { name: 'Group by' }));
    fireEvent.click(screen.getByRole('option', { name: 'Site' }));
    expect(screen.getByText('Grouped by site')).toBeInTheDocument();

    // Reset filters
    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(grid).toHaveAttribute('aria-rowcount', '10000');
  });

  it('supports row selection, bulk action bar, row actions, and not-reporting diagnostics (U5-05, U5-06, U5-07)', () => {
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));
    store.dispatch(
      setAuthSession({
        token: 'test-token',
        authMethod: 'token',
        userLabel: 'Admin User',
        role: 'admin',
      }),
    );
    renderInventory(store);

    // Select first row checkbox
    const rowCheckboxes = screen.getAllByLabelText('Select row');
    fireEvent.click(rowCheckboxes[0]);

    expect(screen.getByText('1 selected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear selection' })).toBeInTheDocument();

    // Open maintenance modal from bulk bar
    fireEvent.click(screen.getByRole('button', { name: 'Mute / Maintenance window' }));
    expect(screen.getByText('Schedule maintenance window')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Clear selection
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(screen.queryByText('1 selected')).not.toBeInTheDocument();

    // Clicking an offline host (prod-core-00001 has mod === 0 => offline) shows not-reporting diagnostics in Drawer
    fireEvent.click(screen.getByText('prod-core-00001').closest('tr')!);
    expect(screen.getByText(/No data for .* min\./i)).toBeInTheDocument();
    expect(
      screen.getByText(/Possible causes: agent stopped, network blocked, or host down\./i),
    ).toBeInTheDocument();
  });

  it('opens Import / Export modal and Agents modal with admin gating (U5-08, U5-09)', () => {
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));
    store.dispatch(
      setAuthSession({
        token: 'test-token',
        authMethod: 'token',
        userLabel: 'Viewer User',
        role: 'viewer',
      }),
    );
    renderInventory(store);

    // Import / Export modal
    fireEvent.click(screen.getByRole('button', { name: 'Import / Export' }));
    expect(screen.getByText('Export CSV & Import tags')).toBeInTheDocument();
    expect(screen.getByText(/RFC-4180 CSV/i)).toBeInTheDocument();
    fireEvent.click(screen.getByText(/RFC-4180 CSV/i));
    const closeBtns = screen.getAllByRole('button', { name: 'Close' });
    fireEvent.click(closeBtns[closeBtns.length - 1]);

    // Agents modal (non-admin should see disabled Update agent buttons)
    fireEvent.click(screen.getByRole('button', { name: 'Agents' }));
    expect(screen.getByText('Agent management')).toBeInTheDocument();
    expect(
      screen.getByText('Administrator role required to update agents'),
    ).toBeInTheDocument();
  });

  it('renders U5-10 empty state with "Add your first server" CTA when live fleet is empty', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(JSON.stringify({ hosts: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', mockFetch);

    const store = createAppStore();
    store.dispatch(setDataMode('live'));
    renderInventory(store);

    await waitFor(() => {
      expect(screen.getByText('No servers or devices reporting yet')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Add your first server' })).toBeInTheDocument();
  });

  it('renders rollout_ring badge and saves/promotes fleet rollout policy for admin', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/v1/connections/agents/rollout-policy') && init?.method === 'PUT') {
        return new Response(
          JSON.stringify({
            tenant_id: 't-1',
            canary_version: '2.3.0',
            stable_version: '2.2.0',
            auto_promote_enabled: false,
            health_window_secs: 300,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/v1/connections/agents/rollout-policy')) {
        return new Response(
          JSON.stringify({
            tenant_id: 't-1',
            canary_version: '2.3.0',
            stable_version: '2.2.0',
            auto_promote_enabled: false,
            health_window_secs: 300,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/v1/connections/agents/rollout-promote') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            promoted: true,
            stable_version: '2.3.0',
            canary_version: '2.3.0',
            updated_agents: 2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          hosts: [
            {
              host_id: 'host-canary-01',
              hostname: 'canary-api-01',
              host_type: 'server',
              last_seen: new Date().toISOString(),
              series_count: 100,
              status: 'online',
              metrics_per_sec: 25,
              source: 'agent',
              agent_version: '2.3.0',
              rollout_ring: 'canary',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', mockFetch);

    const store = createAppStore();
    store.dispatch(setDataMode('live'));
    store.dispatch(
      setAuthSession({
        token: 'admin-token',
        authMethod: 'token',
        userLabel: 'Admin User',
        role: 'admin',
      }),
    );
    renderInventory(store);

    await waitFor(() => {
      expect(screen.getByText('host-canary-01')).toBeInTheDocument();
    });
    expect(screen.getByText('canary')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Load Policy' }));
    await waitFor(() => {
      expect(screen.getByText('Rollout policy loaded.')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save Policy' }));
    await waitFor(() => {
      expect(screen.getByText('Rollout policy saved.')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Promote Canary' }));
    await waitFor(() => {
      expect(screen.getByText('Promoted canary v2.3.0 to 2 agents.')).toBeInTheDocument();
    });
  });
});
