import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, setAuthSession } from '@zenvora/shell';
import * as tracesApi from './tracesApi';
import { TraceExplorerView } from './TraceExplorerView';

const TRACE_ID = '0af7651916cd43dd8448eb211c80319c';

function renderView() {
  const store = createAppStore();
  store.dispatch(
    setAuthSession({
      token: 'test-token',
      authMethod: 'token',
      userLabel: 'Viewer User',
      role: 'viewer',
    }),
  );
  return render(
    <Provider store={store}>
      <MemoryRouter>
        <TraceExplorerView />
      </MemoryRouter>
    </Provider>,
  );
}

describe('TraceExplorerView', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders trace list and loads nested waterfall on row click', async () => {
    const listSpy = vi.spyOn(tracesApi, 'fetchTraces').mockResolvedValue({
      tenant_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      window: '1h',
      limit: 20,
      offset: 0,
      total: 1,
      count: 1,
      items: [
        {
          trace_id: TRACE_ID,
          root_service: 'api-gateway',
          root_span_name: 'GET /orders',
          start_time: '2026-12-20T06:00:00.000Z',
          duration_ms: 120.5,
          span_count: 2,
          error_count: 1,
          status_code: 'ERROR',
        },
      ],
    });
    const detailSpy = vi.spyOn(tracesApi, 'fetchTraceById').mockResolvedValue({
      tenant_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      trace_id: TRACE_ID,
      span_count: 2,
      start_time: '2026-12-20T06:00:00.000Z',
      end_time: '2026-12-20T06:00:00.120Z',
      duration_ms: 120,
      spans: [
        {
          trace_id: TRACE_ID,
          span_id: '1111111111111111',
          parent_span_id: '',
          service_name: 'api-gateway',
          span_name: 'GET /orders',
          span_kind: 'SERVER',
          start_time: '2026-12-20T06:00:00.000Z',
          end_time: '2026-12-20T06:00:00.120Z',
          duration_ns: 120_000_000,
          duration_ms: 120,
          status_code: 'OK',
          status_message: '',
          resource_attrs: {},
          span_attrs: { 'http.status_code': '200' },
          events_json: '[]',
        },
        {
          trace_id: TRACE_ID,
          span_id: '2222222222222222',
          parent_span_id: '1111111111111111',
          service_name: 'orders-db',
          span_name: '<script>alert(1)</script>SELECT orders',
          span_kind: 'CLIENT',
          start_time: '2026-12-20T06:00:00.020Z',
          end_time: '2026-12-20T06:00:00.100Z',
          duration_ns: 80_000_000,
          duration_ms: 80,
          status_code: 'ERROR',
          status_message: 'timeout for [REDACTED_EMAIL]',
          resource_attrs: {},
          span_attrs: {},
          events_json: '[]',
        },
      ],
    });

    const { container } = renderView();

    await waitFor(() => {
      expect(screen.getByText(TRACE_ID)).toBeInTheDocument();
    });
    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByText('api-gateway')).toBeInTheDocument();
    expect(screen.getByText('120.5 ms')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('trace-list-row'));

    await waitFor(() => {
      expect(screen.getByTestId('trace-waterfall')).toBeInTheDocument();
    });
    expect(detailSpy).toHaveBeenCalledWith(TRACE_ID, 'test-token', expect.any(AbortSignal));

    const spanRows = screen.getAllByTestId('waterfall-span-row');
    expect(spanRows).toHaveLength(2);
    expect(spanRows[0]).toHaveAttribute('data-depth', '0');
    expect(spanRows[1]).toHaveAttribute('data-depth', '1');
    expect(spanRows[1]).toHaveAttribute('data-status', 'ERROR');
    expect(screen.getByText('timeout for [REDACTED_EMAIL]')).toBeInTheDocument();
    expect(screen.getByText('<script>alert(1)</script>SELECT orders')).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();
  });

  it('renders empty state when no traces match', async () => {
    vi.spyOn(tracesApi, 'fetchTraces').mockResolvedValue({
      tenant_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      window: '1h',
      limit: 20,
      offset: 0,
      total: 0,
      count: 0,
      items: [],
    });

    renderView();

    await waitFor(() => {
      expect(screen.getByText('No traces found')).toBeInTheDocument();
    });
  });

  it('renders error state when fetchTraces fails', async () => {
    vi.spyOn(tracesApi, 'fetchTraces').mockRejectedValue(new Error('HTTP 503 unavailable'));

    renderView();

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('HTTP 503 unavailable');
    });
  });
});
