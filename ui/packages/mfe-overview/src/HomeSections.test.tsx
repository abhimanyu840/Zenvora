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
import { CompactFleetMap } from './components/CompactFleetMap';
import { DataFreshnessCard } from './components/DataFreshnessCard';
import { HealthSummaryStrip } from './components/HealthSummaryStrip';
import { NeedsAttentionCard } from './components/NeedsAttentionCard';
import { RecentChangesCard } from './components/RecentChangesCard';
import { SetupChecklistCard } from './components/SetupChecklistCard';
import { rankAttentionItems } from './homeApi';
import { OverviewView } from './OverviewView';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeOverview(overrides: Partial<OverviewResponse> = {}): OverviewResponse {
  return {
    tenant_id: 'acme-prod',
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
        name: 'ServiceNow CMDB',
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
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.location.hash = '#/home';
});

describe('Phase 25 (U4) Home Sections', () => {
  it('U4-01: HealthSummaryStrip renders 4 clickable cards with real counts and zero sparkline SVGs', () => {
    const onDataFlowingClick = vi.fn();
    const { container } = render(
      <HealthSummaryStrip
        activeHosts={640}
        onlineHosts={635}
        staleHosts={3}
        offlineHosts={2}
        agentHosts={480}
        agentlessHosts={160}
        openIncidents={2}
        incidentsBySeverity={{ critical: 1, warning: 1 }}
        firingRules={5}
        alertsTotal={41}
        metricsPerSec={22500}
        onDataFlowingClick={onDataFlowingClick}
      />,
    );

    const serversCard = screen.getByRole('link', { name: /Servers & devices: 635 of 640 online/i });
    expect(serversCard).toHaveAttribute('href', '#/servers');
    expect(serversCard).toHaveTextContent('635 / 640');

    const problemsCard = screen.getByRole('link', { name: /Open problems: 2/i });
    expect(problemsCard).toHaveAttribute('href', '#/problems');
    expect(problemsCard).toHaveTextContent('2');
    expect(problemsCard).toHaveTextContent('1 critical · 1 warning');

    const alertsCard = screen.getByRole('link', { name: /Alerts firing: 5/i });
    expect(alertsCard).toHaveAttribute('href', '#/alert-rules');
    expect(alertsCard).toHaveTextContent('5');

    const dataCard = screen.getByRole('link', { name: /Data flowing: Yes/i });
    expect(dataCard).toHaveAttribute('href', '#/integrations');
    expect(dataCard).toHaveTextContent('Yes');
    fireEvent.click(dataCard);
    expect(onDataFlowingClick).toHaveBeenCalledTimes(1);

    // Only UI icons (<svg data-icon="...">) are permitted — zero sparkline SVGs
    expect(container.querySelectorAll('svg:not([data-icon])')).toHaveLength(0);
  });

  it('U4-02: rankAttentionItems ranks by priority and NeedsAttentionCard shows ISO hover title + Acknowledge action', () => {
    const nowMs = Date.parse('2026-12-06T12:00:00Z');
    const ranked = rankAttentionItems({
      nowMs,
      incidents: [
        {
          id: 'inc-warn',
          title: 'Elevated latency',
          severity: 'warning',
          status: 'open',
          created_at: '2026-12-06T11:50:00Z',
        },
        {
          id: 'inc-crit',
          title: 'Primary DB down',
          severity: 'critical',
          status: 'open',
          created_at: '2026-12-06T11:55:00Z',
        },
      ],
      hosts: [
        {
          host_id: 'host-stale',
          status: 'stale',
          last_seen: '2026-12-06T11:40:00Z',
        },
        {
          host_id: 'host-offline',
          status: 'offline',
          last_seen: '2026-12-06T11:45:00Z',
        },
      ],
      dataSources: [
        {
          id: 'ds-deg',
          kind: 'kafka',
          name: 'Kafka Bus',
          status: 'degraded',
          latency_ms: 21.4,
          last_checked_at: '2026-12-06T11:59:00Z',
        },
      ],
      connectors: [],
      tokens: [
        {
          id: 'tok-exp',
          name: 'CI Token',
          expires_at: '2026-12-10T12:00:00Z',
        },
      ],
    });

    expect(ranked.map((item) => item.id)).toEqual([
      'incident:inc-crit',
      'host:host-offline',
      'incident:inc-warn',
      'host:host-stale',
      'source:ds-deg',
      'token:tok-exp',
    ]);

    const onAcknowledge = vi.fn();
    render(<NeedsAttentionCard items={ranked} onAcknowledge={onAcknowledge} />);

    const isoBadge = screen.getByTitle('2026-12-06T11:55:00.000Z');
    expect(isoBadge).toBeInTheDocument();

    const ackButtons = screen.getAllByRole('button', { name: 'Acknowledge' });
    expect(ackButtons).toHaveLength(2);
    fireEvent.click(ackButtons[0]!);
    expect(onAcknowledge).toHaveBeenCalledWith('inc-crit');
  });

  it('U4-03: RecentChangesCard handles ok, forbidden (403), and empty states honestly', () => {
    const { rerender } = render(
      <RecentChangesCard
        status="ok"
        items={[
          {
            id: 'chg-1',
            actor: 'ops@acme.local',
            action: 'updated',
            resourceType: 'alert_rule',
            resourceId: 'cpu-high',
            createdAt: '2026-12-06T11:30:00Z',
          },
        ]}
      />,
    );
    expect(screen.getByText('alert_rule (cpu-high)')).toBeInTheDocument();
    expect(screen.getByText(/by ops@acme\.local/i)).toBeInTheDocument();
    expect(screen.getByTitle('2026-12-06T11:30:00.000Z')).toBeInTheDocument();

    rerender(<RecentChangesCard status="forbidden" items={[]} />);
    expect(
      screen.getByText('Audit activity is visible to auditors and administrators.'),
    ).toBeInTheDocument();

    rerender(<RecentChangesCard status="empty" items={[]} />);
    expect(screen.getByText('No recent changes recorded.')).toBeInTheDocument();
  });

  it('U4-04: SetupChecklistCard collapses to "Setup 4/6" chip when completedCount >= 4 and expands on click', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/v1/alerts/rules') {
          return jsonResponse({ rules: [{ id: 'r1' }] });
        }
        if (url === '/api/v1/alerts/webhooks') {
          return jsonResponse({ webhooks: [{ id: 'w1' }] });
        }
        if (url === '/api/v1/auth/tokens') {
          return jsonResponse({ tokens: [] });
        }
        return jsonResponse({}, 404);
      }),
    );

    const store = createAppStore();
    render(
      <Provider store={store}>
        <SetupChecklistCard
          overview={makeOverview({
            active_hosts: 5,
            connectors: [],
            ai_engine: {
              provider: 'ollama-local',
              model_name: 'llama3.1:8b',
              pii_masking_enabled: true,
              rag_enabled: true,
              status: 'healthy',
            },
          })}
          dataMode="live"
          token="live-token"
          onDismiss={vi.fn()}
        />
      </Provider>,
    );

    expect(await screen.findByTestId('setup-checklist-chip')).toBeInTheDocument();
    expect(screen.getByText('Setup 4/6')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Expand checklist' }));
    expect(await screen.findByText('Workspace setup checklist')).toBeInTheDocument();
    expect(screen.getByText('Add your first server')).toBeInTheDocument();
  });

  it('U4-06: CompactFleetMap returns null when activeHosts === 0 and renders 2D summary when activeHosts > 0', () => {
    const { container, rerender } = render(
      <CompactFleetMap
        activeHosts={0}
        onlineHosts={0}
        staleHosts={0}
        offlineHosts={0}
        agentHosts={0}
        agentlessHosts={0}
      />,
    );
    expect(container).toBeEmptyDOMElement();

    rerender(
      <CompactFleetMap
        activeHosts={10}
        onlineHosts={8}
        staleHosts={1}
        offlineHosts={1}
        agentHosts={7}
        agentlessHosts={3}
      />,
    );
    expect(screen.getByTestId('compact-fleet-map')).toBeInTheDocument();
    expect(screen.getByText('10 total')).toBeInTheDocument();
    expect(screen.getByText('7 agent · 3 remote monitoring')).toBeInTheDocument();
  });

  it('U4-07: DataFreshnessCard shows Data flowing and expands per-source breakdown on click', () => {
    const overview = makeOverview();
    render(
      <DataFreshnessCard
        metricsPerSec={overview.metrics_per_sec}
        activeHosts={overview.active_hosts}
        onlineHosts={overview.online_hosts ?? 0}
        staleHosts={overview.stale_hosts ?? 0}
        lastFetchedAt={Date.parse('2026-12-06T07:05:00Z')}
        latestHostSeenAt="2026-12-06T07:04:00Z"
        dataSources={overview.data_sources}
        connectors={overview.connectors}
        dataMode="live"
      />,
    );

    expect(screen.getByTestId('data-freshness-card')).toBeInTheDocument();
    expect(screen.queryByText('ClickHouse Primary')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Per-source breakdown' }));
    expect(screen.getByText('Last ingest')).toBeInTheDocument();
    expect(screen.getByText('22,500 metrics/s')).toBeInTheDocument();
    expect(screen.getByText('ClickHouse Primary')).toBeInTheDocument();
    expect(screen.getByText('ServiceNow CMDB')).toBeInTheDocument();
  });

  it('U4-05, U4-06, U4-09: OverviewView omits fake Service Health/3D Twin and persists Customize Home to localStorage', async () => {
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

    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();

    // U4-05 & U4-06: No fake Service Health/SLO rows and no 3D Fleet Cluster Twin
    expect(screen.queryByText(/Service Health/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Fleet Cluster Twin/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/BabylonFleetTwin/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('compact-fleet-map')).toBeInTheDocument();

    // U4-09: Customize Home toggles section visibility and persists to localStorage
    fireEvent.click(screen.getByRole('button', { name: 'Customize Home' }));
    const panel = screen.getByTestId('customize-home-panel');
    expect(panel).toBeInTheDocument();

    const fleetCheckbox = screen.getByRole('checkbox', { name: 'Fleet summary' });
    expect(fleetCheckbox).toBeChecked();
    fireEvent.click(fleetCheckbox);

    await waitFor(() => {
      expect(screen.queryByTestId('compact-fleet-map')).not.toBeInTheDocument();
    });

    const persisted = window.localStorage.getItem('zenvora.homeSections.default');
    expect(persisted).not.toBeNull();
    expect(JSON.parse(persisted!).fleetSummary).toBe(false);
  });

  it('U4-10: Empty live workspace renders EmptyWorkspaceHero without fake KPIs or CompactFleetMap', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/v1/overview') {
          return jsonResponse(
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
          );
        }
        return jsonResponse({
          incidents: [],
          hosts: [],
          tokens: [],
          logs: [],
          rules: [],
          webhooks: [],
        });
      }),
    );

    const store = createAppStore();
    store.dispatch(setToken('live-token'));
    store.dispatch(setDataMode('live'));

    render(
      <Provider store={store}>
        <OverviewView />
      </Provider>,
    );

    const hero = await screen.findByTestId('empty-workspace-hero');
    expect(hero).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add your first server' })).toHaveAttribute(
      'href',
      '#/integrations?wizard=add-server',
    );
    expect(screen.queryByTestId('health-summary-strip')).not.toBeInTheDocument();
    expect(screen.queryByTestId('compact-fleet-map')).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.click(hero.querySelector('button')!);
    });
    expect(store.getState().uiShell.dataMode).toBe('demo');
  });
});
