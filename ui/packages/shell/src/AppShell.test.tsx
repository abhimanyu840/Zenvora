import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from './layout/AppShell';
import { apiFetch, ApiError } from './api/client';
import { createAppStore } from './store/store';
import { openHelpDrawer, routeFromHash, startTour } from './store/uiShellSlice';
import {
  MAX_CHART_POINTS,
  type MetricPoint,
  type StreamStatus,
} from '@zenvora/mfe-metrics';
import * as metricsApi from '@zenvora/mfe-metrics';

const mockChartInstance = {
  setOption: vi.fn(),
  resize: vi.fn(),
  dispose: vi.fn(),
};

vi.mock('echarts', () => ({
  init: vi.fn(() => mockChartInstance),
  graphic: {
    LinearGradient: vi.fn(),
  },
}));

vi.mock('@microsoft/fetch-event-source', () => ({
  fetchEventSource: vi.fn(async () => undefined),
}));

const mockCyInstance = {
  on: vi.fn(),
  getElementById: vi.fn(() => ({ select: vi.fn() })),
  style: vi.fn(() => ({
    fromJson: vi.fn(() => ({ update: vi.fn() })),
  })),
  destroy: vi.fn(),
};

vi.mock('cytoscape', () => ({
  default: vi.fn(() => mockCyInstance),
}));

class MockResizeObserver {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderShell(initialEntry = '/metrics') {
  const testStore = createAppStore();
  const result = render(
    <Provider store={testStore}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <AppShell />
      </MemoryRouter>
    </Provider>,
  );
  return { ...result, store: testStore };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.location.hash = '#/metrics';
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/v1/metrics/query')) {
        return jsonResponse({
          points: [
            {
              timestamp: '2026-12-05T08:00:00Z',
              value: 42.5,
              host_id: 'dev-host-01',
              metric_name: 'system.cpu.utilization',
              unit: '%',
            },
          ],
        });
      }
      if (url.startsWith('/api/v1/hosts')) {
        return jsonResponse({
          hosts: [
            {
              host_id: 'edge-node-02',
              last_seen: '2026-12-05T10:00:00Z',
              series_count: 420,
              metrics_per_sec: 25.0,
              source: 'agent',
              status: 'online',
            },
          ],
        });
      }
      if (url.startsWith('/api/v1/logs/query')) {
        return jsonResponse({
          logs: [
            {
              timestamp: '2026-12-05T10:01:00Z',
              host_id: 'edge-node-02',
              severity: 'ERROR',
              body: '<script>alert(1)</script> disk full',
            },
          ],
        });
      }
      if (url.startsWith('/api/v1/alerts/rules')) {
        return jsonResponse({
          rules: [
            {
              id: 'rule-1',
              name: 'High CPU',
              metric_name: 'system.cpu.utilization',
              aggregation: 'avg',
              operator: '>',
              threshold: 85,
              window_seconds: 300,
              severity: 'critical',
              enabled: true,
            },
          ],
        });
      }
      if (url === '/api/v1/incidents/inc-1/rca') {
        return jsonResponse({
          incident_id: 'inc-1',
          root_cause_entity_id: 'db-primary-01',
          llm_provider: 'deterministic',
          llm_summary: 'Upstream DB lock saturation [ev:metric:db-primary-01:cpu] <img src=x onerror=alert(1)>',
          cited_evidence_ids: ['ev:metric:db-primary-01:cpu'],
          evidence_ids: ['ev:metric:db-primary-01:cpu'],
          candidates: [
            {
              entity_id: 'db-primary-01',
              entity_name: 'db-primary-01',
              entity_type: 'database',
              score: 0.94,
              topology_hop: 1,
              topology_path: ['edge-node-02', 'db-primary-01'],
              z_score: 4.2,
              ewma_score: 3.1,
              change_correlated: true,
              evidence_ids: ['ev:metric:db-primary-01:cpu'],
            },
          ],
          evidence_items: [
            {
              evidence_id: 'ev:metric:db-primary-01:cpu',
              kind: 'metric',
              entity_id: 'db-primary-01',
              summary: 'CPU z-score 4.20 over baseline',
              score_contribution: 0.65,
            },
          ],
        });
      }
      if (url.startsWith('/api/v1/incidents')) {
        return jsonResponse({
          incidents: [
            {
              id: 'inc-1',
              title: 'CPU saturation on edge-node-02',
              severity: 'critical',
              status: 'open',
              host_id: 'edge-node-02',
              created_at: '2026-12-05T10:02:00Z',
            },
          ],
        });
      }
      if (url === '/api/v1/topology') {
        return jsonResponse({
          nodes: [
            {
              id: 'topo-node-1',
              label: 'edge-node-02',
              entity_type: 'host',
              external_id: 'edge-node-02',
              severity: 'critical',
              incident_count: 1,
            },
          ],
          edges: [],
          incidents: [],
        });
      }
      if (url === '/api/v1/topology/cmdb-diff') {
        return jsonResponse({
          monitored_missing_from_cmdb: [],
          cmdb_unmonitored: [],
          matched_count: 1,
        });
      }
      if (url === '/api/v1/resolution/candidates') {
        return jsonResponse({
          candidates: [],
          merge_links: [],
        });
      }
      if (url.startsWith('/api/v1/connections/')) {
        return jsonResponse({ items: [] });
      }
      if (url.startsWith('/api/v1/telemetry/')) {
        return jsonResponse({ items: [] });
      }
      if (url === '/api/v1/overview') {
        return jsonResponse({
          tenant_id: 'default',
          active_hosts: 42,
          online_hosts: 40,
          stale_hosts: 1,
          offline_hosts: 1,
          agent_hosts: 30,
          agentless_hosts: 12,
          metrics_per_sec: 12500,
          open_incidents: 1,
          firing_rules: 0,
          alerts_total: 4,
          noise_reduction_ratio: 0.85,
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
            release_binary_mb: 2.75,
            idle_rss_mb: 7.36,
            enrolled_agents: 30,
          },
        });
      }
      return jsonResponse({}, 404);
    }),
  );
});

