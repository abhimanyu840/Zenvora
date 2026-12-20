import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, setAuthSession, setDataMode } from '@zenvora/shell';
import { HostDetailView } from './HostDetailView';

vi.mock('echarts', () => ({
  init: () => ({
    setOption: vi.fn(),
    resize: vi.fn(),
    dispose: vi.fn(),
  }),
}));

function renderHostDetail(hostId: string, store = createAppStore()) {
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[`/servers/${hostId}`]}>
        <Routes>
          <Route path="/servers/:hostId" element={<HostDetailView />} />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
}

describe('HostDetailView (U5-04, U5-06, U5-09)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders Overview and switches across all 7 tabs in demo mode', () => {
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));
    renderHostDetail('prod-core-00001', store);

    expect(screen.getByRole('heading', { name: 'prod-core-00001' })).toBeInTheDocument();
    expect(screen.getByText('Open Problems')).toBeInTheDocument();
    expect(screen.getByText('Topology Neighbors')).toBeInTheDocument();
    expect(screen.getByText('Recent Logs')).toBeInTheDocument();
    expect(screen.getByText('Recent Changes')).toBeInTheDocument();

    // Metrics tab
    fireEvent.click(screen.getByRole('tab', { name: 'Metrics' }));
    expect(screen.getByText('Host Metrics')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open in Metrics Explorer' })).toBeInTheDocument();

    // Logs tab
    fireEvent.click(screen.getByRole('tab', { name: 'Logs' }));
    expect(screen.getByRole('button', { name: 'Open in Logs' })).toBeInTheDocument();

    // Processes / Services tab
    fireEvent.click(screen.getByRole('tab', { name: 'Processes / Services' }));
    expect(screen.getByText('No process telemetry reported yet')).toBeInTheDocument();

    // Connections tab
    fireEvent.click(screen.getByRole('tab', { name: 'Connections' }));
    expect(screen.getByText('Agent management')).toBeInTheDocument();
    expect(screen.getByText('Topology Neighbors')).toBeInTheDocument();

    // Properties / Tags tab
    fireEvent.click(screen.getByRole('tab', { name: 'Properties / Tags' }));
    expect(screen.getByText('Properties & Tags')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save properties' })).toBeInTheDocument();

    // History tab
    fireEvent.click(screen.getByRole('tab', { name: 'History' }));
    expect(screen.getByText('Audit & Change History')).toBeInTheDocument();

    // Return to Overview tab
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(screen.getByText('Open Problems')).toBeInTheDocument();
  });

  it('displays not-reporting diagnostic banner for stale/offline hosts (U5-06)', () => {
    // In buildDemoDetail, idx = 25 => offline
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));
    renderHostDetail('prod-core-00025', store);

    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent(/No data for \d+ min\./i);
    expect(banner).toHaveTextContent(
      /Possible causes: agent stopped, network blocked, or host down\./i,
    );
    expect(screen.getByRole('button', { name: 'Troubleshoot connection' })).toBeInTheDocument();
  });

  it('renders ErrorPanel on 500 error in live mode', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(JSON.stringify({ detail: 'Host detail backend error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json', 'X-Request-ID': 'req-hd-500' },
      }),
    );
    vi.stubGlobal('fetch', mockFetch);

    const store = createAppStore();
    store.dispatch(setDataMode('live'));
    renderHostDetail('live-host-500', store);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
    expect(screen.getByRole('alert')).toHaveAttribute('data-cause', 'server');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('gates Update agent button by admin role (U5-09)', () => {
    // Non-admin (viewer)
    const viewerStore = createAppStore();
    viewerStore.dispatch(setDataMode('demo'));
    viewerStore.dispatch(
      setAuthSession({
        token: 'tok-v',
        authMethod: 'token',
        userLabel: 'Viewer',
        role: 'viewer',
      }),
    );
    const { unmount } = renderHostDetail('prod-core-00001', viewerStore);
    const viewerUpdateBtns = screen.getAllByRole('button', { name: 'Update agent' });
    expect(viewerUpdateBtns[0]).toBeDisabled();
    unmount();

    // Admin
    const adminStore = createAppStore();
    adminStore.dispatch(setDataMode('demo'));
    adminStore.dispatch(
      setAuthSession({
        token: 'tok-a',
        authMethod: 'token',
        userLabel: 'Admin',
        role: 'admin',
      }),
    );
    renderHostDetail('prod-core-00001', adminStore);
    const adminUpdateBtns = screen.getAllByRole('button', { name: 'Update agent' });
    expect(adminUpdateBtns[0]).toBeEnabled();
  });

  it('updates rollout ring via PATCH /api/v1/connections/agents/{host_id}/ring for admin', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/v1/connections/agents/host-01/ring') && init?.method === 'PATCH') {
        return new Response(
          JSON.stringify({ token_id: 'tok-1', host_id: 'host-01', rollout_ring: 'canary' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          tenant_id: 't-1',
          host: {
            host_id: 'host-01',
            hostname: 'prod-api-01',
            host_type: 'server',
            last_seen: new Date().toISOString(),
            series_count: 10,
            status: 'online',
            metrics_per_sec: 12,
            source: 'agent',
            agent_version: '2.1.0',
          },
          open_problems: [],
          recent_logs: [],
          recent_changes: [],
          topology_neighbors: [],
          agent_info: {
            token_id: 'tok-1',
            os_target: 'linux_amd64',
            enrolled_at: new Date().toISOString(),
            agent_version: '2.1.0',
            desired_agent_version: '2.1.0',
            update_status: 'up_to_date',
            config_state: 'synced',
            rollout_ring: 'stable',
          },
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

    renderHostDetail('host-01', store);

    await screen.findByRole('heading', { name: 'prod-api-01' });
    fireEvent.click(screen.getByRole('tab', { name: 'Connections' }));

    const ringSelect = await screen.findByRole('combobox', { name: 'Rollout Ring' });
    expect(ringSelect).toHaveTextContent('stable');
    fireEvent.click(ringSelect);
    fireEvent.click(screen.getByRole('option', { name: 'canary' }));

    await waitFor(() => {
      expect(screen.getByText('Rollout ring updated to canary.')).toBeInTheDocument();
    });
    const patchCall = mockFetch.mock.calls.find(
      ([url, init]) =>
        typeof url === 'string' &&
        url.includes('/api/v1/connections/agents/host-01/ring') &&
        init?.method === 'PATCH',
    );
    expect(patchCall).toBeDefined();
    expect(patchCall?.[1]?.body).toBe(JSON.stringify({ rollout_ring: 'canary' }));
  });
});
