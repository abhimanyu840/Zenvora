import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App, { MAX_CHART_POINTS } from './App';
import MetricChart from './components/MetricChart';
import type { MetricPoint, StreamStatus } from './api/metrics';
import * as metricsApi from './api/metrics';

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

vi.mock('./api/metrics', async () => {
  const actual = await vi.importActual<typeof import('./api/metrics')>('./api/metrics');
  return {
    ...actual,
    fetchMetricsQuery: vi.fn(),
    streamMetrics: vi.fn(),
  };
});

class MockResizeObserver {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}

beforeEach(() => {
  vi.clearAllMocks();
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
});

describe('Zenvora Live Metrics Dashboard', () => {
  it('renders controls and calls fetchMetricsQuery on mount and control changes', async () => {
    const mockedQuery = vi.mocked(metricsApi.fetchMetricsQuery);
    const mockedStream = vi.mocked(metricsApi.streamMetrics);

    mockedQuery.mockResolvedValue([
      {
        timestamp: '2026-12-05T08:00:00Z',
        value: 42.5,
        host_id: 'dev-host-01',
        metric_name: 'system.cpu.utilization',
        unit: '%',
      },
    ]);
    mockedStream.mockImplementation(async () => undefined);

    render(<App />);

    const metricSelect = screen.getByLabelText(/metric/i) as HTMLSelectElement;
    const hostInput = screen.getByLabelText(/host/i) as HTMLInputElement;
    const btn15m = screen.getByRole('button', { name: '15m' });
    const btn1h = screen.getByRole('button', { name: '1h' });
    const btn6h = screen.getByRole('button', { name: '6h' });

    expect(metricSelect).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'system.cpu.utilization' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'system.memory.utilization' })).toBeInTheDocument();
    expect(hostInput.value).toBe('dev-host-01');
    expect(btn15m).toBeInTheDocument();
    expect(btn1h).toBeInTheDocument();
    expect(btn6h).toBeInTheDocument();

    await waitFor(() => {
      expect(mockedQuery).toHaveBeenCalledWith(
        {
          metric_name: 'system.cpu.utilization',
          host_id: 'dev-host-01',
          window: '15m',
        },
        expect.any(String),
        expect.any(AbortSignal),
      );
    });

    fireEvent.change(metricSelect, { target: { value: 'system.memory.utilization' } });
    await waitFor(() => {
      expect(mockedQuery).toHaveBeenCalledWith(
        {
          metric_name: 'system.memory.utilization',
          host_id: 'dev-host-01',
          window: '15m',
        },
        expect.any(String),
        expect.any(AbortSignal),
      );
    });

    fireEvent.click(btn1h);
    await waitFor(() => {
      expect(mockedQuery).toHaveBeenCalledWith(
        {
          metric_name: 'system.memory.utilization',
          host_id: 'dev-host-01',
          window: '1h',
        },
        expect.any(String),
        expect.any(AbortSignal),
      );
    });
  });

  it('subscribes to streamMetrics and caps buffered chart points at MAX_CHART_POINTS', async () => {
    const mockedQuery = vi.mocked(metricsApi.fetchMetricsQuery);
    const mockedStream = vi.mocked(metricsApi.streamMetrics);

    const initialPoints: MetricPoint[] = Array.from({ length: MAX_CHART_POINTS }, (_, idx) => ({
      timestamp: new Date(1700000000000 + idx * 1000).toISOString(),
      value: idx % 100,
      host_id: 'dev-host-01',
      metric_name: 'system.cpu.utilization',
      unit: '%',
    }));

    mockedQuery.mockResolvedValue(initialPoints);

    let capturedOnSample: ((point: MetricPoint) => void) | undefined;
    let capturedOnStatus: ((status: StreamStatus) => void) | undefined;

    mockedStream.mockImplementation(async (_params, _token, onSample, onStatus) => {
      capturedOnSample = onSample;
      capturedOnStatus = onStatus;
      onStatus('live');
    });

    render(<App />);

    await waitFor(() => {
      expect(mockedStream).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByText(/^live$/i)).toBeInTheDocument();

    act(() => {
      capturedOnStatus?.('live');
      capturedOnSample?.({
        timestamp: new Date(1700000000000 + (MAX_CHART_POINTS + 1) * 1000).toISOString(),
        value: 88.8,
        host_id: 'dev-host-01',
        metric_name: 'system.cpu.utilization',
        unit: '%',
      });
    });

    await waitFor(() => {
      const lastCall = mockChartInstance.setOption.mock.calls.at(-1);
      expect(lastCall).toBeDefined();
      const option = lastCall?.[0] as { series: Array<{ data: Array<[string, number]> }> };
      expect(option.series[0].data.length).toBe(MAX_CHART_POINTS);
      expect(option.series[0].data.at(-1)?.[1]).toBe(88.8);
    });
  });

  it('initializes ECharts on mount and disposes cleanly on unmount under React 19 StrictMode', () => {
    const points: MetricPoint[] = [
      {
        timestamp: '2026-12-05T08:00:00Z',
        value: 55.2,
        host_id: 'dev-host-01',
        metric_name: 'system.cpu.utilization',
        unit: '%',
      },
    ];

    const { unmount } = render(
      <StrictMode>
        <MetricChart points={points} metricName="system.cpu.utilization" unit="%" />
      </StrictMode>,
    );

    expect(mockChartInstance.setOption).toHaveBeenCalled();
    unmount();
    expect(mockChartInstance.dispose).toHaveBeenCalled();
  });
});