describe('Zenvora MFE Console', () => {
  it('toggles Dark / Light theme via profile menu and persists to localStorage', async () => {
    renderShell();
    const shell = screen.getByTestId('app-shell');
    expect(shell).toHaveAttribute('data-theme', 'dark');

    fireEvent.click(screen.getByRole('button', { name: /Workspace authentication menu/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Switch to light theme' }));
    expect(shell).toHaveAttribute('data-theme', 'light');
    expect(window.localStorage.getItem('zenvora.themeMode')).toBe('light');

    fireEvent.click(screen.getByRole('button', { name: /Workspace authentication menu/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Switch to dark theme' }));
    expect(shell).toHaveAttribute('data-theme', 'dark');
    expect(window.localStorage.getItem('zenvora.themeMode')).toBe('dark');

    await waitFor(() => {
      expect(screen.getByTestId('metric-chart')).toBeInTheDocument();
    });
  });

  it('shows ChartSkeleton while loading and caps SSE points at MAX_CHART_POINTS', async () => {
    let resolveFetch!: (res: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/v1/metrics/query')) {
          return new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          });
        }
        return Promise.resolve(jsonResponse({}));
      }),
    );

    const streamSpy = vi
      .spyOn(metricsApi, 'streamMetrics')
      .mockImplementation(async () => undefined);

    renderShell();
    expect(await screen.findByTestId('chart-skeleton')).toBeInTheDocument();

    const initialPoints: MetricPoint[] = Array.from({ length: MAX_CHART_POINTS }, (_, idx) => ({
      timestamp: new Date(1700000000000 + idx * 1000).toISOString(),
      value: idx % 100,
      host_id: 'dev-host-01',
      metric_name: 'system.cpu.utilization',
      unit: '%',
    }));

    await act(async () => {
      resolveFetch(jsonResponse({ points: initialPoints }));
    });

    await waitFor(() => {
      expect(screen.getByTestId('metric-chart')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Show technical details/i }));
    expect(screen.getByText(new RegExp(`${MAX_CHART_POINTS} samples`))).toBeInTheDocument();
    streamSpy.mockRestore();

    // Verify slice cap on additional sample
    const store = createAppStore();
    store.dispatch(metricsApi.setBackfill(initialPoints));
    store.dispatch(
      metricsApi.appendSample({
        timestamp: new Date(1700000000000 + (MAX_CHART_POINTS + 1) * 1000).toISOString(),
        value: 88.8,
        host_id: 'dev-host-01',
        metric_name: 'system.cpu.utilization',
        unit: '%',
      }),
    );
    store.dispatch(metricsApi.setStreamStatus('live' satisfies StreamStatus));
    expect(store.getState().metrics?.points.length).toBe(MAX_CHART_POINTS);
  });

  it('navigates lazily to Host Inventory, Log Explorer (XSS-safe), Alert Rules, and Incidents', async () => {
    renderShell();

    // Hosts MFE
    fireEvent.click(screen.getByRole('link', { name: 'Servers & Devices' }));
    expect(await screen.findByText('edge-node-02', {}, { timeout: 5000 })).toBeInTheDocument();

    // Drill down to Logs MFE via Host Drawer
    const edgeRow = (await screen.findByText('edge-node-02', {}, { timeout: 5000 })).closest('tr');
    expect(edgeRow).not.toBeNull();
    fireEvent.click(edgeRow!);
    fireEvent.click(screen.getByRole('button', { name: 'Open Logs' }));
    expect(
      await screen.findByText('<script>alert(1)</script> disk full', {}, { timeout: 5000 }),
    ).toBeInTheDocument();

    // Alert Rules MFE (badge hidden when firing_rules === 0)
    expect(screen.queryByTestId('nav-badge-alerts')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Alert Rules' }));
    expect(await screen.findByText('High CPU', {}, { timeout: 5000 })).toBeInTheDocument();

    // Incidents MFE & AI Evidence Drawer (badge reflects open_incidents === 1)
    expect(screen.getByTestId('nav-badge-incidents')).toHaveTextContent('1');
    fireEvent.click(screen.getByRole('link', { name: /Problems/ }));
    expect(
      (await screen.findAllByText('CPU saturation on edge-node-02', {}, { timeout: 5000 })).length,
    ).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'AI Evidence' }));
    expect(
      await screen.findByRole('dialog', { name: 'AI Root Cause Evidence' }),
    ).toBeInTheDocument();
    expect(await screen.findByText(/db-primary-01 \(database\)/)).toBeInTheDocument();
    expect(screen.getByText(/<img src=x onerror=alert\(1\)>/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    // Topology MFE
    fireEvent.click(screen.getByRole('link', { name: 'Service Map' }));
    expect(await screen.findByRole('heading', { name: 'Service Map' })).toBeInTheDocument();
    expect(await screen.findByTestId('topology-graph')).toBeInTheDocument();

    // Admin MFE (#/admin -> /admin/users)
    expect(routeFromHash('#/admin')).toBe('admin');
    fireEvent.click(screen.getByRole('link', { name: 'Users & Access' }));
    expect(
      await screen.findByText(/Users, access, entity resolution/),
    ).toBeInTheDocument();

    // Connections Hub MFE (#/connections -> /integrations)
    expect(routeFromHash('#/connections')).toBe('connections');
    fireEvent.click(screen.getByRole('link', { name: 'Add Data / Integrations' }));
    expect(
      await screen.findByRole('heading', { name: 'Add Data / Integrations' }, { timeout: 5000 }),
    ).toBeInTheDocument();
  }, 15000);

  it('collapses and expands left rail via Toggle navigation rail and persists to localStorage', async () => {
    const { store } = renderShell();
    const rail = screen.getByRole('complementary', { name: 'Workspace navigation rail' });
    const toggleBtn = screen.getByRole('button', { name: /Collapse Sidebar|Expand navigation rail/i });

    expect(rail).toHaveAttribute('data-collapsed', 'false');
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(toggleBtn);
    expect(rail).toHaveAttribute('data-collapsed', 'true');
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    expect(store.getState().uiShell.railCollapsed).toBe(true);
    expect(window.localStorage.getItem('zenvora.railCollapsed')).toBe('true');

    fireEvent.click(toggleBtn);
    expect(rail).toHaveAttribute('data-collapsed', 'false');
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    expect(store.getState().uiShell.railCollapsed).toBe(false);
    expect(window.localStorage.getItem('zenvora.railCollapsed')).toBe('false');

    await waitFor(() => {
      expect(screen.getByTestId('metric-chart')).toBeInTheDocument();
    });
  });

  it('switches tenant workspace via PopoverMenu and persists activeTenantId to localStorage', async () => {
    const { store } = renderShell();
    const trigger = screen.getAllByRole('button', { name: /Switch workspace/i })[1];
    const popoverId = trigger.getAttribute('popovertarget');
    expect(popoverId).toBeTruthy();

    fireEvent.click(trigger);
    const popoverPanel = document.getElementById(popoverId!) as HTMLElement;
    expect(popoverPanel).toHaveAttribute('data-popover-open', 'true');

    fireEvent.click(screen.getByRole('menuitem', { name: /EMEA Core Banking/ }));
    expect(store.getState().uiShell.activeTenantId).toBe('emea-core');
    expect(window.localStorage.getItem('zenvora.activeTenantId')).toBe('emea-core');
    expect(document.getElementById(popoverId!)).toBeNull();
    expect(trigger).toHaveTextContent('EMEA Core Banking');

    await waitFor(() => {
      expect(screen.getByTestId('metric-chart')).toBeInTheDocument();
    });
  });

  it('opens CommandPalette on Ctrl+K, filters for Service Map, and navigates on Enter', async () => {
    const { store } = renderShell();

    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const dialog = await screen.findByRole('dialog', { name: 'Command palette' });
    expect(dialog).toHaveAttribute('open');
    expect(store.getState().uiShell.commandPaletteOpen).toBe(true);

    const searchInput = screen.getByRole('combobox', { name: 'Search commands' });
    fireEvent.change(searchInput, { target: { value: 'Service Map' } });
    expect(screen.getByRole('option', { name: /Service Map/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Servers & Devices/ })).not.toBeInTheDocument();

    fireEvent.keyDown(searchInput, { key: 'Enter' });

    expect(await screen.findByRole('heading', { name: 'Service Map' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Service Map' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument();
    });
    expect(store.getState().uiShell.commandPaletteOpen).toBe(false);
  });

  it('does not render Pitch Demo toggle or Demos sidebar section', async () => {
    renderShell();
    expect(screen.queryByRole('button', { name: 'Pitch Demo' })).not.toBeInTheDocument();
    expect(screen.queryByText('Demos')).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByTestId('metric-chart')).toBeInTheDocument();
    });
  });

  it('formats FastAPI 422 detail arrays in apiFetch without [object Object]', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          {
            detail: [
              { loc: ['body', 'secret_ref'], msg: 'secret_ref must not contain inline Bearer token' },
              { loc: ['body', 'endpoint_url'], msg: 'URL must not contain userinfo' },
            ],
          },
          422,
        ),
      ),
    );

    await expect(apiFetch('/api/v1/connections/sources', 'test-token')).rejects.toThrow(ApiError);
    await expect(apiFetch('/api/v1/connections/sources', 'test-token')).rejects.toThrow(
      'HTTP 422: body.secret_ref: secret_ref must not contain inline Bearer token; body.endpoint_url: URL must not contain userinfo',
    );
  });

  it('mounts #/overview lazily (redirecting to #/home) and renders Home', async () => {
    renderShell('/overview');
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();
  });

  it('enters NOC Wallboard mode, hides chrome, and renders wallboard-hud', async () => {
    const { store } = renderShell('/overview');
    await screen.findByRole('heading', { name: 'Home' });
    expect(screen.getByRole('complementary', { name: 'Workspace navigation rail' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Workspace authentication menu/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Wallboard' }));

    expect(store.getState().uiShell.wallboardActive).toBe(true);
    expect(
      screen.queryByRole('complementary', { name: 'Workspace navigation rail' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Workspace authentication menu/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('wallboard-hud')).toBeInTheDocument();
  });

  it('auto-rotates NOC Wallboard across 4 routes with Pause/Resume and interval switching', async () => {
    renderShell('/overview');
    await screen.findByRole('heading', { name: 'Home' });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Wallboard' }));
      expect(screen.getByTestId('wallboard-hud')).toHaveTextContent('Home');

      // Default 30s interval: /home -> /service-map
      act(() => {
        vi.advanceTimersByTime(30000);
      });
      expect(screen.getByTestId('wallboard-hud')).toHaveTextContent('Service Map');

      // Pause stops rotation
      fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
      act(() => {
        vi.advanceTimersByTime(30000);
      });
      expect(screen.getByTestId('wallboard-hud')).toHaveTextContent('Service Map');

      // Resume & switch to 15s interval: /service-map -> /problems -> /metrics -> /home
      fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
      fireEvent.click(screen.getByRole('button', { name: '15s' }));

      await act(async () => {
        vi.advanceTimersByTime(15000);
      });
      await waitFor(() => {
        expect(screen.getByTestId('wallboard-hud')).toHaveTextContent('Problems');
      });

      await act(async () => {
        vi.advanceTimersByTime(15000);
      });
      await waitFor(() => {
        expect(screen.getByTestId('wallboard-hud')).toHaveTextContent('Metrics');
      });

      await act(async () => {
        vi.advanceTimersByTime(15000);
      });
      await waitFor(() => {
        expect(screen.getByTestId('wallboard-hud')).toHaveTextContent('Home');
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('exits NOC Wallboard on Escape key and Exit Wallboard button', async () => {
    const { store } = renderShell('/overview');
    await screen.findByRole('heading', { name: 'Home' });

    fireEvent.click(screen.getByRole('button', { name: 'Wallboard' }));
    expect(screen.getByTestId('wallboard-hud')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(store.getState().uiShell.wallboardActive).toBe(false);
    expect(screen.queryByTestId('wallboard-hud')).not.toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Workspace navigation rail' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Workspace authentication menu/i })).toBeInTheDocument();

    // Re-enter and exit via HUD button
    fireEvent.click(await screen.findByRole('button', { name: 'Wallboard' }));
    expect(screen.getByTestId('wallboard-hud')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Exit Wallboard/ }));
    expect(store.getState().uiShell.wallboardActive).toBe(false);
    expect(screen.queryByTestId('wallboard-hud')).not.toBeInTheDocument();
  });

  it('opens InContextHelpDrawer with offline SVG and navigates to #/help/guides', async () => {
    const { store } = renderShell('/overview');
    await screen.findByRole('heading', { name: 'Home' });

    act(() => {
      store.dispatch(openHelpDrawer('problems'));
    });

    const drawer = await screen.findByTestId('in-context-help-drawer');
    expect(drawer).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'About Problems' })).toBeInTheDocument();
    expect(drawer.querySelector('svg')).toBeInTheDocument();
    expect(drawer.innerHTML).not.toMatch(/https?:\/\//i);

    fireEvent.click(screen.getByRole('link', { name: 'Open full guide' }));
    expect(store.getState().uiShell.helpDrawerTopic).toBeNull();
    expect(await screen.findByRole('heading', { level: 2, name: 'Help' })).toBeInTheDocument();
  });

  it('steps through 6-stop GuidedTourOverlay and closes on Finish or Skip', async () => {
    const { store } = renderShell('/overview');
    await screen.findByRole('heading', { name: 'Home' });

    act(() => {
      store.dispatch(startTour());
    });

    const overlay = await screen.findByTestId('guided-tour-overlay');
    expect(overlay).toBeInTheDocument();
    expect(screen.getByText('Step 1 of 6')).toBeInTheDocument();
    expect(overlay.querySelector('[data-testid="zenvora-logo"]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Step 2 of 6')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByText('Step 1 of 6')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }));
    expect(store.getState().uiShell.tourOpen).toBe(false);
    expect(screen.queryByTestId('guided-tour-overlay')).not.toBeInTheDocument();
  });
});
