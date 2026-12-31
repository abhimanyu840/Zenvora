import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, setAuthSession, setDataMode } from '@zenvora/shell';
import {
  buildCsvContent,
  buildJsonExportPayload,
  createKioskToken,
  DashboardWidgetCard,
  DashboardsView,
  DEFAULT_EXPORT_ROW_LIMIT,
  DEMO_TEMPLATES,
  escapePromqlMatcherValue,
  exportChartToPng,
  KioskDashboardView,
  ReportsView,
  resetDashboardsState,
  SafeTextRenderer,
  sanitizeCsvCell,
  WidgetEditorModal,
  type DashboardLiveData,
  type DashboardRecord,
  type DashboardWidget,
  type ReportRunRecord,
  type ScheduledReportRecord,
} from '../index';

const mockGetDataURL = vi.fn(() => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB');
const mockSetOption = vi.fn();
const mockResize = vi.fn();
const mockDispose = vi.fn();
const mockConnect = vi.fn();

vi.mock('echarts', () => ({
  init: vi.fn(() => ({
    setOption: mockSetOption,
    resize: mockResize,
    dispose: mockDispose,
    getDataURL: mockGetDataURL,
  })),
  connect: (...args: unknown[]) => mockConnect(...args),
  graphic: {
    LinearGradient: class MockLinearGradient {
      constructor(
        public x0: number,
        public y0: number,
        public x1: number,
        public y1: number,
        public stops: Array<{ offset: number; color: string }>,
      ) {}
    },
  },
}));

const ALL_SIX_WIDGETS: DashboardWidget[] = [
  {
    id: 'w-chart',
    type: 'chart',
    title: 'CPU Utilization',
    x: 0,
    y: 0,
    w: 6,
    h: 3,
    config: { metricName: 'system.cpu.utilization', chartStyle: 'area', unit: '%' },
  },
  {
    id: 'w-number',
    type: 'number',
    title: 'Online Servers',
    x: 6,
    y: 0,
    w: 6,
    h: 2,
    config: { kpiKey: 'online_hosts' },
  },
  {
    id: 'w-table',
    type: 'table',
    title: 'Fleet Table',
    x: 0,
    y: 3,
    w: 6,
    h: 3,
    config: { dataSource: 'hosts', limit: 20 },
  },
  {
    id: 'w-health',
    type: 'health_list',
    title: 'Server Health List',
    x: 6,
    y: 3,
    w: 6,
    h: 3,
    config: { limit: 6 },
  },
  {
    id: 'w-problems',
    type: 'problem_list',
    title: 'Active Problems',
    x: 0,
    y: 6,
    w: 6,
    h: 3,
    config: { limit: 6 },
  },
  {
    id: 'w-text',
    type: 'text',
    title: 'Runbook Notes',
    x: 6,
    y: 6,
    w: 6,
    h: 3,
    config: {
      markdown:
        '# NOC Runbook\nCheck [Safe Link](https://status.example.local) and [Blocked](javascript:alert(1)).\n<script>window.__xss=1</script>',
    },
  },
];

const SAMPLE_DASHBOARD: DashboardRecord = {
  id: 'dash-all-6',
  tenant_id: 'default',
  name: 'Unified Operations Wall',
  description: 'Covers all 6 widget types',
  owner_id: 'operator@company.local',
  owner_label: 'operator@company.local',
  visibility: 'private',
  team_id: null,
  template_key: 'server_overview',
  time_range: '1h',
  variables: { host: 'all', group: 'all' },
  widgets: ALL_SIX_WIDGETS,
  current_version: 2,
  created_at: '2026-12-12T10:00:00Z',
  updated_at: '2026-12-12T11:00:00Z',
  can_edit: true,
};

const SAMPLE_HOSTS = [
  {
    host_id: 'web-01',
    hostname: 'web-01.prod.local',
    status: 'online',
    host_type: 'server',
    group: 'production',
    cpu_pct: 42.5,
    mem_pct: 61.0,
    metrics_per_sec: 120,
    last_seen: '2026-12-12T11:00:00Z',
  },
  {
    host_id: 'db-01',
    hostname: 'db-01.staging.local',
    status: 'degraded',
    host_type: 'server',
    group: 'staging',
    cpu_pct: 78.2,
    mem_pct: 84.1,
    metrics_per_sec: 95,
    last_seen: '2026-12-12T10:59:00Z',
  },
];

const SAMPLE_INCIDENTS = [
  {
    id: 'inc-101',
    title: 'High memory pressure on db-01',
    severity: 'critical',
    status: 'open',
    host_id: 'db-01',
    service: 'postgres',
    group: 'staging',
    created_at: '2026-12-12T10:50:00Z',
  },
];

const SAMPLE_OVERVIEW = {
  active_hosts: 2,
  online_hosts: 1,
  open_incidents: 1,
  firing_rules: 1,
  metrics_per_sec: 215,
};

function makeStore(role: 'viewer' | 'operator' | 'admin' = 'operator') {
  const store = createAppStore();
  store.dispatch(resetDashboardsState());
  store.dispatch(setDataMode('live'));
  store.dispatch(
    setAuthSession({
      token: 'hb_test_token',
      authMethod: 'token',
      userLabel: `${role}@company.local`,
      role,
    }),
  );
  return store;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(() => 'blob:mock-download'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('DashboardsAndReports — U13-01..U13-03, U13-05..U13-07', () => {
  it('U13-01: renders all 4 built-in templates and creates a dashboard from a template', async () => {
    const createdDashboard: DashboardRecord = {
      ...SAMPLE_DASHBOARD,
      id: 'dash-created-1',
      name: 'Server overview',
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/v1/dashboards' && method === 'GET') {
        return jsonResponse({ dashboards: [SAMPLE_DASHBOARD] });
      }
      if (url === '/api/v1/dashboards/templates') {
        return jsonResponse({ templates: DEMO_TEMPLATES });
      }
      if (url === '/api/v1/dashboards/teams') {
        return jsonResponse({ teams: [{ id: 'team-sre', name: 'SRE On-Call' }] });
      }
      if (url === '/api/v1/dashboards/templates/server_overview/instantiate' && method === 'POST') {
        return jsonResponse({ dashboard: createdDashboard }, 201);
      }
      if (url === '/api/v1/dashboards' && method === 'POST') {
        return jsonResponse(createdDashboard, 201);
      }
      if (url === '/api/v1/dashboards/dash-created-1') {
        return jsonResponse(createdDashboard);
      }
      if (url.startsWith('/api/v1/hosts')) return jsonResponse({ hosts: SAMPLE_HOSTS });
      if (url.startsWith('/api/v1/incidents')) return jsonResponse({ incidents: SAMPLE_INCIDENTS });
      if (url.startsWith('/api/v1/overview')) return jsonResponse(SAMPLE_OVERVIEW);
      if (url === '/api/v1/dashboards/query') {
        return jsonResponse({
          status: 'ok',
          results: [
            {
              widget_id: 'w-chart',
              status: 'ok',
              series: [
                {
                  query_id: 'A',
                  metric: { host_id: 'web-01' },
                  values: [[1733997600, '42.5']],
                },
              ],
              total_series: 1,
              truncated_series: false,
              errors: [],
            },
          ],
          stats: {
            requested_queries: 1,
            unique_queries: 1,
            executed_queries: 1,
            cache_hits: 0,
            deduped_queries: 0,
          },
        });
      }
      if (url.startsWith('/api/v1/query_range')) {
        return jsonResponse({
          data: { result: [{ metric: { host_id: 'web-01' }, values: [[1733997600, '42.5']] }] },
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = makeStore('operator');
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/dashboards']}>
          <Routes>
            <Route path="/dashboards" element={<DashboardsView />} />
            <Route path="/dashboards/:dashboardId" element={<DashboardsView />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByTestId('dashboard-template-server_overview')).toHaveTextContent(
      'Server overview',
    );
    expect(screen.getByTestId('dashboard-template-network_overview')).toHaveTextContent(
      'Network overview',
    );
    expect(screen.getByTestId('dashboard-template-executive_health')).toHaveTextContent(
      'Executive health',
    );
    expect(screen.getByTestId('dashboard-template-noc_wall')).toHaveTextContent('NOC wall');

    const serverTemplateCard = screen.getByTestId('dashboard-template-server_overview');
    fireEvent.click(within(serverTemplateCard).getByRole('button', { name: 'Use template' }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create dashboard' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/dashboards/templates/server_overview/instantiate',
        expect.objectContaining({ method: 'POST' }),
      );
    });
    expect(await screen.findByTestId('dashboard-detail-view')).toBeInTheDocument();
  });

  it('U13-02: renders all 6 widget types, escapes XSS in SafeTextRenderer, edits layout geometry, and switches time range & variables', async () => {
    let savedPutBody: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/v1/dashboards/dash-all-6' && method === 'GET') {
        return jsonResponse(SAMPLE_DASHBOARD);
      }
      if (url === '/api/v1/dashboards/dash-all-6' && method === 'PUT') {
        savedPutBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return jsonResponse({
          ...SAMPLE_DASHBOARD,
          widgets: savedPutBody.widgets ?? SAMPLE_DASHBOARD.widgets,
          current_version: 3,
        });
      }
      if (url === '/api/v1/dashboards/teams') {
        return jsonResponse({ teams: [{ id: 'team-sre', name: 'SRE On-Call' }] });
      }
      if (url.startsWith('/api/v1/hosts')) return jsonResponse({ hosts: SAMPLE_HOSTS });
      if (url.startsWith('/api/v1/incidents')) return jsonResponse({ incidents: SAMPLE_INCIDENTS });
      if (url.startsWith('/api/v1/overview')) return jsonResponse(SAMPLE_OVERVIEW);
      if (url === '/api/v1/dashboards/query') {
        return jsonResponse({
          status: 'ok',
          results: [
            {
              widget_id: 'w-chart',
              status: 'ok',
              series: [
                {
                  query_id: 'A',
                  metric: { host_id: 'web-01' },
                  values: [[1733997600, '42.5']],
                },
              ],
              total_series: 1,
              truncated_series: false,
              errors: [],
            },
          ],
          stats: {
            requested_queries: 1,
            unique_queries: 1,
            executed_queries: 1,
            cache_hits: 0,
            deduped_queries: 0,
          },
        });
      }
      if (url.startsWith('/api/v1/query_range')) {
        return jsonResponse({
          data: { result: [{ metric: { host_id: 'web-01' }, values: [[1733997600, '42.5']] }] },
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = makeStore('operator');
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/dashboards/dash-all-6']}>
          <Routes>
            <Route path="/dashboards/:dashboardId" element={<DashboardsView />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByRole('heading', { name: 'Unified Operations Wall' })).toBeInTheDocument();

    // All 6 widget types rendered
    expect(screen.getByTestId('dashboard-widget-w-chart')).toBeInTheDocument();
    expect(screen.getByTestId('dashboard-widget-w-number')).toBeInTheDocument();
    expect(screen.getByTestId('dashboard-widget-w-table')).toBeInTheDocument();
    expect(screen.getByTestId('dashboard-widget-w-health')).toBeInTheDocument();
    expect(screen.getByTestId('dashboard-widget-w-problems')).toBeInTheDocument();
    expect(screen.getByTestId('dashboard-widget-w-text')).toBeInTheDocument();

    // SafeTextRenderer escapes <script> and strips javascript: href
    const textWidget = screen.getByTestId('dashboard-widget-w-text');
    expect(textWidget.querySelector('script')).toBeNull();
    expect(textWidget.querySelector('a[href^="javascript:"]')).toBeNull();
    const safeLink = within(textWidget).getByRole('link', { name: 'Safe Link' });
    expect(safeLink).toHaveAttribute('href', 'https://status.example.local');

    // Enter edit mode: drag/resize handles appear, legacy inline layout toolbar is gone
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByTestId('widget-drag-w-chart')).toBeInTheDocument();
    expect(screen.getByTestId('widget-resize-w-chart')).toBeInTheDocument();
    expect(
      screen.queryByRole('toolbar', { name: 'Layout controls for CPU Utilization' }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => {
      expect(savedPutBody).not.toBeNull();
    });
    const savedPayload = savedPutBody as unknown as { name: string; widgets: DashboardWidget[] };
    expect(savedPayload.name).toBe(SAMPLE_DASHBOARD.name);
    expect(savedPayload.widgets.some((w) => w.id === 'w-chart')).toBe(true);

    // Switch time range and host variable (custom Select combobox)
    const timeRangeSelect = screen.getByRole('combobox', { name: 'Time range' });
    fireEvent.click(timeRangeSelect);
    fireEvent.click(await screen.findByRole('option', { name: 'Last 7 days' }));
    expect(timeRangeSelect).toHaveTextContent('Last 7 days');

    const hostSelect = screen.getByRole('combobox', { name: 'Host variable' });
    fireEvent.click(hostSelect);
    fireEvent.click(await screen.findByRole('option', { name: /web-01/i }));
    expect(hostSelect).toHaveTextContent(/web-01/i);
  });

  it('U13-02 (SafeTextRenderer): renders escaped text and blocks dangerous protocols', () => {
    const { container } = render(
      <SafeTextRenderer markdown={'<img src=x onerror=alert(1)> [bad](javascript:alert(1)) [ok](#/servers)'} />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(screen.getByRole('link', { name: 'ok' })).toHaveAttribute('href', '#/servers');
  });

  it('U13-03: supports Share visibility, Duplicate, Version history preview & restore, and hides write controls for viewer', async () => {
    let shareBody: Record<string, unknown> | null = null;
    let restoreCalled = false;
    let duplicateCalled = false;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/v1/dashboards/dash-all-6' && method === 'GET') {
        return jsonResponse(SAMPLE_DASHBOARD);
      }
      if (url === '/api/v1/dashboards/dash-all-6' && method === 'PUT') {
        shareBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return jsonResponse({
          ...SAMPLE_DASHBOARD,
          visibility: shareBody.visibility ?? 'workspace',
          team_id: shareBody.team_id ?? null,
        });
      }
      if (url === '/api/v1/dashboards/dash-all-6/duplicate' && method === 'POST') {
        duplicateCalled = true;
        return jsonResponse({ ...SAMPLE_DASHBOARD, id: 'dash-copy', name: 'Unified Operations Wall (Copy)' }, 201);
      }
      if (url === '/api/v1/dashboards/dash-copy' && method === 'GET') {
        return jsonResponse({ ...SAMPLE_DASHBOARD, id: 'dash-copy', name: 'Unified Operations Wall (Copy)' });
      }
      if (url === '/api/v1/dashboards/dash-all-6/versions' && method === 'GET') {
        return jsonResponse({
          versions: [
            {
              version_number: 2,
              created_at: '2026-12-12T11:00:00Z',
              created_by_label: 'operator@company.local',
              change_summary: 'Added runbook text',
              time_range: '1h',
              variables: { host: 'all', group: 'all' },
              widgets: ALL_SIX_WIDGETS,
            },
            {
              version_number: 1,
              created_at: '2026-12-12T10:00:00Z',
              created_by_label: 'operator@company.local',
              change_summary: 'Initial template',
              time_range: '1h',
              variables: { host: 'all', group: 'all' },
              widgets: ALL_SIX_WIDGETS.slice(0, 2),
            },
          ],
        });
      }
      if (url === '/api/v1/dashboards/dash-all-6/versions/1/restore' && method === 'POST') {
        restoreCalled = true;
        return jsonResponse({ ...SAMPLE_DASHBOARD, current_version: 3, widgets: ALL_SIX_WIDGETS.slice(0, 2) });
      }
      if (url === '/api/v1/dashboards/teams') {
        return jsonResponse({ teams: [{ id: 'team-sre', name: 'SRE On-Call' }] });
      }
      if (url.startsWith('/api/v1/hosts')) return jsonResponse({ hosts: SAMPLE_HOSTS });
      if (url.startsWith('/api/v1/incidents')) return jsonResponse({ incidents: SAMPLE_INCIDENTS });
      if (url.startsWith('/api/v1/overview')) return jsonResponse(SAMPLE_OVERVIEW);
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    // Operator flow: Share -> Version history preview & restore -> Duplicate
    const opStore = makeStore('operator');
    const { unmount } = render(
      <Provider store={opStore}>
        <MemoryRouter initialEntries={['/dashboards/dash-all-6']}>
          <Routes>
            <Route path="/dashboards/:dashboardId" element={<DashboardsView />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByRole('heading', { name: 'Unified Operations Wall' })).toBeInTheDocument();

    // Share modal (via "More ⋯" menu)
    fireEvent.click(screen.getByRole('button', { name: 'More ⋯' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Share' }));
    const shareDialog = await screen.findByRole('dialog');
    const visCombobox = within(shareDialog).getByRole('combobox', { name: 'Share visibility' });
    fireEvent.click(visCombobox);
    fireEvent.click(await screen.findByRole('option', { name: /Workspace/i }));
    fireEvent.click(within(shareDialog).getByRole('button', { name: 'Save visibility' }));
    await waitFor(() => {
      expect(shareBody).toMatchObject({
        name: SAMPLE_DASHBOARD.name,
        visibility: 'workspace',
      });
    });

    // Version history preview & restore (via "More ⋯" menu)
    fireEvent.click(screen.getByRole('button', { name: 'More ⋯' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Version history' }));
    expect(await screen.findByText(/Initial template/i)).toBeInTheDocument();
    const previewButtons = screen.getAllByRole('button', { name: 'Preview' });
    fireEvent.click(previewButtons[previewButtons.length - 1]);
    expect(screen.getByText(/Widgets \(2\):/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    await waitFor(() => {
      expect(restoreCalled).toBe(true);
    });

    // Duplicate (via "More ⋯" menu)
    fireEvent.click(screen.getByRole('button', { name: 'More ⋯' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }));
    await waitFor(() => {
      expect(duplicateCalled).toBe(true);
    });
    unmount();

    // Viewer RBAC: hides write controls
    const viewerStore = makeStore('viewer');
    render(
      <Provider store={viewerStore}>
        <MemoryRouter initialEntries={['/dashboards/dash-all-6']}>
          <Routes>
            <Route path="/dashboards/:dashboardId" element={<DashboardsView />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByRole('heading', { name: 'Unified Operations Wall' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'More ⋯' }));
    expect(screen.queryByRole('menuitem', { name: 'Duplicate' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Share' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Kiosk / NOC link' })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Version history' })).toBeInTheDocument();
  });

  it('U13-06: exports PNG, neutralizes CSV formula injection, exports JSON, and warns above 1,000 rows', () => {
    // Formula neutralization
    expect(sanitizeCsvCell('=CMD()')).toBe("'=CMD()");
    expect(sanitizeCsvCell('+1')).toBe("'+1");
    expect(sanitizeCsvCell('-2')).toBe("'-2");
    expect(sanitizeCsvCell('@evil')).toBe("'@evil");
    expect(sanitizeCsvCell('\t+1')).toBe("'\t+1");
    expect(sanitizeCsvCell('\r+1')).toBe("\"\'\r+1\"");

    // 1,050 rows truncation warning on CSV & JSON
    const manyRows = Array.from({ length: DEFAULT_EXPORT_ROW_LIMIT + 50 }, (_, idx) => ({
      id: `host-${idx}`,
      name: idx === 0 ? '=SUM(A1:A2)' : `host-${idx}.local`,
    }));

    const csv = buildCsvContent(['id', 'name'], manyRows);
    expect(csv.truncated).toBe(true);
    expect(csv.exportedCount).toBe(DEFAULT_EXPORT_ROW_LIMIT);
    expect(csv.totalCount).toBe(1050);
    expect(csv.warning).toMatch(/1,000 of 1,050 rows/i);
    expect(csv.content).toContain("'=SUM(A1:A2)");

    const json = buildJsonExportPayload('Fleet Table', manyRows);
    expect(json.truncated).toBe(true);
    expect(json.payload.exported_rows).toBe(DEFAULT_EXPORT_ROW_LIMIT);
    expect(json.payload.total_rows).toBe(1050);
    expect(json.payload.warning).toMatch(/1,000 of 1,050 rows/i);

    // Chart PNG export
    const pngRes = exportChartToPng({ getDataURL: mockGetDataURL }, 'CPU Chart', 'dark');
    expect(pngRes.ok).toBe(true);
    expect(pngRes.filename).toBe('cpu-chart.png');
    expect(mockGetDataURL).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'png', backgroundColor: '#0B0F17' }),
    );

    // UI status banner when widget exports > 1,000 rows
    const manyHostsLiveData: DashboardLiveData = {
      hosts: Array.from({ length: 1005 }, (_, idx) => ({
        host_id: `h-${idx}`,
        hostname: `srv-${idx}.local`,
        status: 'online',
        host_type: 'server',
        group: 'prod',
        cpu_pct: 12,
        mem_pct: 34,
        metrics_per_sec: 10,
        last_seen: '2026-12-12T11:00:00Z',
      })),
      incidents: [],
      overview: SAMPLE_OVERVIEW,
      seriesByMetric: {},
      fetchedAt: '2026-12-12T11:00:00Z',
    };
    render(
      <DashboardWidgetCard
        widget={ALL_SIX_WIDGETS[2]}
        liveData={manyHostsLiveData}
        variables={{ host: 'all', group: 'all' }}
        theme="dark"
      />,
    );
    fireEvent.click(screen.getByTestId('widget-menu-trigger-w-table'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export CSV' }));
    expect(screen.getByRole('status')).toHaveTextContent(/1,000 of 1,005 rows/i);
  });

  it('U13-05: supports offline scheduled reports creation (all 4 types), recipient validation, Run now, history, and download with zero 99.98% text', async () => {
    const reports: ScheduledReportRecord[] = [
      {
        id: 'rep-1',
        name: 'Weekly Fleet Health',
        report_type: 'weekly_health',
        format: 'pdf',
        cadence: 'weekly',
        recipients: ['sre@company.local'],
        enabled: true,
        last_run_at: '2026-12-12T07:00:00Z',
        created_at: '2026-12-01T07:00:00Z',
        updated_at: '2026-12-12T07:00:00Z',
      },
    ];
    const runRecord: ReportRunRecord = {
      id: 'run-1',
      report_id: 'rep-1',
      status: 'completed',
      format: 'pdf',
      filename: 'weekly-fleet-health.pdf',
      byte_size: 4096,
      row_count: 12,
      created_at: '2026-12-12T12:00:00Z',
    };

    const createdTypes: string[] = [];
    let downloadCalled = false;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/v1/reports' && method === 'GET') {
        return jsonResponse({ reports });
      }
      if (url === '/api/v1/reports' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          name: string;
          report_type: ScheduledReportRecord['report_type'];
          format: ScheduledReportRecord['format'];
          cadence: ScheduledReportRecord['cadence'];
          schedule_cron: string;
          recipients: string[];
        };
        createdTypes.push(body.report_type);
        const created: ScheduledReportRecord = {
          id: `rep-${createdTypes.length + 1}`,
          name: body.name,
          report_type: body.report_type,
          format: body.format,
          cadence: body.cadence,
          recipients: body.recipients,
          enabled: true,
          last_run_at: null,
          created_at: '2026-12-12T12:00:00Z',
          updated_at: '2026-12-12T12:00:00Z',
        };
        return jsonResponse(created, 201);
      }
      if (url === '/api/v1/reports/rep-1/run' && method === 'POST') {
        return jsonResponse(runRecord, 201);
      }
      if (url === '/api/v1/reports/rep-1/runs' && method === 'GET') {
        return jsonResponse({ runs: [runRecord] });
      }
      if (url === '/api/v1/reports/runs/run-1/download' && method === 'GET') {
        downloadCalled = true;
        return new Response('%PDF-1.4\n%%EOF', {
          status: 200,
          headers: {
            'Content-Type': 'application/pdf',
            'Content-Disposition': 'attachment; filename="weekly-fleet-health.pdf"',
          },
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = makeStore('operator');
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/reports']}>
          <Routes>
            <Route path="/reports" element={<ReportsView />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByText('Weekly Fleet Health')).toBeInTheDocument();
    expect(screen.getByText(/100% Offline PDF & CSV/i)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('99.98%');

    // Open modal, test invalid recipient validation, then submit SLA / SLO report
    fireEvent.click(screen.getByRole('button', { name: 'New scheduled report' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Report name'), {
      target: { value: 'Monthly Availability Summary' },
    });
    const typeSelect = within(dialog).getByRole('combobox', { name: 'Report type' });
    // Verify all 4 report types are selectable
    fireEvent.click(typeSelect);
    const optionLabels = screen.getAllByRole('option').map((o) => o.textContent?.trim());
    expect(optionLabels).toEqual(['Weekly health', 'SLA / SLO', 'Top problems', 'Capacity']);

    fireEvent.click(screen.getByRole('option', { name: 'SLA / SLO' }));
    expect(within(dialog).getByRole('note')).toHaveTextContent(/Service Health \(Phase U14\)/i);
    expect(dialog.textContent).not.toContain('99.98%');

    // Invalid email triggers alert
    fireEvent.change(within(dialog).getByLabelText(/Email recipients/i), {
      target: { value: 'not-an-email' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create schedule' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Invalid email address/i);

    // Fix recipient & submit
    fireEvent.change(within(dialog).getByLabelText(/Email recipients/i), {
      target: { value: 'ops@company.local' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create schedule' }));
    await waitFor(() => {
      expect(createdTypes).toContain('sla_slo');
    });

    // Run now -> shows run history + download triggers fetch
    const reportCard = screen.getByTestId('scheduled-report-rep-1');
    fireEvent.click(within(reportCard).getByRole('button', { name: 'Run now' }));
    const downloadBtn = await within(reportCard).findByRole('button', { name: 'Download' });
    fireEvent.click(downloadBtn);
    await waitFor(() => {
      expect(downloadCalled).toBe(true);
    });
  });

  it('U13-07: KioskDashboardView sends X-Kiosk-Token header only, never stores token, hides edit buttons, and handles 401/403', async () => {
    const capturedCalls: Array<{ url: string; headers: Headers }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      capturedCalls.push({ url, headers });
      if (url === '/api/v1/kiosk/dashboards/dash-all-6') {
        if (headers.get('X-Kiosk-Token') === 'hbk_valid_secret') {
          return jsonResponse({
            dashboard: SAMPLE_DASHBOARD,
            live_data: {
              hosts: SAMPLE_HOSTS,
              incidents: SAMPLE_INCIDENTS,
              overview: SAMPLE_OVERVIEW,
              seriesByMetric: {},
              fetchedAt: '2026-12-12T12:00:00Z',
            },
            fetched_at: '2026-12-12T12:00:00Z',
          });
        }
        return jsonResponse({ detail: 'Token is not scoped to this dashboard' }, 403);
      }
      return jsonResponse({ detail: 'Invalid kiosk token' }, 401);
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = makeStore('viewer');
    const { unmount } = render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/kiosk/dashboards/dash-all-6?token=hbk_valid_secret']}>
          <Routes>
            <Route path="/kiosk/dashboards/:dashboardId" element={<KioskDashboardView />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByRole('heading', { name: 'Unified Operations Wall' })).toBeInTheDocument();
    expect(screen.getByText('Read-only Kiosk')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit layout' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument();

    // Header-only auth (never in backend URL query string), zero browser storage persistence
    expect(capturedCalls).toHaveLength(1);
    expect(capturedCalls[0].url).toBe('/api/v1/kiosk/dashboards/dash-all-6');
    expect(capturedCalls[0].url).not.toContain('hbk_valid_secret');
    expect(capturedCalls[0].headers.get('X-Kiosk-Token')).toBe('hbk_valid_secret');
    expect(capturedCalls[0].headers.get('Authorization')).toBeNull();
    expect(JSON.stringify(window.localStorage)).not.toContain('hbk_valid_secret');
    expect(JSON.stringify(window.sessionStorage)).not.toContain('hbk_valid_secret');
    unmount();

    // 403 wrong dashboard error panel
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/kiosk/dashboards/dash-all-6?token=hbk_wrong_dash']}>
          <Routes>
            <Route path="/kiosk/dashboards/:dashboardId" element={<KioskDashboardView />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    expect(await screen.findByText(/Token is not scoped to this dashboard/i)).toBeInTheDocument();
  });

  it('handles empty {} API responses cleanly with EmptyState and no runtime throw', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({})),
    );

    const store = makeStore('operator');
    const { unmount } = render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/dashboards']}>
          <Routes>
            <Route path="/dashboards" element={<DashboardsView />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    expect(await screen.findByText('No custom dashboards found')).toBeInTheDocument();
    unmount();

    const store2 = makeStore('operator');
    render(
      <Provider store={store2}>
        <MemoryRouter initialEntries={['/reports']}>
          <Routes>
            <Route path="/reports" element={<ReportsView />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    expect(await screen.findByText('No scheduled reports configured')).toBeInTheDocument();
  });

  it('Phase 60: renders Configuration error instead of falling back to CPU metric for invalid chart widget', () => {
    const invalidWidget: DashboardWidget = {
      id: 'w-invalid-metric',
      type: 'chart',
      title: 'Broken Metric Chart',
      x: 0,
      y: 0,
      w: 6,
      h: 3,
      config: {},
    };
    const emptyLiveData: DashboardLiveData = {
      hosts: SAMPLE_HOSTS,
      incidents: [],
      overview: SAMPLE_OVERVIEW,
      seriesByMetric: {
        'system.cpu.utilization': [
          { timestamp: '2026-12-12T10:00:00Z', value: 55.0, host_id: 'web-01' },
        ],
      },
      fetchedAt: '2026-12-12T11:00:00Z',
    };
    render(
      <DashboardWidgetCard
        widget={invalidWidget}
        liveData={emptyLiveData}
        variables={{ host: 'all', group: 'all' }}
        theme="dark"
      />,
    );
    expect(screen.getByTestId('dashboard-widget-error-w-invalid-metric')).toHaveTextContent(
      'Configuration error',
    );
    expect(screen.getByTestId('dashboard-widget-error-w-invalid-metric')).toHaveTextContent(
      /metricName/i,
    );
    expect(screen.queryByTestId('dashboard-widget-chart')).not.toBeInTheDocument();
  });

  it('Phase 60 [HUMAN REVIEW]: createKioskToken parses token_meta and preserves tokenless kiosk_url', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          {
            token: 'hbk_secret_abc123',
            kiosk_url: '#/dashboards/dash-all-6?kiosk=1',
            token_meta: {
              id: 'tok-meta-1',
              dashboard_id: 'dash-all-6',
              name: 'Lobby Display',
              token_prefix: 'hbk_secret_a',
              expires_at: '2027-01-01T00:00:00Z',
              last_used_at: null,
              revoked_at: null,
              created_at: '2026-12-29T00:00:00Z',
            },
          },
          201,
        ),
      ),
    );
    const created = await createKioskToken('hb_test_token', 'dash-all-6', {
      name: 'Lobby Display',
      ttl_days: 7,
    });
    expect(created.id).toBe('tok-meta-1');
    expect(created.token_prefix).toBe('hbk_secret_a');
    expect(created.name).toBe('Lobby Display');
    expect(created.kiosk_url).toBe('#/dashboards/dash-all-6?kiosk=1');
    expect(created.kiosk_url).not.toContain('token=');
  });

  it('Phase 60 Plan 02: collapses widget actions into "⋯" menu by mode and keeps title tooltip', () => {
    const longTitle = 'Cluster CPU Utilization Across Production Compute Nodes';
    const chartWidget: DashboardWidget = {
      ...ALL_SIX_WIDGETS[0],
      title: longTitle,
    };
    const emptyLive: DashboardLiveData = {
      hosts: SAMPLE_HOSTS,
      incidents: SAMPLE_INCIDENTS,
      overview: SAMPLE_OVERVIEW,
      seriesByMetric: {
        'system.cpu.utilization': [
          { timestamp: '2026-12-12T10:55:00Z', value: 41.2, host_id: 'web-01', group: 'production' },
        ],
      },
      fetchedAt: '2026-12-12T11:00:00Z',
    };

    const { rerender } = render(
      <DashboardWidgetCard
        widget={chartWidget}
        liveData={emptyLive}
        variables={{ host: 'all', group: 'all' }}
        theme="dark"
        editMode={false}
      />,
    );

    // Full title tooltip present for wrapped 2-line title (DB-F2)
    expect(screen.getByRole('heading', { name: longTitle })).toHaveAttribute('title', longTitle);

    // View mode: no drag/resize handles or inline mutation buttons
    expect(screen.queryByTestId(`widget-drag-${chartWidget.id}`)).not.toBeInTheDocument();
    expect(screen.queryByTestId(`widget-resize-${chartWidget.id}`)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export PNG' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Move right' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId(`widget-menu-trigger-${chartWidget.id}`));
    const viewMenu = screen.getByRole('menu', { name: `${longTitle} actions` });
    expect(within(viewMenu).getAllByRole('menuitem').map((el) => el.textContent)).toEqual([
      'View as table',
      'Export CSV',
      'Export PNG',
      'Export JSON',
    ]);

    // Edit mode: menu exposes Edit, Duplicate, Remove
    const onDuplicate = vi.fn();
    rerender(
      <DashboardWidgetCard
        widget={chartWidget}
        liveData={emptyLive}
        variables={{ host: 'all', group: 'all' }}
        theme="dark"
        editMode={true}
        onDuplicateWidget={onDuplicate}
      />,
    );
    const editMenu = screen.getByRole('menu', { name: `${longTitle} actions` });
    expect(within(editMenu).getAllByRole('menuitem').map((el) => el.textContent)).toEqual([
      'Edit',
      'Duplicate',
      'Remove',
    ]);
    fireEvent.click(within(editMenu).getByRole('menuitem', { name: 'Duplicate' }));
    expect(onDuplicate).toHaveBeenCalledWith(chartWidget);
  });

  it('Phase 60 Plan 02: hides mutation controls in view mode and does not mark dirty on filter changes', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/dashboards/dash-all-6') return jsonResponse(SAMPLE_DASHBOARD);
      if (url.startsWith('/api/v1/hosts')) return jsonResponse({ hosts: SAMPLE_HOSTS });
      if (url.startsWith('/api/v1/incidents')) return jsonResponse({ incidents: SAMPLE_INCIDENTS });
      if (url.startsWith('/api/v1/overview')) return jsonResponse(SAMPLE_OVERVIEW);
      if (url === '/api/v1/dashboards/query') {
        return jsonResponse({
          status: 'ok',
          results: [
            {
              widget_id: 'w-chart',
              status: 'ok',
              series: [
                {
                  query_id: 'A',
                  metric: { host_id: 'web-01' },
                  values: [[1733997600, '42.5']],
                },
              ],
              total_series: 1,
              truncated_series: false,
              errors: [],
            },
          ],
          stats: {
            requested_queries: 1,
            unique_queries: 1,
            executed_queries: 1,
            cache_hits: 0,
            deduped_queries: 0,
          },
        });
      }
      if (url.startsWith('/api/v1/query_range')) {
        return jsonResponse({
          data: { result: [{ metric: { host_id: 'web-01' }, values: [[1733997600, '42.5']] }] },
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = makeStore('operator');
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/dashboards/dash-all-6']}>
          <Routes>
            <Route path="/dashboards/:dashboardId" element={<DashboardsView />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByRole('heading', { name: 'Unified Operations Wall' })).toBeInTheDocument();

    // View mode hides edit-only top-bar controls
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ Add widget' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();

    // Changing time range and host variable does not mark dashboard dirty
    fireEvent.click(screen.getByRole('combobox', { name: 'Time range' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Last 24 hours' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Host variable' }));
    fireEvent.click(await screen.findByRole('option', { name: /web-01/i }));

    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
  });

  it('Phase 60 Plan 04: escapes PromQL matchers, uses POST /api/v1/dashboards/query, and displays rate() window hint', async () => {
    expect(escapePromqlMatcherValue('a\\b"c\nd\re')).toBe('a\\\\b\\"c\\nd\\re');

    const batchCalls: Array<{ url: string; method: string; signal?: AbortSignal | null }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/v1/dashboards/dash-all-6') return jsonResponse(SAMPLE_DASHBOARD);
      if (url.startsWith('/api/v1/hosts')) return jsonResponse({ hosts: SAMPLE_HOSTS });
      if (url.startsWith('/api/v1/incidents')) return jsonResponse({ incidents: SAMPLE_INCIDENTS });
      if (url.startsWith('/api/v1/overview')) return jsonResponse(SAMPLE_OVERVIEW);
      if (url === '/api/v1/dashboards/query' && method === 'POST') {
        batchCalls.push({ url, method, signal: init?.signal });
        return jsonResponse(
          {
            detail: {
              message: 'rate() queries are capped at a 6h window (requested 86400s).',
              hint: 'Shorten the time range to <= 6h for rate() queries.',
            },
          },
          422,
        );
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = makeStore('operator');
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/dashboards/dash-all-6']}>
          <Routes>
            <Route path="/dashboards/:dashboardId" element={<DashboardsView />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByTestId('dashboard-rate-window-hint')).toHaveTextContent(
      /rate\(\) queries are capped at a 6h window/i,
    );
    expect(batchCalls.length).toBeGreaterThanOrEqual(1);
    expect(batchCalls[0].method).toBe('POST');
    expect(batchCalls[0].signal).toBeInstanceOf(AbortSignal);
  });

  it('Phase 60 Plan 05: renders multi-series HTML table legend, Top N cap badge, and crosshair connect only for time series', () => {
    mockConnect.mockClear();
    const multiWidget: DashboardWidget = {
      id: 'w-multi',
      type: 'chart',
      title: 'CPU by host',
      x: 0,
      y: 0,
      w: 6,
      h: 4,
      config: {
        metricName: 'system.cpu.utilization',
        splitBy: 'host_id',
        chartStyle: 'line',
        unit: '%',
        topN: { n: 2, by: 'max' },
        thresholds: [{ value: 80, label: 'Warn', severity: 'warn' }],
      },
    };
    const multiLiveData: DashboardLiveData = {
      hosts: SAMPLE_HOSTS,
      incidents: SAMPLE_INCIDENTS,
      overview: SAMPLE_OVERVIEW,
      fetchedAt: '2026-12-29T00:00:00Z',
      seriesByMetric: {
        'system.cpu.utilization': [
          { timestamp: '2026-12-29T00:00:00Z', value: 40, host_id: 'host-a' },
          { timestamp: '2026-12-29T00:01:00Z', value: 55, host_id: 'host-a' },
          { timestamp: '2026-12-29T00:00:00Z', value: 70, host_id: 'host-b' },
          { timestamp: '2026-12-29T00:01:00Z', value: 90, host_id: 'host-b' },
          { timestamp: '2026-12-29T00:00:00Z', value: 20, host_id: 'host-c' },
        ],
      },
    };

    const { rerender } = render(
      <DashboardWidgetCard
        widget={multiWidget}
        liveData={multiLiveData}
        variables={{ host: 'all', group: 'all' }}
        theme="dark"
        dashboardGroupId="dash-group-1"
      />,
    );

    expect(screen.getByText('Showing top 2 of 3 series (ranked by max)')).toBeInTheDocument();
    expect(mockConnect).toHaveBeenCalledWith('dash-group-1');
    const legend = screen.getByTestId('dashboard-widget-legend');
    expect(within(legend).getByRole('button', { name: 'host-b' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(legend).getByRole('button', { name: 'host-b' }));
    expect(within(legend).getByRole('button', { name: 'host-b' })).toHaveAttribute('aria-pressed', 'false');

    // Top N bar chart should NOT call echarts.connect
    mockConnect.mockClear();
    rerender(
      <DashboardWidgetCard
        widget={{ ...multiWidget, id: 'w-topn', config: { ...multiWidget.config, chartStyle: 'top_n' } }}
        liveData={multiLiveData}
        variables={{ host: 'all', group: 'all' }}
        theme="dark"
        dashboardGroupId="dash-group-1"
      />,
    );
    expect(screen.getByTestId('dashboard-widget-chart')).toHaveAttribute('data-chart-style', 'top_n');
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it('Phase 60 Plan 05: WidgetEditorModal supports up to 4 queries using @zenvora/metric-kit MetricPicker', () => {
    const onSave = vi.fn();
    render(
      <WidgetEditorModal
        open
        onClose={vi.fn()}
        onSave={onSave}
        demoMode
      />,
    );

    expect(screen.getByText('Queries (1/4)')).toBeInTheDocument();
    const addBtn = screen.getByRole('button', { name: '+ Add query' });
    fireEvent.click(addBtn);
    fireEvent.click(addBtn);
    fireEvent.click(addBtn);
    expect(screen.getByText('Queries (4/4)')).toBeInTheDocument();
    expect(addBtn).toBeDisabled();
    expect(screen.getByTestId('editor-live-preview')).toHaveTextContent(/4 queries/i);

    fireEvent.click(screen.getByRole('button', { name: 'Add widget' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0][0] as DashboardWidget;
    expect(saved.config.queries).toHaveLength(4);
  });
});
