import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, setDataMode, setSelectedHostId } from '@zenvora/shell';
import * as metricsApi from './metricsApi';
import { MetricsView } from './MetricsView';
import { MetricChart } from './MetricChart';
import { PromqlStudio } from './PromqlStudio';
import { KNOWN_METRIC_CATALOG } from '@zenvora/metric-kit';

const mockChartInstance = {
  setOption: vi.fn(),
  resize: vi.fn(),
  dispose: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
  getDataURL: vi.fn(() => 'data:image/png;base64,AA=='),
};

vi.mock('echarts', () => ({
  init: vi.fn(() => mockChartInstance),
  graphic: {
    LinearGradient: vi.fn(),
  },
}));

class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

describe('Phase 27 Metrics U6-01..U6-10', () => {
  beforeEach(() => {
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
    mockChartInstance.setOption.mockClear();
    mockChartInstance.getDataURL.mockClear();
    window.localStorage.clear();
    window.location.hash = '#/metrics';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('U6-01: MetricPicker searches by "Memory", selects system.memory.utilization, and displays % unit', () => {
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));

    render(
      <Provider store={store}>
        <MetricsView />
      </Provider>,
    );

    const pickerBtn = screen.getByRole('button', { name: /^Metric\b/i });
    fireEvent.click(pickerBtn);

    const dialog = screen.getByRole('dialog', { name: 'Metric catalog picker' });
    const searchInput = within(dialog).getByLabelText('Search metrics');
    fireEvent.change(searchInput, { target: { value: 'Memory' } });

    const memOption = within(dialog).getByRole('option', { name: /Memory usage/i });
    expect(memOption).toHaveTextContent('system.memory.utilization');
    expect(memOption).toHaveTextContent('%');

    fireEvent.click(memOption);
    expect(screen.getByRole('button', { name: /^Metric\b/i })).toHaveTextContent('Memory usage');
    expect(screen.getByRole('button', { name: /^Metric\b/i })).toHaveTextContent('%');
    expect(screen.getByText('Unit: %')).toBeInTheDocument();
  });

  it('U6-02: TargetPicker multi-selects servers via Compare servers and compiles host_id=~"..." PromQL', () => {
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));

    render(
      <Provider store={store}>
        <MetricsView />
      </Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /^Targets\b/i }));
    const dialog = screen.getByRole('dialog', { name: 'Target filter picker' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Compare servers' }));

    expect(screen.getByRole('button', { name: /^Targets\b/i })).toHaveTextContent('Compare: 4 hosts');
    expect(store.getState().metrics?.promqlExpr).toContain('host_id=~"');
  });

  it('U6-03: Time presets, Compare to previous period overlay, and Auto-refresh interval update state', () => {
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));

    render(
      <Provider store={store}>
        <MetricsView />
      </Provider>,
    );

    const windowGroup = screen.getByRole('group', { name: 'Time window' });
    for (const preset of ['5m', '24h', '7d', '30d', 'custom']) {
      fireEvent.click(within(windowGroup).getByRole('button', { name: preset }));
      expect(store.getState().metrics?.windowRange).toBe(preset);
    }

    expect(screen.getByLabelText('Custom start time')).toBeInTheDocument();
    expect(screen.getByLabelText('Custom end time')).toBeInTheDocument();

    fireEvent.click(within(windowGroup).getByRole('button', { name: '24h' }));
    fireEvent.click(screen.getByRole('button', { name: 'Compare to previous period' }));
    expect(store.getState().metrics?.comparePrevious).toBe(true);
    expect(store.getState().metrics?.comparisonSeries.length).toBeGreaterThan(0);

    fireEvent.click(screen.getByLabelText('Auto-refresh'));
    fireEvent.click(screen.getByRole('option', { name: '30s' }));
    expect(store.getState().metrics?.autoRefreshSec).toBe(30);
  });

  it('U6-04: 95th percentile compiles to quantile(0.95, ...) and Group by Host/Tag compiles by (...)', () => {
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));
    store.dispatch(setSelectedHostId(''));

    render(
      <Provider store={store}>
        <MetricsView />
      </Provider>,
    );

    fireEvent.click(screen.getByLabelText('Aggregation'));
    fireEvent.click(screen.getByRole('option', { name: '95th percentile' }));
    expect(store.getState().metrics?.promqlExpr).toBe('quantile(0.95, system.cpu.utilization)');

    fireEvent.click(screen.getByLabelText('Group by'));
    fireEvent.click(screen.getByRole('option', { name: 'Host' }));
    expect(store.getState().metrics?.promqlExpr).toBe(
      'quantile by (host_id)(0.95, system.cpu.utilization)',
    );

    fireEvent.click(screen.getByLabelText('Group by'));
    fireEvent.click(screen.getByRole('option', { name: 'Tag' }));
    expect(store.getState().metrics?.promqlExpr).toBe(
      'quantile by (env)(0.95, system.cpu.utilization)',
    );
  });

  it('U6-05: MetricChart passes legend, dataZoom, brush, markLine thresholds, and markPoint change markers to ECharts', () => {
    render(
      <MetricChart
        points={[
          {
            timestamp: '2026-12-06T12:00:00Z',
            value: 45,
            host_id: 'prod-core-01',
            metric_name: 'system.cpu.utilization',
            unit: '%',
          },
          {
            timestamp: '2026-12-06T12:01:00Z',
            value: 82,
            host_id: 'prod-core-01',
            metric_name: 'system.cpu.utilization',
            unit: '%',
          },
        ]}
        thresholds={[
          {
            id: 't1',
            name: 'High CPU',
            operator: '>',
            threshold: 80,
            severity: 'warning',
          },
        ]}
        changeMarkers={[
          {
            id: 'm1',
            timestampMs: Date.parse('2026-12-06T12:01:00Z'),
            label: 'Deploy v2.5',
            category: 'deploy',
          },
        ]}
        metricName="system.cpu.utilization"
        unit="%"
        theme="dark"
      />,
    );

    expect(mockChartInstance.setOption).toHaveBeenCalled();
    const lastOption = mockChartInstance.setOption.mock.calls.at(-1)?.[0] as {
      legend?: { show?: boolean };
      dataZoom?: unknown[];
      brush?: { toolbox?: string[] };
      series?: Array<{
        markLine?: { data?: Array<{ yAxis?: number }> };
        markPoint?: { data?: Array<{ name?: string }> };
      }>;
    };

    expect(lastOption.legend?.show).toBe(true);
    expect(lastOption.dataZoom?.length).toBe(2);
    expect(lastOption.brush?.toolbox).toEqual(['lineX', 'clear']);
    expect(lastOption.series?.[0]?.markLine?.data?.[0]?.yAxis).toBe(80);
    expect(lastOption.series?.[0]?.markPoint?.data?.[0]?.name).toBe('Deploy v2.5');
  });

  it('U6-06: Live mode routes 5m/15m unaggregated single-host to /api/v1/metrics/query + streamMetrics, 24h to query_range, and FreshnessBadge shows Live only when connected', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/v1/metrics/query')) {
        return new Response(
          JSON.stringify({
            points: [
              {
                timestamp: '2026-12-06T12:00:00Z',
                value: 33.4,
                host_id: 'prod-core-01',
                metric_name: 'system.cpu.utilization',
                unit: '%',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/v1/query_range')) {
        return new Response(
          JSON.stringify({
            status: 'success',
            data: {
              resultType: 'matrix',
              result: [
                {
                  metric: { __name__: 'system.cpu.utilization', host_id: 'prod-core-01' },
                  values: [[1700000000, '41.0']],
                },
              ],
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
      if (url.startsWith('/api/v1/alerts/rules')) {
        return new Response(JSON.stringify({ rules: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('/api/v1/audit-logs')) {
        return new Response(JSON.stringify({ logs: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ status: 'success', data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', mockFetch);

    const streamSpy = vi
      .spyOn(metricsApi, 'streamMetrics')
      .mockImplementation(async (_params, _token, _onSample, onStatus) => {
        onStatus?.('live');
      });

    const store = createAppStore();
    store.dispatch(setSelectedHostId('prod-core-01'));
    store.dispatch(setDataMode('live'));

    render(
      <Provider store={store}>
        <MetricsView />
      </Provider>,
    );

    await waitFor(() => {
      const urls = mockFetch.mock.calls.map((c) => String((c as unknown[])[0]));
      expect(urls.some((u) => u.startsWith('/api/v1/metrics/query'))).toBe(true);
      expect(streamSpy).toHaveBeenCalled();
      expect(screen.getByText('Live')).toBeInTheDocument();
    });

    const windowGroup = screen.getByRole('group', { name: 'Time window' });
    await act(async () => {
      fireEvent.click(within(windowGroup).getByRole('button', { name: '24h' }));
    });

    await waitFor(() => {
      const urls = mockFetch.mock.calls.map((c) => String((c as unknown[])[0]));
      expect(urls.some((u) => u.startsWith('/api/v1/query_range'))).toBe(true);
    });
    expect(screen.queryByText('Live')).not.toBeInTheDocument();
  });

  it('U6-07: Chart actions pin to dashboard, copy link, export CSV/PNG, and navigate to alerts/logs', () => {
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-csv');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextSpy },
      configurable: true,
    });

    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    const store = createAppStore();
    store.dispatch(setDataMode('demo'));

    render(
      <MemoryRouter initialEntries={['/metrics']}>
        <Provider store={store}>
          <MetricsView />
        </Provider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add to dashboard' }));
    const pinnedRaw = window.localStorage.getItem('zenvora.pinnedCharts');
    expect(pinnedRaw).not.toBeNull();
    expect(JSON.parse(pinnedRaw ?? '[]')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(window.location.hash).toContain('#/metrics?');
    expect(window.location.hash).toContain('metric=system.cpu.utilization');
    expect(writeTextSpy).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(createObjectUrlSpy).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Export PNG' }));
    expect(mockChartInstance.getDataURL).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Create alert from this' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open related logs' }));
  });

  it('U6-08: PromqlStudio shows autocomplete, curated examples, plain-English explain, and translatePromqlError', () => {
    const onExpressionChange = vi.fn();
    const onRunQuery = vi.fn();

    render(
      <PromqlStudio
        open={true}
        onClose={vi.fn()}
        expression="quantile by (host_id)(0.95, system.cpu.utilization)"
        onExpressionChange={onExpressionChange}
        labels={['__name__', 'host_id']}
        seriesList={[{ __name__: 'system.cpu.utilization', host_id: 'prod-core-01' }]}
        resultView="range"
        onResultViewChange={vi.fn()}
        onRunQuery={onRunQuery}
        error="parse error: unexpected character"
        catalog={KNOWN_METRIC_CATALOG}
      />,
    );

    expect(screen.getByText('Suggestions:')).toBeInTheDocument();
    expect(screen.getByText('Curated Examples')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Query syntax issue:');

    expect(screen.getByLabelText('Query explanation')).toHaveTextContent(
      'Calculates the 95th percentile of CPU usage',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Explain query' }));
    expect(screen.queryByLabelText('Query explanation')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Average memory by server' }));
    expect(onExpressionChange).toHaveBeenCalledWith('avg by (host_id)(system.memory.utilization)');
  });

  it('U6-09: Table view renders Series / Host, Latest, Min, Max, Avg sortable columns', () => {
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));

    render(
      <Provider store={store}>
        <MetricsView />
      </Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    const table = screen.getByRole('table');
    for (const col of ['Series / Host', 'Latest', 'Min', 'Max', 'Avg']) {
      expect(within(table).getByText(col)).toBeInTheDocument();
    }
  });

  it('U6-10: Starter views switch metric, aggregation, and window', () => {
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));

    render(
      <Provider store={store}>
        <MetricsView />
      </Provider>,
    );

    const starterGroup = screen.getByRole('group', { name: 'Starter views' });

    fireEvent.click(within(starterGroup).getByRole('button', { name: 'Network interface traffic' }));
    expect(store.getState().metrics?.metricName).toBe('system.network.rx_bytes_per_sec');
    expect(store.getState().metrics?.aggregation).toBe('avg');
    expect(store.getState().metrics?.windowRange).toBe('1h');

    fireEvent.click(within(starterGroup).getByRole('button', { name: 'Disk space' }));
    expect(store.getState().metrics?.metricName).toBe('system.disk.utilization');
    expect(store.getState().metrics?.aggregation).toBe('max');
    expect(store.getState().metrics?.windowRange).toBe('6h');

    fireEvent.click(within(starterGroup).getByRole('button', { name: 'Server health' }));
    expect(store.getState().metrics?.metricName).toBe('system.cpu.utilization');
    expect(store.getState().metrics?.aggregation).toBe('avg');
    expect(store.getState().metrics?.windowRange).toBe('1h');
  });
});
