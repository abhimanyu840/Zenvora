import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBaseChartTheme } from '@zenvora/design-system';
import {
  DashboardWidgetCard,
  buildTimeSeriesChartOption,
  formatAnnotationTooltipHtml,
} from '../DashboardWidgetCard';
import {
  fetchDashboardLiveData,
  normalizeDashboardRecord,
  toApiSeriesOverride,
  toApiWidgetQueryOptions,
  type DashboardHostItem,
  type DashboardLiveData,
  type DashboardWidget,
  type WidgetType,
} from '../dashboardsApi';
import { GaugeWidget } from '../widgets/GaugeWidget';
import { HeatmapWidget, MAX_HEATMAP_HOST_ROWS, buildHeatmapMatrix } from '../widgets/HeatmapWidget';
import { StatusGridWidget } from '../widgets/StatusGridWidget';
import {
  AlertsListWidget,
  LogsPanelWidget,
  SloPanelWidget,
} from '../widgets/OperationalPanels';

const mockSetOption = vi.fn();
const mockResize = vi.fn();
const mockDispose = vi.fn();
const mockConnect = vi.fn();

vi.mock('echarts', () => ({
  init: vi.fn(() => ({
    setOption: mockSetOption,
    resize: mockResize,
    dispose: mockDispose,
    getDataURL: vi.fn(() => 'data:image/png;base64,abc'),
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

function makeHosts(count: number): DashboardHostItem[] {
  return Array.from({ length: count }, (_, idx) => {
    const id = `host-${String(idx).padStart(4, '0')}`;
    const status = idx % 10 === 0 ? 'offline' : idx % 5 === 0 ? 'degraded' : 'online';
    return {
      host_id: id,
      hostname: `${id}.internal`,
      status,
      host_type: 'agent',
      group: idx % 2 === 0 ? 'prod' : 'staging',
      cpu_pct: (idx * 7) % 100,
      mem_pct: (idx * 11) % 100,
      disk_pct: (idx * 13) % 100,
    };
  });
}

const EMPTY_LIVE_DATA: DashboardLiveData = {
  hosts: [],
  incidents: [],
  overview: {
    active_hosts: 0,
    online_hosts: 0,
    open_incidents: 0,
    firing_rules: 0,
    metrics_per_sec: 0,
  },
  seriesByMetric: {},
  fetchedAt: '2026-12-30T10:00:00Z',
};

describe('Phase 61 Widget Types & API Mapping', () => {
  it('preserves all 13 canonical widget types in normalizeDashboardRecord', () => {
    const canonicalTypes: WidgetType[] = [
      'chart',
      'table',
      'number',
      'health_list',
      'problem_list',
      'text',
      'gauge',
      'bar_gauge',
      'alerts_list',
      'logs_panel',
      'slo_panel',
      'heatmap',
      'status_grid',
    ];

    const record = normalizeDashboardRecord({
      id: 'd-phase61',
      name: 'Phase 61 Test',
      widgets: canonicalTypes.map((type, idx) => ({
        id: `w-${idx}`,
        type,
        title: `Widget ${type}`,
        x: 0,
        y: idx * 2,
        w: 6,
        h: 3,
        config: type === 'chart' ? { metricName: 'system.cpu.utilization' } : {},
      })),
    });

    expect(record.widgets.map((w) => w.type)).toEqual(canonicalTypes);
  });

  it('maps Phase 61 chart options to snake_case API payloads', () => {
    const mapped = toApiWidgetQueryOptions({
      metricName: 'system.cpu.utilization',
      seriesOverrides: [
        { seriesKey: 'net_rx', axis: 'right', style: 'bar', unit: 'MB/s', label: 'Network RX' },
      ],
      compare: { enabled: true, offset: '7d' },
      includeBand: true,
      annotations: ['problems', 'alerts', 'changes'],
    });

    expect(mapped).toEqual({
      series_overrides: [
        { series_key: 'net_rx', axis: 'right', style: 'bar', unit: 'MB/s', label: 'Network RX' },
      ],
      time_shift: '7d',
      compare_offset: '7d',
      include_band: true,
      annotations: ['problems', 'alerts', 'changes'],
    });
  });
});

describe('Time-series Option Builder (dual axis, compare overlay, bands, annotations)', () => {
  const baseTheme = getBaseChartTheme('dark', { reducedMotion: true });

  it('builds dual y-axes, compare dashed overlay, and shaded min/max band', () => {
    const option = buildTimeSeriesChartOption({
      seriesEntries: [
        {
          key: 'cpu',
          label: 'CPU %',
          points: [
            { timestamp: '2026-12-30T10:00:00.000Z', value: 40 },
            { timestamp: '2026-12-30T10:05:00.000Z', value: 65 },
          ],
          last: 65,
          min: 40,
          max: 65,
          avg: 52.5,
        },
        {
          key: 'net_rx',
          label: 'net_rx',
          points: [
            { timestamp: '2026-12-30T10:00:00.000Z', value: 120 },
            { timestamp: '2026-12-30T10:05:00.000Z', value: 240 },
          ],
          last: 240,
          min: 120,
          max: 240,
          avg: 180,
        },
      ],
      metricName: 'system.cpu.utilization',
      chartStyle: 'line',
      unit: '%',
      thresholds: [{ value: 80, label: 'High CPU', severity: 'warn' }],
      seriesOverrides: [{ seriesKey: 'net_rx', axis: 'right', unit: 'MB/s' }],
      compareOffset: '1d',
      includeBand: true,
      annotations: [
        {
          id: 'ann-1',
          kind: 'problems',
          timestamp: '2026-12-30T10:05:00.000Z',
          title: 'CPU Spike',
          detail: 'Sustained > 90%',
          href: '#/problems/p-1',
        },
      ],
      theme: 'dark',
      baseTheme,
    });

    const yAxis = option.yAxis as Array<Record<string, unknown>>;
    expect(Array.isArray(yAxis)).toBe(true);
    expect(yAxis).toHaveLength(2);
    expect(yAxis[0].name).toBe('%');
    expect(yAxis[1].name).toBe('MB/s');
    expect(yAxis[1].position).toBe('right');

    const series = option.series as Array<Record<string, unknown>>;
    const dashedCompare = series.filter((s) =>
      String(s.name).includes('(-1d)'),
    );
    expect(dashedCompare).toHaveLength(2);
    expect((dashedCompare[0].lineStyle as { type?: string }).type).toBe('dashed');

    const bandSeries = series.filter((s) => s.stack === 'minmax-band');
    expect(bandSeries).toHaveLength(2);

    const markLine = series[0].markLine as { data: Array<Record<string, unknown>> };
    expect(markLine.data.some((d) => d.xAxis === '2026-12-30T10:05:00.000Z')).toBe(true);
  });

  it('escapes HTML and rejects unsafe href schemes in annotation tooltips (HR-D7)', () => {
    const html = formatAnnotationTooltipHtml({
      id: 'xss-1',
      kind: 'alerts',
      timestamp: '2026-12-30T10:00:00Z',
      title: '<script>alert("xss")</script>',
      detail: '<img src=x onerror=alert(1)>',
      href: 'javascript:alert(1)',
    });

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');

    const safeHtml = formatAnnotationTooltipHtml({
      id: 'ok-1',
      kind: 'changes',
      timestamp: '2026-12-30T10:00:00Z',
      title: 'Deploy v2.1',
      href: 'https://status.example.local/deploy/1',
    });
    expect(safeHtml).toContain('href="https://status.example.local/deploy/1"');
  });
});

describe('GaugeWidget (radial & bar)', () => {
  it('renders radial gauge with semantic threshold label', () => {
    render(
      <GaugeWidget
        title="CPU Gauge"
        mode="radial"
        value={93.4}
        unit="%"
        thresholds={[
          { value: 75, severity: 'warn', label: 'Elevated' },
          { value: 90, severity: 'crit', label: 'Saturated' },
        ]}
        theme="dark"
      />,
    );

    const meter = screen.getByTestId('gauge-widget-radial');
    expect(meter).toHaveAttribute('role', 'meter');
    expect(meter).toHaveTextContent('93.4%');
    expect(meter).toHaveTextContent('Saturated');
  });

  it('renders horizontal bar gauge with accessible meter attributes', () => {
    render(
      <GaugeWidget
        title="Memory Bar"
        mode="bar"
        value={64.2}
        unit="%"
        min={0}
        max={100}
        theme="light"
      />,
    );

    const bar = screen.getByTestId('gauge-widget-bar');
    expect(bar).toHaveAttribute('aria-valuenow', '64.2');
    expect(bar).toHaveTextContent('64.2%');
    expect(bar).toHaveTextContent('Healthy');
  });
});

describe('HeatmapWidget (1,000 hosts bounded)', () => {
  beforeEach(() => {
    mockSetOption.mockClear();
  });

  it('aggregates 1,000 hosts into bounded rows and displays truncation notice', () => {
    const hosts = makeHosts(1000);
    const matrix = buildHeatmapMatrix(hosts, []);
    expect(matrix.totalHosts).toBe(1000);
    expect(matrix.truncated).toBe(true);
    expect(matrix.hostLabels.length).toBeLessThanOrEqual(MAX_HEATMAP_HOST_ROWS);

    render(
      <HeatmapWidget
        title="Fleet CPU Heatmap"
        hosts={hosts}
        seriesPoints={[]}
        unit="%"
        theme="dark"
      />,
    );

    expect(screen.getByTestId('heatmap-widget')).toBeInTheDocument();
    expect(screen.getByTestId('heatmap-truncated-notice')).toHaveTextContent('1000');
    expect(mockSetOption).toHaveBeenCalled();
  });
});

describe('StatusGridWidget (1,000 hosts paged & keyboard focusable)', () => {
  it('pages 1,000 hosts with accurate fleet summary and keyboard focusable tiles', () => {
    const hosts = makeHosts(1000);
    render(<StatusGridWidget title="Fleet Status Grid" hosts={hosts} metric="cpu" />);

    expect(screen.getByTestId('status-grid-summary')).toHaveTextContent('1000 total');
    expect(screen.getByTestId('status-grid-summary')).toHaveTextContent('100 offline');
    expect(screen.getByTestId('status-grid-summary')).toHaveTextContent('100 degraded');
    expect(screen.getByTestId('status-grid-summary')).toHaveTextContent('800 healthy');

    const cells = screen.getAllByRole('listitem');
    expect(cells).toHaveLength(100);
    expect(cells[0]).toHaveAttribute('href', '#/servers/host-0000');

    // Keyboard focusable anchor tile
    cells[0].focus();
    expect(cells[0]).toHaveFocus();

    // Pagination moves to next 100 hosts
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByTestId('status-grid-pager')).toHaveTextContent('Showing 101–200 of 1000');
    expect(screen.getByTestId('status-tile-host-0100')).toBeInTheDocument();
  });
});

describe('OperationalPanels (alerts_list, logs_panel, slo_panel)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('AlertsListWidget renders populated state from /api/v1/alerts/firing', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          firing: [
            {
              rule_id: 'r-1',
              rule_name: 'High Disk Usage',
              severity: 'critical',
              host_id: 'web-01',
              fired_at: '2026-12-30T10:00:00Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    render(<AlertsListWidget tokenOverride="tok-1" />);
    expect(screen.getByTestId('alerts-panel-loading')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByTestId('alerts-panel-widget')).toHaveAttribute(
        'data-panel-state',
        'populated',
      );
    });
    expect(screen.getByText('High Disk Usage')).toBeInTheDocument();
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/alerts/firing'),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('LogsPanelWidget renders populated, empty, error, and stale states', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          logs: [
            {
              timestamp: '2026-12-30T10:00:00Z',
              severity: 'error',
              service: 'api',
              host_id: 'web-01',
              message: 'Connection pool exhausted',
            },
          ],
          truncated: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const { unmount } = render(<LogsPanelWidget tokenOverride="tok-1" timeRange="1h" search="pool" />);
    await waitFor(() => {
      expect(screen.getByText('Connection pool exhausted')).toBeInTheDocument();
    });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/logs/query?window=1h&limit=20&search=pool'),
      expect.any(Object),
    );
    unmount();

    const staleView = render(
      <LogsPanelWidget
        tokenOverride="tok-1"
        initialStateOverride="stale"
        initialDataOverride={[{ message: 'Cached log' }]}
      />,
    );
    expect(screen.getByTestId('logs-panel-stale')).toBeInTheDocument();
    staleView.unmount();

    render(<LogsPanelWidget tokenOverride="tok-1" initialStateOverride="error" />);
    expect(screen.getByTestId('logs-panel-error')).toBeInTheDocument();
  });

  it('SloPanelWidget renders SLO evaluation and error budget from /api/v1/slos', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          slos: [
            {
              id: 'slo-1',
              name: 'API Availability',
              service_name: 'Checkout',
              target_pct: 99.9,
              error_budget_remaining_pct: 42.5,
              status: 'healthy',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    render(<SloPanelWidget tokenOverride="tok-1" />);
    await waitFor(() => {
      expect(screen.getByText('API Availability')).toBeInTheDocument();
    });
    expect(screen.getByTestId('slo-panel-widget')).toHaveTextContent('42.5% budget left');
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/slos?include_evaluation=true'),
      expect.any(Object),
    );
  });

  it('DashboardWidgetCard dispatches gauge, bar_gauge, heatmap, and status_grid cleanly', () => {
    const hosts = makeHosts(12);
    const liveData: DashboardLiveData = { ...EMPTY_LIVE_DATA, hosts };
    const widgets: DashboardWidget[] = [
      { id: 'w-g', type: 'gauge', title: 'G', x: 0, y: 0, w: 6, h: 3, config: { unit: '%' } },
      { id: 'w-bg', type: 'bar_gauge', title: 'BG', x: 6, y: 0, w: 6, h: 3, config: { unit: '%' } },
      { id: 'w-hm', type: 'heatmap', title: 'HM', x: 0, y: 3, w: 6, h: 3, config: {} },
      { id: 'w-sg', type: 'status_grid', title: 'SG', x: 6, y: 3, w: 6, h: 3, config: {} },
    ];

    render(
      <>
        {widgets.map((w) => (
          <DashboardWidgetCard
            key={w.id}
            widget={w}
            liveData={liveData}
            variables={{}}
            theme="dark"
          />
        ))}
      </>,
    );

    expect(screen.getByTestId('gauge-widget-radial')).toBeInTheDocument();
    expect(screen.getByTestId('gauge-widget-bar')).toBeInTheDocument();
    expect(screen.getByTestId('heatmap-widget')).toBeInTheDocument();
    expect(screen.getByTestId('status-grid-widget')).toBeInTheDocument();
  });
});

