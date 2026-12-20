import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAppStore,
  setAuthSession,
  setDataMode,
  setSelectedHostId,
} from '@zenvora/shell';
import * as logsApi from './logsApi';
import { LogExplorerView } from './LogExplorerView';
import { buildLogsCsv } from './logsUtils';

const mockChartInstance = {
  setOption: vi.fn(),
  resize: vi.fn(),
  dispose: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
};

vi.mock('echarts', () => ({
  init: vi.fn(() => mockChartInstance),
}));

class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function makeQueryResult(
  overrides: Partial<logsApi.LogsQueryResult> = {},
): logsApi.LogsQueryResult {
  return {
    logs: [
      {
        timestamp: '2026-12-06T00:05:00.000Z',
        host_id: 'web-02',
        severity: 'ERROR',
        source: 'otlp:checkout',
        service: 'checkout-api',
        body: 'upstream timeout for user [REDACTED_EMAIL]',
        pii_redacted: true,
        attributes: {
          'service.name': 'checkout-api',
          'http.status_code': '504',
        },
      },
    ],
    summary: {
      total: 42,
      errors: 7,
      warns: 5,
      distinct_hosts: 3,
      distinct_sources: 2,
    },
    has_any_logs: true,
    facets: {
      hosts: ['web-01', 'web-02'],
      sources: ['otlp:checkout', 'syslog'],
      services: ['checkout-api', 'auth-proxy'],
    },
    histogram: [
      {
        bucket: '2026-12-06T00:00:00.000Z',
        fatal: 0,
        error: 3,
        warn: 2,
        info: 10,
        debug: 1,
        trace: 0,
      },
      {
        bucket: '2026-12-06T00:05:00.000Z',
        fatal: 1,
        error: 4,
        warn: 3,
        info: 8,
        debug: 0,
        trace: 0,
      },
    ],
    truncated: false,
    ...overrides,
  };
}

