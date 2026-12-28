import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, setDataMode, setSelectedHostId } from '@zenvora/shell';
import * as metricsApi from './metricsApi';
import { MetricsView } from './MetricsView';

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

describe('mfe-metrics PromQL v1 API client & expression builder', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('compiles Visual Builder options into a valid PromQL expression', () => {
    expect(
      metricsApi.buildPromqlExpression({
        metric: 'system.cpu.utilization',
        aggregation: 'avg',
        hostId: 'prod-01',
        byLabel: 'host_id',
      }),
    ).toBe('avg by (host_id)(system.cpu.utilization{host_id="prod-01"})');

    expect(
      metricsApi.buildPromqlExpression({
        metric: 'system.memory.utilization',
        aggregation: 'none',
      }),
    ).toBe('system.memory.utilization');
  });

  it('calls /api/v1/query_range (not /api/v1/promql/query_range) and returns matrix series', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          status: 'success',
          data: {
            resultType: 'matrix',
            result: [
              {
                metric: { __name__: 'system.cpu.utilization', host_id: 'prod-01' },
                values: [
                  [1700000000, '42.5'],
                  [1700000060, '44.0'],
                ],
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', mockFetch);

    const series = await metricsApi.fetchPromqlQueryRange(
      {
        query: 'avg by (host_id)(system.cpu.utilization{host_id="prod-01"})',
        start: '1700000000',
        end: '1700000900',
        step: '60s',
      },
      'test-token',
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const requestedUrl = String((mockFetch.mock.calls[0] as unknown[])[0]);
    expect(requestedUrl).toContain('/api/v1/query_range?');
    expect(requestedUrl).not.toContain('/api/v1/promql/');
    expect(series).toHaveLength(1);
    expect(series[0].metric.host_id).toBe('prod-01');
    expect(series[0].values[1]).toEqual([1700000060, '44.0']);
  });
});

describe('MetricsView Visual Builder, PromQL Studio, Instant Table & Demo/Live parity', () => {
  beforeEach(() => {
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders Visual Metric Builder, Range Chart, and Instant Table in demo mode with zero fetch calls', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const store = createAppStore();
    store.dispatch(setDataMode('demo'));
    store.dispatch(setSelectedHostId(''));

    render(
      <Provider store={store}>
        <MetricsView />
      </Provider>,
    );

    expect(screen.getByRole('button', { name: /^Metric\b/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Targets\b/i })).toBeInTheDocument();
    expect(screen.getByLabelText('Aggregation')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Time window' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Stream source' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Advanced query' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Table' })).toBeInTheDocument();
    expect(screen.getByTestId('metric-chart')).toBeInTheDocument();
    expect(screen.queryByText('dev-host-01')).not.toBeInTheDocument();

    // Switch to Table view
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    const table = screen.getByRole('table');
    expect(table).toBeInTheDocument();
    expect(screen.queryByText('dev-host-01')).not.toBeInTheDocument();
    expect(within(table).getAllByText(/prod-core-01/).length).toBeGreaterThan(0);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('opens PromQL Studio native Drawer, inserts label/series chips, and executes query', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const store = createAppStore();
    store.dispatch(setDataMode('demo'));
    store.dispatch(setSelectedHostId(''));

    render(
      <Provider store={store}>
        <MetricsView />
      </Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Advanced query' }));

    const dialog = document.querySelector('dialog') as HTMLDialogElement;
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute('open');
    expect(dialog).toHaveAttribute('closedby', 'any');

    const exprInput = screen.getByLabelText('PromQL Expression') as HTMLTextAreaElement;
    expect(exprInput.value).toContain('system.cpu.utilization');

    // Click a label chip and run query
    const hostChip = screen.getByRole('button', { name: 'host_id' });
    fireEvent.click(hostChip);
    expect(exprInput.value).toContain('host_id');

    fireEvent.click(screen.getByRole('button', { name: 'Run Query' }));
    expect(screen.getByTestId('metric-chart')).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('re-fetches /api/v1/query_range and /api/v1/labels when switching from demo to live mode', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/v1/query_range')) {
        return new Response(
          JSON.stringify({
            status: 'success',
            data: {
              resultType: 'matrix',
              result: [
                {
                  metric: { __name__: 'system.cpu.utilization', host_id: 'live-node-01' },
                  values: [[1700000000, '55.2']],
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/v1/labels')) {
        return new Response(
          JSON.stringify({ status: 'success', data: ['__name__', 'host_id', 'region'] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/v1/series')) {
        return new Response(
          JSON.stringify({
            status: 'success',
            data: [{ __name__: 'system.cpu.utilization', host_id: 'live-node-01' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/v1/metrics/query')) {
        return new Response(
          JSON.stringify({
            points: [
              {
                timestamp: '2026-12-06T00:00:00Z',
                value: 55.2,
                host_id: 'live-node-01',
                metric_name: 'system.cpu.utilization',
                unit: '%',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ status: 'success', data: [] }), { status: 200 });
    });
    vi.stubGlobal('fetch', mockFetch);
    const streamSpy = vi
      .spyOn(metricsApi, 'streamMetrics')
      .mockImplementation(async () => undefined);

    const store = createAppStore();
    store.dispatch(setDataMode('demo'));
    store.dispatch(setSelectedHostId(''));

    render(
      <Provider store={store}>
        <MetricsView />
      </Provider>,
    );

    expect(mockFetch).not.toHaveBeenCalled();

    await act(async () => {
      store.dispatch(setDataMode('live'));
    });

    await waitFor(() => {
      const urls = mockFetch.mock.calls.map((c) => String((c as unknown[])[0]));
      expect(urls.some((u) => u.startsWith('/api/v1/query_range'))).toBe(true);
      expect(urls.some((u) => u.startsWith('/api/v1/labels'))).toBe(true);
    });

    streamSpy.mockRestore();
  });
});
