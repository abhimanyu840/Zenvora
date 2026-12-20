import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OverviewView } from '@zenvora/mfe-overview';
import { ConnectionsHubView } from '@zenvora/mfe-connections';
import { createAppStore } from '../store/store';
import { setToken } from '../store/authSlice';
import { setDataMode, setThemeMode } from '../store/uiShellSlice';
import {
  fetchSummary,
  useAlertSummary,
  useFleetSummary,
  useProblemSummary,
} from '../store/summarySlice';
import type { OverviewResponse } from '../api/overviewApi';

function jsonResponse(data: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function makeOverview(overrides: Partial<OverviewResponse> = {}): OverviewResponse {
  return {
    tenant_id: 'default',
    active_hosts: 5,
    online_hosts: 3,
    stale_hosts: 1,
    offline_hosts: 1,
    agent_hosts: 4,
    agentless_hosts: 1,
    metrics_per_sec: 125,
    open_incidents: 2,
    firing_rules: 3,
    alerts_total: 7,
    noise_reduction_ratio: 0.88,
    data_sources: [
      {
        id: 'ds-ch',
        kind: 'clickhouse',
        name: 'ClickHouse Live',
        status: 'healthy',
        latency_ms: 4.2,
        last_checked_at: '2026-12-06T12:00:00Z',
      },
    ],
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
      enrolled_agents: 4,
    },
    ...overrides,
  };
}

function SummaryProbe() {
  const fleet = useFleetSummary();
  const problems = useProblemSummary();
  const alerts = useAlertSummary();
  return (
    <div>
      <span data-testid="fleet-active">{fleet.activeHosts}</span>
      <span data-testid="fleet-online">{fleet.onlineHosts}</span>
      <span data-testid="fleet-stale">{fleet.staleHosts}</span>
      <span data-testid="fleet-offline">{fleet.offlineHosts}</span>
      <span data-testid="fleet-mps">{fleet.metricsPerSec}</span>
      <span data-testid="problems-open">{problems.openCount}</span>
      <span data-testid="alerts-firing">{alerts.firingCount}</span>
      <span data-testid="alerts-total">{alerts.totalEvents}</span>
    </div>
  );
}