describe('Phase 28 Logs Explorer U7-01..U7-09', () => {
  beforeEach(() => {
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
    mockChartInstance.setOption.mockClear();
    mockChartInstance.on.mockClear();
    mockChartInstance.off.mockClear();
    mockChartInstance.dispose.mockClear();
    window.localStorage.clear();
    window.location.hash = '#/logs';

    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:mock-url'),
      revokeObjectURL: vi.fn(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('U7-02 & U7-03: ignores uiShell.selectedHostId default, hydrates URL hash params, debounces auto-run, and highlights matches with <mark>', async () => {
    const fetchSpy = vi
      .spyOn(logsApi, 'fetchLogsQuery')
      .mockResolvedValue(makeQueryResult());

    const store = createAppStore();
    store.dispatch(setDataMode('live'));
    store.dispatch(setSelectedHostId('dev-host-01'));
    window.location.hash = '#/logs?host=web-02&severity=ERROR,FATAL&search=timeout';

    render(
      <Provider store={store}>
        <MemoryRouter>
          <LogExplorerView />
        </MemoryRouter>
      </Provider>,
    );

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalled();
    });

    const firstCallParams = fetchSpy.mock.calls[0][0];
    expect(firstCallParams.host_id).toBe('web-02');
    expect(firstCallParams.host_id).not.toBe('dev-host-01');
    expect(firstCallParams.severity).toEqual(['ERROR', 'FATAL']);
    expect(firstCallParams.search).toBe('timeout');

    await waitFor(() => {
      const marks = document.querySelectorAll('mark');
      expect(marks.length).toBeGreaterThan(0);
      expect(marks[0]).toHaveTextContent(/timeout/i);
    });

    // Debounced auto-run on search input change (no "Query Logs" button required)
    expect(screen.queryByRole('button', { name: 'Query Logs' })).not.toBeInTheDocument();
    const searchInput = screen.getByLabelText('Log Search');
    fireEvent.change(searchInput, { target: { value: 'gateway' } });

    await waitFor(
      () => {
        expect(fetchSpy.mock.calls.some((c) => c[0].search === 'gateway')).toBe(true);
      },
      { timeout: 1500 },
    );
  });

  it('U7-06 & U7-07: renders setup instructions when has_any_logs is false, Clear filters when 0 matches, and real summary KPIs', async () => {
    const fetchSpy = vi
      .spyOn(logsApi, 'fetchLogsQuery')
      .mockResolvedValueOnce(
        makeQueryResult({
          logs: [],
          has_any_logs: false,
          summary: {
            total: 0,
            errors: 0,
            warns: 0,
            distinct_hosts: 0,
            distinct_sources: 0,
          },
          histogram: [],
        }),
      )
      .mockResolvedValueOnce(
        makeQueryResult({
          logs: [],
          has_any_logs: true,
          summary: {
            total: 0,
            errors: 0,
            warns: 0,
            distinct_hosts: 0,
            distinct_sources: 0,
          },
        }),
      )
      .mockResolvedValueOnce(makeQueryResult());

    const store = createAppStore();
    store.dispatch(setDataMode('live'));

    render(
      <Provider store={store}>
        <MemoryRouter>
          <LogExplorerView />
        </MemoryRouter>
      </Provider>,
    );

    await waitFor(() => {
      expect(
        screen.getByText("Logs aren't being collected from any server yet"),
      ).toBeInTheDocument();
    });
    expect(screen.getByText(/ZENVORA_LOG_PATHS/)).toBeInTheDocument();
    expect(screen.getByText(/\/v1\/logs/)).toBeInTheDocument();

    // Trigger refresh -> second response has has_any_logs: true and logs: []
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => {
      expect(screen.getByText('No logs match the current filters')).toBeInTheDocument();
    });

    const clearBtn = screen.getByRole('button', { name: 'Clear filters' });
    fireEvent.click(clearBtn);

    await waitFor(() => {
      expect(fetchSpy.mock.calls.length).toBeGreaterThanOrEqual(3);
    });

    await waitFor(() => {
      expect(screen.getByText('42')).toBeInTheDocument();
      expect(screen.getByText('7')).toBeInTheDocument();
      expect(screen.getByText('5')).toBeInTheDocument();
    });
  });

  it('U7-01, U7-04, U7-05, U7-08, U7-09: live tail, histogram click, detail drawer + audited PII reveal, CSV sanitization, and copy link', async () => {
    vi.spyOn(logsApi, 'fetchLogsQuery').mockResolvedValue(
      makeQueryResult({ truncated: true }),
    );
    const contextSpy = vi.spyOn(logsApi, 'fetchLogContext').mockResolvedValue({
      host_id: 'web-02',
      before: [
        {
          timestamp: '2026-12-06T00:04:55.000Z',
          host_id: 'web-02',
          severity: 'INFO',
          body: 'request started',
        },
      ],
      after: [
        {
          timestamp: '2026-12-06T00:05:05.000Z',
          host_id: 'web-02',
          severity: 'WARN',
          body: 'retrying upstream',
        },
      ],
    });
    const revealSpy = vi.spyOn(logsApi, 'revealLogPii').mockResolvedValue({
      tenant_id: 'default',
      host_id: 'web-02',
      timestamp: '2026-12-06T00:05:00.000Z',
      source: 'otlp:checkout',
      body: 'upstream timeout for user alice@example.com',
      attributes: {
        'service.name': 'checkout-api',
        'user.email': 'alice@example.com',
      },
      audit_id: 'aud-123',
    });

    let streamCallback: ((batch: logsApi.LogEntry[]) => void) | null = null;
    const streamSpy = vi
      .spyOn(logsApi, 'streamLogs')
      .mockImplementation(async (_params, _token, onEntries) => {
        streamCallback = onEntries;
      });

    const store = createAppStore();
    store.dispatch(setDataMode('live'));
    store.dispatch(
      setAuthSession({
        token: 'tok-viewer',
        authMethod: 'token',
        userLabel: 'Viewer',
        role: 'viewer',
      }),
    );

    render(
      <Provider store={store}>
        <MemoryRouter>
          <LogExplorerView />
        </MemoryRouter>
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByText(/upstream timeout for user/)).toBeInTheDocument();
    });

    // U7-05: Histogram click filters to bucket
    const clickCall = mockChartInstance.on.mock.calls.find((c) => c[0] === 'click');
    expect(clickCall).toBeDefined();
    act(() => {
      clickCall?.[1]({ dataIndex: 0, seriesName: 'ERROR' });
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Clear bucket filter' })).toBeInTheDocument();
    });

    // U7-08: CSV formula sanitization + truncated export notice + Copy link
    const csv = buildLogsCsv([
      {
        timestamp: '2026-12-06T00:00:00Z',
        host_id: 'web-02',
        severity: 'INFO',
        body: '=CMD("calc")',
      },
    ]);
    expect(csv).toContain("'=CMD");

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(
      screen.getByText('Exported 1 of 42 matched logs (capped at 500).'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Copy link to query' }));
    expect(window.location.hash).toContain('#/logs?');

    // U7-01: Live tail + Pause/Resume + buffered count
    fireEvent.click(screen.getByRole('button', { name: 'Live' }));
    await waitFor(() => {
      expect(streamSpy).toHaveBeenCalled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    act(() => {
      streamCallback?.([
        {
          timestamp: '2026-12-06T00:06:00.000Z',
          host_id: 'web-02',
          severity: 'INFO',
          body: 'live buffered event',
        },
      ]);
    });
    expect(screen.getByText('1 buffered while paused')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => {
      expect(screen.getByText(/live buffered event/)).toBeInTheDocument();
    });

    // U7-04 & U7-09: Row click opens LogDetailDrawer; Reveal PII hidden for viewer
    fireEvent.click(screen.getByText(/upstream timeout for user/));
    await waitFor(() => {
      expect(contextSpy).toHaveBeenCalled();
    });
    const drawer = screen.getByRole('dialog');
    expect(within(drawer).getByText('Masked for privacy')).toBeInTheDocument();
    expect(within(drawer).getByText('request started')).toBeInTheDocument();
    expect(within(drawer).getByText('retrying upstream')).toBeInTheDocument();
    expect(within(drawer).getByRole('link', { name: 'View metrics at this time' })).toHaveAttribute(
      'href',
      expect.stringContaining('#/metrics?hosts=web-02&window=custom'),
    );
    expect(within(drawer).queryByRole('button', { name: 'Reveal PII' })).not.toBeInTheDocument();

    // Switch to admin -> Reveal PII is visible and audited
    act(() => {
      store.dispatch(
        setAuthSession({
          token: 'tok-admin',
          authMethod: 'token',
          userLabel: 'Admin',
          role: 'admin',
        }),
      );
    });

    const revealBtn = within(drawer).getByRole('button', { name: 'Reveal PII' });
    fireEvent.click(revealBtn);
    const reasonInput = within(drawer).getByLabelText('Audit reason');
    fireEvent.change(reasonInput, { target: { value: 'INC-402 investigation' } });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Confirm & reveal' }));

    await waitFor(() => {
      expect(revealSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          host_id: 'web-02',
          reason: 'INC-402 investigation',
        }),
        'tok-admin',
      );
    });
    expect(
      within(drawer).getByText('upstream timeout for user alice@example.com'),
    ).toBeInTheDocument();
    expect(within(drawer).getByText('alice@example.com')).toBeInTheDocument();
  });
});
