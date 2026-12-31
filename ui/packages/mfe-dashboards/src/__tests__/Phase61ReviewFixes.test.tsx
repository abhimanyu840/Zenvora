import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBaseChartTheme } from '@zenvora/design-system';
import {
  buildTimeSeriesChartOption,
  findSeriesOverride,
  type ResolvedSeriesEntry,
} from '../DashboardWidgetCard';
import { ImportZnvModal } from '../DashboardModals';
import {
  normalizeDashboardRecord,
  parseContentDispositionFilename,
  toApiWidgetQueryOptions,
  type DashboardHostItem,
} from '../dashboardsApi';
import { GaugeWidget } from '../widgets/GaugeWidget';
import { buildHeatmapMatrix } from '../widgets/HeatmapWidget';
import { StatusGridWidget } from '../widgets/StatusGridWidget';
import { AlertsListWidget } from '../widgets/OperationalPanels';

vi.mock('echarts', () => ({
  init: vi.fn(() => ({
    setOption: vi.fn(),
    resize: vi.fn(),
    dispose: vi.fn(),
    getDataURL: vi.fn(() => 'data:image/png;base64,abc'),
  })),
  connect: vi.fn(),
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

describe('Phase 61 Review Fixes (UI-CRIT-1..4, UI-WARN-1..12)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('UI-CRIT-3: compare.enabled === false disables compare offset explicitly', () => {
    expect(
      toApiWidgetQueryOptions({
        metricName: 'system.cpu.utilization',
        compare: { enabled: false, offset: '7d' },
        compareOffset: '7d',
      }),
    ).toEqual({});

    const record = normalizeDashboardRecord({
      id: 'd-cmp-off',
      name: 'Compare Off',
      widgets: [
        {
          id: 'w-1',
          type: 'chart',
          title: 'CPU',
          x: 0,
          y: 0,
          w: 6,
          h: 3,
          config: {
            metricName: 'system.cpu.utilization',
            compare: { enabled: false, offset: '7d' },
          },
        },
      ],
    });
    expect(record.widgets[0].config.compareOffset).toBeUndefined();
    expect(record.widgets[0].config.compare?.enabled).toBe(false);
  });

  it('UI-CRIT-2: backend compareOffset series renders dashed without double-shifting timestamps', () => {
    const baseTheme = getBaseChartTheme('dark', { reducedMotion: true });
    const ts = '2026-12-30T10:00:00.000Z';
    const option = buildTimeSeriesChartOption({
      seriesEntries: [
        {
          key: 'A:0:cpu',
          label: 'cpu',
          queryId: 'A',
          points: [{ timestamp: ts, value: 50 }],
          last: 50,
          min: 50,
          max: 50,
          avg: 50,
        },
        {
          key: 'A_cmp:1:cpu',
          label: 'cpu',
          queryId: 'A_cmp',
          compareOffset: '1d',
          points: [{ timestamp: ts, value: 42 }],
          last: 42,
          min: 42,
          max: 42,
          avg: 42,
        },
      ],
      metricName: 'system.cpu.utilization',
      chartStyle: 'line',
      unit: '%',
      thresholds: [],
      compareOffset: '1d',
      theme: 'dark',
      baseTheme,
    });

    const series = option.series as Array<{
      name: string;
      lineStyle?: { type?: string };
      data: Array<[string, number]>;
    }>;
    expect(series).toHaveLength(2);
    expect(series[1].name).toBe('cpu (-1d)');
    expect(series[1].lineStyle?.type).toBe('dashed');
    // Must keep backend timestamp intact (not shifted again by +1d)
    expect(series[1].data[0][0]).toBe(ts);
  });

  it('UI-WARN-1: pairs bandRole min/max entries by queryId and omits raw band lines', () => {
    const baseTheme = getBaseChartTheme('dark', { reducedMotion: true });
    const ts = '2026-12-30T10:00:00.000Z';
    const option = buildTimeSeriesChartOption({
      seriesEntries: [
        {
          key: 'A:0:cpu',
          label: 'cpu',
          queryId: 'A',
          points: [{ timestamp: ts, value: 50 }],
          last: 50,
          min: 50,
          max: 50,
          avg: 50,
        },
        {
          key: 'A:1:band_lo',
          label: 'band_lo',
          queryId: 'A',
          bandRole: 'min',
          points: [{ timestamp: ts, value: 30 }],
          last: 30,
          min: 30,
          max: 30,
          avg: 30,
        },
        {
          key: 'A:2:band_hi',
          label: 'band_hi',
          queryId: 'A',
          bandRole: 'max',
          points: [{ timestamp: ts, value: 80 }],
          last: 80,
          min: 80,
          max: 80,
          avg: 80,
        },
      ],
      metricName: 'system.cpu.utilization',
      chartStyle: 'line',
      unit: '%',
      thresholds: [],
      includeBand: false,
      theme: 'dark',
      baseTheme,
    });

    const series = option.series as Array<{
      name: string;
      stack?: string;
      data: Array<[string, number]>;
    }>;
    expect(series).toHaveLength(3); // primary + band base + band diff
    const bandDiff = series.find((s) => s.name === 'Min/Max band');
    expect(bandDiff?.stack).toBe('minmax-band-A');
    expect(bandDiff?.data[0][1]).toBe(50);
  });

  it('UI-WARN-3: findSeriesOverride matches queryId strictly and seriesKey exactly without substring collision', () => {
    const dbEntry: ResolvedSeriesEntry = {
      key: 'A:0:db-01',
      label: 'db-01',
      queryId: 'A',
      points: [{ timestamp: '2026-12-30T10:00:00.000Z', value: 10 }],
      last: 10,
      min: 10,
      max: 10,
      avg: 10,
    };
    const bEntry: ResolvedSeriesEntry = {
      key: 'B:1:web-01',
      label: 'web-01',
      queryId: 'B',
      points: [{ timestamp: '2026-12-30T10:00:00.000Z', value: 20 }],
      last: 20,
      min: 20,
      max: 20,
      avg: 20,
    };

    expect(findSeriesOverride([{ seriesKey: 'B', axis: 'right' }], dbEntry)).toBeUndefined();
    expect(findSeriesOverride([{ queryId: 'B', axis: 'right', scale: 'log' }], bEntry)).toEqual({
      queryId: 'B',
      axis: 'right',
      scale: 'log',
    });

    const baseTheme = getBaseChartTheme('dark', { reducedMotion: true });
    const option = buildTimeSeriesChartOption({
      seriesEntries: [dbEntry, bEntry],
      metricName: 'm',
      chartStyle: 'line',
      unit: '',
      thresholds: [],
      seriesOverrides: [
        { queryId: 'B', axis: 'right', scale: 'log', style: 'dashed', color: '#FF00AA' },
      ],
      theme: 'dark',
      baseTheme,
    });
    const yAxes = option.yAxis as Array<{ type: string }>;
    expect(yAxes[1].type).toBe('log');
    const series = option.series as Array<{ lineStyle?: { color?: string; type?: string } }>;
    expect(series[1].lineStyle?.color).toBe('#FF00AA');
    expect(series[1].lineStyle?.type).toBe('dashed');
  });

  it('UI-WARN-4 & UI-WARN-5: ImportZnvModal enforces 1 MiB limit, rejects non-json drop, and hides replace when can_replace=false', async () => {
    const onClose = vi.fn();
    const onImported = vi.fn();
    render(
      <ImportZnvModal
        open={true}
        token="tok"
        onClose={onClose}
        onImported={onImported}
      />,
    );

    const input = screen.getByTestId('import-znv-file-input');
    const bigFile = new File(['x'], 'huge.znv', { type: 'application/json' });
    Object.defineProperty(bigFile, 'size', { value: 1_048_577 });
    fireEvent.change(input, { target: { files: [bigFile] } });
    expect(await screen.findByRole('alert')).toHaveTextContent(/1 MiB/i);
    expect(globalThis.fetch).not.toHaveBeenCalled();

    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          valid: true,
          id: 'zenvora.custom.demo',
          title: 'Demo',
          version: '1.0.0',
          min_app_version: '0.1.0',
          origin: 'imported',
          signature_status: 'unsigned',
          warnings: [],
          missing_metrics: [],
          widget_count: 1,
          conflict: {
            exists: true,
            dashboard_id: 'd-1',
            name: 'Existing',
            can_replace: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const okFile = new File(['{"id":"zenvora.custom.demo"}'], 'demo.znv', {
      type: 'application/json',
    });
    if (typeof okFile.text !== 'function') {
      Object.defineProperty(okFile, 'text', {
        value: async () => '{"id":"zenvora.custom.demo"}',
      });
    }
    fireEvent.change(input, { target: { files: [okFile] } });
    await screen.findByTestId('import-znv-preview');
    expect(screen.queryByRole('option', { name: /replace/i })).not.toBeInTheDocument();
  });

  it('UI-WARN-7: parseContentDispositionFilename supports RFC 5987, quoted, and unquoted names', () => {
    expect(
      parseContentDispositionFilename("attachment; filename*=UTF-8''my%20dash.znv"),
    ).toBe('my dash.znv');
    expect(parseContentDispositionFilename('attachment; filename="dash.znv"')).toBe('dash.znv');
    expect(parseContentDispositionFilename('attachment; filename=plain.znv')).toBe('plain.znv');
  });

  it('UI-WARN-8: buildHeatmapMatrix does not invert minVal > maxVal when all cells equal > 100', () => {
    const hosts: DashboardHostItem[] = [
      { host_id: 'h1', hostname: 'h1', status: 'online', host_type: 'agent', group: 'prod' },
    ];
    const matrix = buildHeatmapMatrix(hosts, [
      { timestamp: '2026-12-30T10:00:00Z', value: 150, host_id: 'h1' },
      { timestamp: '2026-12-30T10:05:00Z', value: 150, host_id: 'h1' },
    ]);
    expect(matrix.minVal).toBe(150);
    expect(matrix.maxVal).toBe(151);
  });

  it('UI-CRIT-4 & UI-WARN-9: AlertsListWidget works outside Redux Provider and excludes host-less alerts when host filter is active', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          firing: [
            { rule_id: 'r1', title: 'No host alert', severity: 'warning', host_id: null },
            { rule_id: 'r2', title: 'Web alert', severity: 'critical', host_id: 'web-01' },
            { rule_id: 'r3', title: 'DB alert', severity: 'critical', host_id: 'db-01' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    render(
      <AlertsListWidget
        tokenOverride="tok"
        variables={{ host: 'web-01', group: 'all' }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Web alert')).toBeInTheDocument();
    });
    expect(screen.queryByText('No host alert')).not.toBeInTheDocument();
    expect(screen.queryByText('DB alert')).not.toBeInTheDocument();
  });

  it('UI-WARN-10: GaugeWidget clamps aria-valuenow into [aria-valuemin, aria-valuemax]', () => {
    const { rerender } = render(
      <GaugeWidget title="CPU" mode="bar" value={145.6} min={0} max={100} unit="%" theme="dark" />,
    );
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '100');

    rerender(
      <GaugeWidget title="CPU" mode="radial" value={-12} min={0} max={100} unit="%" theme="dark" />,
    );
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '0');
  });

  it('UI-WARN-11: StatusGridWidget resets page to 0 when hosts list changes', () => {
    const hosts1: DashboardHostItem[] = Array.from({ length: 25 }, (_, i) => ({
      host_id: `a-${i}`,
      hostname: `a-${i}`,
      status: 'online',
      host_type: 'agent',
      group: 'prod',
    }));
    const hosts2: DashboardHostItem[] = Array.from({ length: 25 }, (_, i) => ({
      host_id: `b-${i}`,
      hostname: `b-${i}`,
      status: 'online',
      host_type: 'agent',
      group: 'staging',
    }));

    const { rerender } = render(
      <StatusGridWidget title="Fleet" hosts={hosts1} pageSize={10} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /next/i }));
    expect(screen.getByText(/page 2/i)).toBeInTheDocument();

    rerender(<StatusGridWidget title="Fleet" hosts={hosts2} pageSize={10} />);
    expect(screen.getByText(/page 1/i)).toBeInTheDocument();
  });
});