describe('SummaryAndTruth — summarySlice parity, Demo/Live isolation & 6 UI states', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('updates useFleetSummary, useProblemSummary, and useAlertSummary in lockstep when /api/v1/overview changes (U0-04)', async () => {
    let payload = makeOverview();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === '/api/v1/overview') {
          return jsonResponse(payload);
        }
        return jsonResponse({}, 404);
      }),
    );

    const store = createAppStore();
    store.dispatch(setToken('live-token'));
    store.dispatch(setDataMode('live'));

    render(
      <Provider store={store}>
        <SummaryProbe />
      </Provider>,
    );

    await act(async () => {
      await store.dispatch(fetchSummary());
    });

    expect(screen.getByTestId('fleet-active')).toHaveTextContent('5');
    expect(screen.getByTestId('fleet-online')).toHaveTextContent('3');
    expect(screen.getByTestId('fleet-stale')).toHaveTextContent('1');
    expect(screen.getByTestId('fleet-offline')).toHaveTextContent('1');
    expect(screen.getByTestId('fleet-mps')).toHaveTextContent('125');
    expect(screen.getByTestId('problems-open')).toHaveTextContent('2');
    expect(screen.getByTestId('alerts-firing')).toHaveTextContent('3');
    expect(screen.getByTestId('alerts-total')).toHaveTextContent('7');

    // Mutate backend response and re-fetch -> all 3 selectors update together
    payload = makeOverview({
      active_hosts: 9,
      online_hosts: 8,
      stale_hosts: 1,
      offline_hosts: 0,
      metrics_per_sec: 440,
      open_incidents: 4,
      firing_rules: 6,
      alerts_total: 11,
    });

    await act(async () => {
      await store.dispatch(fetchSummary());
    });

    expect(screen.getByTestId('fleet-active')).toHaveTextContent('9');
    expect(screen.getByTestId('fleet-online')).toHaveTextContent('8');
    expect(screen.getByTestId('fleet-stale')).toHaveTextContent('1');
    expect(screen.getByTestId('fleet-offline')).toHaveTextContent('0');
    expect(screen.getByTestId('fleet-mps')).toHaveTextContent('440');
    expect(screen.getByTestId('problems-open')).toHaveTextContent('4');
    expect(screen.getByTestId('alerts-firing')).toHaveTextContent('6');
    expect(screen.getByTestId('alerts-total')).toHaveTextContent('11');
  });

  it('never leaks DEMO_OVERVIEW (1,248 / 48,620) in Live mode when /api/v1/overview returns 404 or 500 (U0-07)', async () => {
    for (const status of [404, 500]) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          jsonResponse({ detail: `Simulated ${status}` }, status, {
            'X-Request-ID': `req-iso-${status}`,
          }),
        ),
      );

      const store = createAppStore();
      store.dispatch(setToken('live-token'));
      store.dispatch(setDataMode('live'));

      const { unmount } = render(
        <Provider store={store}>
          <OverviewView />
        </Provider>,
      );

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveAttribute('data-cause', status === 404 ? 'not_found' : 'server');
      expect(screen.getByText(`Request ID: req-iso-${status}`)).toBeInTheDocument();
      expect(screen.getByText('Unavailable')).toBeInTheDocument();
      expect(screen.queryByText('Live')).not.toBeInTheDocument();
      expect(screen.queryByText('1,248')).not.toBeInTheDocument();
      expect(screen.queryByText('48,620')).not.toBeInTheDocument();
      unmount();
    }
  });

  it('covers loading, populated, stale, empty, and error states on OverviewView', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-06T12:00:00Z'));

    let resolveOverview!: (res: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        if (String(input) === '/api/v1/overview') {
          return new Promise<Response>((resolve) => {
            resolveOverview = resolve;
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
      }),
    );

    const store = createAppStore();
    store.dispatch(setToken('live-token'));
    store.dispatch(setDataMode('live'));

    const { container, rerender, unmount } = render(
      <Provider store={store}>
        <OverviewView />
      </Provider>,
    );

    // 1. Loading state
    expect(screen.getByRole('status', { name: /Loading home overview/i })).toBeInTheDocument();

    // 2. Populated state
    await act(async () => {
      resolveOverview(jsonResponse(makeOverview()));
    });
    expect(await screen.findByText('3 / 5')).toBeInTheDocument();
    expect(screen.getByText('Yes')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Per-source breakdown' }));
    expect(await screen.findByText('ClickHouse Live')).toBeInTheDocument();
    expect(screen.getAllByText('Updated 0s ago').length).toBeGreaterThanOrEqual(1);
    expect(container.querySelector('[data-tone="neutral"]')).toBeInTheDocument();

    // 3. Stale state (> 30s without refresh -> amber warn)
    act(() => {
      vi.advanceTimersByTime(65_000);
      store.dispatch(setThemeMode('light'));
    });
    rerender(
      <Provider store={store}>
        <OverviewView />
      </Provider>,
    );
    expect(screen.getAllByText('Updated 1m ago').length).toBeGreaterThanOrEqual(1);
    expect(container.querySelector('[data-tone="warn"]')).toBeInTheDocument();
    unmount();

    // 4. Empty state (zero hosts/sources)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          makeOverview({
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
            data_sources: [],
            connectors: [],
          }),
        ),
      ),
    );
    const emptyStore = createAppStore();
    emptyStore.dispatch(setToken('live-token'));
    emptyStore.dispatch(setDataMode('live'));
    const { unmount: unmountEmpty } = render(
      <Provider store={emptyStore}>
        <OverviewView />
      </Provider>,
    );
    expect(
      await screen.findByText(/Workspace: default · 0 active hosts \(0 agent \/ 0 remote monitoring/i),
    ).toBeInTheDocument();
    unmountEmpty();
  });

  it('covers loading, partial, error, empty, and populated states on ConnectionsHubView', async () => {
    // 1. Partial state: sources succeed while connectors fail with 500
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/v1/connections/sources') {
          return jsonResponse({
            sources: [
              {
                id: 'src-partial',
                tenant_id: 'default',
                kind: 'postgres',
                name: 'Partial Live Postgres',
                endpoint_url: 'postgresql://pg.internal:5432/hb',
                secret_ref: 'prod/pg',
                has_secret: true,
                tls_mode: 'verify-full',
                allow_private: false,
                last_status: 'healthy',
                last_latency_ms: 3.1,
                last_checked_at: null,
              },
            ],
          });
        }
        if (url === '/api/v1/connections/connectors') {
          return jsonResponse({ detail: 'Connectors service down' }, 500, {
            'X-Request-ID': 'req-conn-partial',
          });
        }
        if (url === '/api/v1/telemetry/profiles') return jsonResponse({ profiles: [] });
        if (url === '/api/v1/telemetry/targets') return jsonResponse({ targets: [] });
        if (url === '/api/v1/telemetry/json-endpoints') return jsonResponse({ endpoints: [] });
        if (url === '/api/v1/connections/agents/enrollment-tokens') return jsonResponse({ tokens: [] });
        if (url === '/api/v1/connections/agents') return jsonResponse({ agents: [] });
        if (url === '/api/v1/connections/ai-engine') {
          return jsonResponse({
            provider: 'template',
            endpoint_url: '',
            model_name: '',
            secret_ref: '',
            has_secret: false,
            pii_masking_enabled: true,
            rag_enabled: true,
          });
        }
        if (url === '/api/v1/overview') {
          return jsonResponse({
            agent_footprint: { max_binary_mb: 7.0, max_rss_mb: 10.0, enrolled_agents: 0 },
          });
        }
        return jsonResponse({}, 404);
      }),
    );

    const store = createAppStore();
    store.dispatch(setToken('live-token'));
    store.dispatch(setDataMode('live'));

    const { unmount } = render(
      <Provider store={store}>
        <ConnectionsHubView />
      </Provider>,
    );

    expect(screen.getByRole('status', { name: /Loading add data and integrations/i })).toBeInTheDocument();
    expect(
      await screen.findByText('1 integration endpoint failed to load (Connectors)'),
    ).toBeInTheDocument();
    expect(screen.getByText('Request ID: req-conn-partial')).toBeInTheDocument();
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Storage & retention (admin)' }));
    expect(await screen.findByText('Partial Live Postgres')).toBeInTheDocument();
    unmount();

    // 2. Full error state: all endpoints return 500
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ detail: 'Gateway offline' }, 500, {
          'X-Request-ID': 'req-conn-all-500',
        }),
      ),
    );
    const errStore = createAppStore();
    errStore.dispatch(setToken('live-token'));
    errStore.dispatch(setDataMode('live'));
    const { unmount: unmountErr } = render(
      <Provider store={errStore}>
        <ConnectionsHubView />
      </Provider>,
    );
    const errAlert = await screen.findByRole('alert');
    expect(errAlert).toHaveAttribute('data-cause', 'server');
    expect(screen.getByText('Request ID: req-conn-all-500')).toBeInTheDocument();
    unmountErr();

    // 3. Empty state: all endpoints succeed with empty arrays
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/v1/connections/ai-engine') {
          return jsonResponse({
            provider: 'template',
            endpoint_url: '',
            model_name: '',
            secret_ref: '',
            has_secret: false,
            pii_masking_enabled: true,
            rag_enabled: true,
          });
        }
        if (url === '/api/v1/overview') {
          return jsonResponse({
            agent_footprint: { max_binary_mb: 7.0, max_rss_mb: 10.0, enrolled_agents: 0 },
          });
        }
        return jsonResponse({
          sources: [],
          connectors: [],
          profiles: [],
          targets: [],
          endpoints: [],
          tokens: [],
          agents: [],
        });
      }),
    );
    const emptyStore = createAppStore();
    emptyStore.dispatch(setToken('live-token'));
    emptyStore.dispatch(setDataMode('live'));
    render(
      <Provider store={emptyStore}>
        <ConnectionsHubView />
      </Provider>,
    );
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: /Loading add data and integrations/i })).not.toBeInTheDocument();
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Updated 0s ago')).toBeInTheDocument();
  });
});
