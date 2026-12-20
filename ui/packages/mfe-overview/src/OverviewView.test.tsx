import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAppStore,
  setAuthSession,
  setDataMode,
  setToken,
  type OverviewResponse,
} from '@zenvora/shell';
import { OverviewView } from './OverviewView';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const sampleLiveOverview: OverviewResponse = {
  tenant_id: 'emea-core',
  active_hosts: 640,
  online_hosts: 635,
  stale_hosts: 3,
  offline_hosts: 2,
  agent_hosts: 480,
  agentless_hosts: 160,
  metrics_per_sec: 22500,
  open_incidents: 2,
  firing_rules: 5,
  alerts_total: 41,
  noise_reduction_ratio: 0.91,
  data_sources: [
    {
      id: 'ds-1',
      kind: 'clickhouse',
      name: 'ClickHouse Primary',
      status: 'healthy',
      latency_ms: 3.4,
      last_checked_at: '2026-12-06T07:00:00Z',
    },
  ],
  connectors: [
    {
      id: 'conn-1',
      kind: 'servicenow',
      name: 'ServiceNow <script>alert(1)</script>',
      enabled: true,
      status: 'healthy',
      last_sync_at: '2026-12-06T07:00:00Z',
    },
  ],
  ai_engine: {
    provider: 'ollama-local',
    model_name: 'llama3.1:8b',
    pii_masking_enabled: true,
    rag_enabled: true,
    status: 'healthy',
  },
  agent_footprint: {
    max_binary_mb: 2.75,
    max_rss_mb: 7.36,
    enrolled_agents: 480,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.location.hash = '#/overview';
});