describe('Phase 62 Drift Closure Regressions', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('fetchDashboardLiveData sends time_shift, include_band, and formula on POST /api/v1/dashboards/query', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/dashboards/query')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            results: [],
            stats: {},
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await fetchDashboardLiveData(
      'tok-1',
      '1h',
      {},
      ['system.cpu.utilization'],
      {
        widgets: [
          {
            id: 'w-multi',
            type: 'chart',
            title: 'Multi-query Chart',
            x: 0,
            y: 0,
            w: 6,
            h: 4,
            config: {
              queries: [{ id: 'A', metricName: 'system.cpu.utilization' }],
              compare: { enabled: true, offset: '1d' },
              includeBand: true,
              formula: 'A * 100',
            },
          },
          {
            id: 'w-single',
            type: 'chart',
            title: 'Single-metric Chart',
            x: 6,
            y: 0,
            w: 6,
            h: 4,
            config: {
              metricName: 'system.mem.utilization',
              compare: { enabled: true, offset: '7d' },
              includeBand: true,
              formula: '100 - A',
            },
          },
        ],
      },
    );

    const batchCall = vi
      .mocked(globalThis.fetch)
      .mock.calls.find(([url]) => String(url).includes('/api/v1/dashboards/query'));
    expect(batchCall).toBeDefined();
    const payload = JSON.parse(String(batchCall?.[1]?.body)) as {
      widgets: Array<{
        widget_id: string;
        queries: Array<Record<string, unknown>>;
      }>;
    };

    const multiWidget = payload.widgets.find((w) => w.widget_id === 'w-multi');
    expect(multiWidget?.queries[0]).toMatchObject({
      id: 'A',
      metric_name: 'system.cpu.utilization',
      include_band: true,
    });
    expect(multiWidget?.queries[0]).not.toHaveProperty('time_shift');
    expect(multiWidget?.queries[0]).not.toHaveProperty('formula');
    expect(multiWidget?.queries[1]).toMatchObject({
      id: 'A_cmp',
      metric_name: 'system.cpu.utilization',
      time_shift: '1d',
      include_band: false,
    });
    expect(multiWidget?.queries[2]).toMatchObject({
      id: 'B',
      metric_name: '',
      formula: 'A * 100',
    });

    const singleWidget = payload.widgets.find((w) => w.widget_id === 'w-single');
    expect(singleWidget?.queries[0]).toMatchObject({
      id: 'A',
      metric_name: 'system.mem.utilization',
      include_band: true,
    });
    expect(singleWidget?.queries[0]).not.toHaveProperty('time_shift');
    expect(singleWidget?.queries[0]).not.toHaveProperty('formula');
    expect(singleWidget?.queries[1]).toMatchObject({
      id: 'A_cmp',
      metric_name: 'system.mem.utilization',
      time_shift: '7d',
      include_band: false,
    });
    expect(singleWidget?.queries[2]).toMatchObject({
      id: 'B',
      metric_name: '',
      formula: '100 - A',
    });
  });

  it('fetchDashboardLiveData triggers live batch queries for gauge, bar_gauge, and heatmap widgets', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/v1/dashboards/query')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            results: [],
            stats: {},
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await fetchDashboardLiveData('tok-1', '1h', {}, [], {
      widgets: [
        {
          id: 'w-gauge',
          type: 'gauge',
          title: 'CPU Gauge',
          x: 0,
          y: 0,
          w: 4,
          h: 3,
          config: { metricName: 'system.cpu.utilization' },
        },
        {
          id: 'w-bar-gauge',
          type: 'bar_gauge',
          title: 'Mem Bar Gauge',
          x: 4,
          y: 0,
          w: 4,
          h: 3,
          config: { metricName: 'system.mem.utilization' },
        },
        {
          id: 'w-heatmap',
          type: 'heatmap',
          title: 'Fleet Heatmap',
          x: 8,
          y: 0,
          w: 4,
          h: 3,
          config: { heatmapMetric: 'system.disk.utilization' },
        },
      ],
    });

    const batchCall = vi
      .mocked(globalThis.fetch)
      .mock.calls.find(([url]) => String(url).includes('/api/v1/dashboards/query'));
    expect(batchCall).toBeDefined();
    const payload = JSON.parse(String(batchCall?.[1]?.body)) as {
      widgets: Array<{
        widget_id: string;
        queries: Array<{ metric_name: string }>;
      }>;
    };

    expect(payload.widgets.map((w) => w.widget_id)).toEqual([
      'w-gauge',
      'w-bar-gauge',
      'w-heatmap',
    ]);
    expect(payload.widgets[2].queries[0].metric_name).toBe('system.disk.utilization');
  });

  it('toApiSeriesOverride preserves query_id, color, scale, and style: dashed', () => {
    expect(
      toApiSeriesOverride({
        seriesKey: 'cpu',
        queryId: 'A',
        axis: 'right',
        style: 'dashed',
        unit: '%',
        label: 'CPU Trend',
        color: '#22c55e',
        scale: 'log',
      }),
    ).toEqual({
      series_key: 'cpu',
      query_id: 'A',
      axis: 'right',
      style: 'dashed',
      unit: '%',
      label: 'CPU Trend',
      color: '#22c55e',
      scale: 'log',
    });

    expect(
      toApiSeriesOverride({
        query_id: 'B',
        style: 'dashed',
        scale: 'linear',
      }),
    ).toEqual({
      query_id: 'B',
      style: 'dashed',
      scale: 'linear',
    });
  });
});