describe('OverviewView', () => {
  it('calls GET /api/v1/overview with Bearer auth, renders skeleton first, then executive KPIs and subsystem panels', async () => {
    let resolveFetch!: (res: Response) => void;
    let callCount = 0;
    const fetchMock = vi.fn(() => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        });
      }
      return Promise.resolve(
        jsonResponse({
          incidents: [],
          hosts: [],
          tokens: [],
          logs: [],
          rules: [],
          webhooks: [],
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = createAppStore();
    store.dispatch(setToken('test-bearer-token'));
    store.dispatch(setDataMode('live'));

    render(
      <Provider store={store}>
        <OverviewView />
      </Provider>,
    );

    expect(screen.getByRole('status', { name: /Loading home overview/i })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/overview');
    expect(init.method).toBe('GET');
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer test-bearer-token');

    await act(async () => {
      resolveFetch(jsonResponse(sampleLiveOverview));
    });

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Home' })).toBeInTheDocument();
    });

    expect(screen.getByRole('link', { name: /Servers & devices: 635 of 640 online/i })).toHaveTextContent('635 / 640');
    expect(screen.getByRole('link', { name: /Open problems: 2/i })).toHaveTextContent('2');
    expect(screen.getByRole('link', { name: /Alerts firing: 5/i })).toHaveTextContent('5');
    expect(screen.getByRole('link', { name: /Data flowing: Yes/i })).toHaveTextContent('Yes');
    expect(screen.getByTestId('compact-fleet-map')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Per-source breakdown' }));
    expect(screen.getByText('ClickHouse Primary')).toBeInTheDocument();
    expect(screen.getByText('ServiceNow <script>alert(1)</script>')).toBeInTheDocument();
    expect(screen.queryByText(/All systems operational/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/10,000\+/)).not.toBeInTheDocument();
  });

  it('renders deterministic Pitch Demo KPIs and U4 Home sections in demo mode with zero fetch calls', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const store = createAppStore();
    store.dispatch(setDataMode('demo'));

    render(
      <Provider store={store}>
        <OverviewView />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Home' })).toBeInTheDocument();
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText('Pitch Demo')).toBeInTheDocument();
    expect(screen.getByText('1,239 / 1,248')).toBeInTheDocument();
    expect(screen.getByText('Yes')).toBeInTheDocument();
    expect(screen.getByTestId('needs-attention-card')).toBeInTheDocument();
    expect(screen.getByTestId('recent-changes-card')).toBeInTheDocument();
    expect(screen.getByTestId('data-freshness-card')).toBeInTheDocument();
    expect(screen.getByTestId('compact-fleet-map')).toBeInTheDocument();
  });

  it('renders CompactFleetMap 2D summary without console.error and supports one-click Acknowledge in demo mode', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));

    render(
      <Provider store={store}>
        <OverviewView />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('compact-fleet-map')).toBeInTheDocument();
    });

    expect(screen.getByText('1,248 total')).toBeInTheDocument();
    expect(screen.queryByText(/Fleet Cluster Twin/i)).not.toBeInTheDocument();

    const ackButtons = screen.getAllByRole('button', { name: 'Acknowledge' });
    expect(ackButtons.length).toBeGreaterThan(0);
    fireEvent.click(ackButtons[0]!);
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Acknowledge' })).toHaveLength(
        ackButtons.length - 1,
      );
    });

    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('dispatches setWallboardActive(true) when Wallboard is clicked', async () => {
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));

    render(
      <Provider store={store}>
        <OverviewView />
      </Provider>,
    );

    const launchBtn = await screen.findByRole('button', { name: 'Wallboard' });
    fireEvent.click(launchBtn);

    expect(store.getState().uiShell.wallboardActive).toBe(true);
  });

  it('renders non-blocking WelcomeCard without ZenvoraLogo, toggles sample data, tour, and dismiss', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(jsonResponse(sampleLiveOverview))),
    );

    const store = createAppStore();
    store.dispatch(setToken('test-bearer-token'));
    store.dispatch(setDataMode('live'));

    render(
      <Provider store={store}>
        <OverviewView />
      </Provider>,
    );

    expect(await screen.findByText('Welcome to Zenvora')).toBeInTheDocument();
    expect(screen.queryByTestId('zenvora-logo')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Take a 60-second tour' }));
    expect(store.getState().uiShell.tourOpen).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Explore with sample data' }));
    expect(store.getState().uiShell.dataMode).toBe('demo');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss welcome' }));
    expect(store.getState().uiShell.welcomeDismissed).toBe(true);
    expect(screen.queryByText('Welcome to Zenvora')).not.toBeInTheDocument();
  });

  it('renders 6-step SetupChecklistCard for admin and dismisses cleanly', async () => {
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));
    store.dispatch(
      setAuthSession({
        token: 'demo-token',
        authMethod: 'demo',
        userLabel: 'Admin User',
        role: 'admin',
      }),
    );

    render(
      <Provider store={store}>
        <OverviewView />
      </Provider>,
    );

    expect(await screen.findByTestId('setup-checklist-chip')).toBeInTheDocument();
    expect(screen.getByText('Setup 6/6')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Expand checklist' }));

    expect(await screen.findByText('Workspace setup checklist')).toBeInTheDocument();
    expect(screen.getByText('Add your first server')).toBeInTheDocument();
    expect(screen.getByText('Create your first alert rule')).toBeInTheDocument();
    expect(screen.getByText('Add a notification channel')).toBeInTheDocument();
    expect(screen.getByText('Invite a teammate')).toBeInTheDocument();
    expect(screen.getByText('Connect an existing tool (optional)')).toBeInTheDocument();
    expect(screen.getByText('Turn on AI explanations (optional)')).toBeInTheDocument();
    expect(screen.getByText('6 of 6 complete')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss checklist' }));
    expect(store.getState().uiShell.checklistDismissed).toBe(true);
    expect(screen.queryByText('Workspace setup checklist')).not.toBeInTheDocument();
  });

  it('switches role-specific starting point for operator and viewer/auditor and wires ? quick help', async () => {
    const operatorStore = createAppStore();
    operatorStore.dispatch(setDataMode('demo'));
    operatorStore.dispatch(
      setAuthSession({
        token: 'demo-token',
        authMethod: 'demo',
        userLabel: 'Ops User',
        role: 'operator',
      }),
    );

    const { unmount } = render(
      <Provider store={operatorStore}>
        <OverviewView />
      </Provider>,
    );

    expect(await screen.findByTestId('role-focus-operator')).toBeInTheDocument();
    expect(screen.getByText('Needs Attention')).toBeInTheDocument();
    expect(screen.queryByText('Workspace setup checklist')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Quick help' }));
    expect(operatorStore.getState().uiShell.helpDrawerTopic).toBe('home');
    unmount();

    const viewerStore = createAppStore();
    viewerStore.dispatch(setDataMode('demo'));
    viewerStore.dispatch(
      setAuthSession({
        token: 'demo-token',
        authMethod: 'demo',
        userLabel: 'Auditor User',
        role: 'auditor',
      }),
    );

    render(
      <Provider store={viewerStore}>
        <OverviewView />
      </Provider>,
    );

    expect(await screen.findByTestId('role-focus-viewer')).toBeInTheDocument();
    expect(screen.getByText('Workspace Health Summary')).toBeInTheDocument();
  });

  it('hides RoiValuePanel in empty live mode and labels Demo sample in demo mode', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          tenant_id: 'default',
          active_hosts: 0,
          online_hosts: 0,
          stale_hosts: 0,
          offline_hosts: 0,
          agent_hosts: 0,
          agentless_hosts: 0,
          metrics_per_sec: 0,
          open_incidents: 0,
          firing_rules: 0,
          alerts_total: 0,
          noise_reduction_ratio: 0,
          data_sources: [],
          connectors: [],
          ai_engine: {
            provider: 'none',
            model_name: '',
            pii_masking_enabled: true,
            rag_enabled: false,
            status: 'unconfigured',
          },
          agent_footprint: {
            max_binary_mb: 2.75,
            max_rss_mb: 7.36,
            enrolled_agents: 0,
          },
        }),
      ),
    );

    const liveEmptyStore = createAppStore();
    liveEmptyStore.dispatch(setToken('hb_live_tok'));
    const { unmount } = render(
      <Provider store={liveEmptyStore}>
        <OverviewView />
      </Provider>,
    );

    expect(await screen.findByText('Welcome to Zenvora')).toBeInTheDocument();
    expect(screen.queryByTestId('roi-value-panel')).not.toBeInTheDocument();
    unmount();

    const demoStore = createAppStore();
    demoStore.dispatch(setDataMode('demo'));
    render(
      <Provider store={demoStore}>
        <OverviewView />
      </Provider>,
    );

    const roiPanel = await screen.findByTestId('roi-value-panel');
    expect(roiPanel).toBeInTheDocument();
    expect(roiPanel).toHaveTextContent('Demo sample');
    expect(screen.getByTestId('roi-kpi-alerts-grouped')).toHaveTextContent('Alerts grouped');
    expect(screen.getByTestId('roi-kpi-ttfc')).toHaveTextContent('Time to find cause');
    expect(screen.getByTestId('roi-kpi-servers-covered')).toHaveTextContent('Servers covered');
  });
});
