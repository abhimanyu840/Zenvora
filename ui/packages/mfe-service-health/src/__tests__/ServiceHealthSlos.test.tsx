import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, setAuthSession } from '@zenvora/shell';
import {
  ServiceHealthSlosView,
  type CapacityForecastResponse,
  type ChangeCorrelationsResponse,
  type ChangeEvent,
  type ExecutiveSummary,
  type ServiceDefinition,
  type SloEvaluation,
} from '../index';

const mockSetOption = vi.fn();
const mockResize = vi.fn();
const mockDispose = vi.fn();

vi.mock('echarts', () => ({
  init: vi.fn(() => ({
    setOption: mockSetOption,
    resize: mockResize,
    dispose: mockDispose,
  })),
}));

const SAMPLE_SERVICES: ServiceDefinition[] = [
  {
    id: 'svc-payments',
    tenant_id: 'default',
    name: 'Payments API',
    slug: 'payments-api',
    description: 'Core payment processing service',
    owner: 'team-payments',
    tier: 'critical',
    entity_ids: ['ent-1'],
    host_ids: ['prod-pay-01'],
    created_by: 'operator@zenvora.local',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-12T00:00:00Z',
    health_status: 'degraded',
    open_problems: 2,
    critical_problems: 1,
    slo_count: 1,
    slos_healthy: 0,
    slos_warning: 1,
    slos_breached: 0,
    slos_no_data: 0,
    slo_compliance_pct: 98.4,
  },
];

const SAMPLE_SLOS: SloEvaluation[] = [
  {
    slo: {
      id: 'slo-avail',
      tenant_id: 'default',
      service_id: 'svc-payments',
      service_name: 'Payments API',
      name: 'Payments Availability',
      indicator: 'availability',
      target_pct: 99.5,
      window_days: 30,
      metric_name: 'http.server.availability',
      threshold_value: null,
      comparator: '>=',
      enabled: true,
      created_by: 'operator@zenvora.local',
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-12T00:00:00Z',
    },
    observed_pct: 99.6,
    good_buckets: 996,
    total_buckets: 1000,
    budget_total_pct: 0.5,
    budget_consumed_pct: 20,
    error_budget_remaining_pct: 80.0,
    burn_rate: 1.5,
    status: 'warning',
    evaluated_at: '2026-12-12T12:00:00Z',
  },
  {
    slo: {
      id: 'slo-nodata',
      tenant_id: 'default',
      service_id: 'svc-payments',
      service_name: 'Payments API',
      name: 'Payments Cold-Start Latency',
      indicator: 'latency',
      target_pct: 95.0,
      window_days: 7,
      metric_name: 'http.server.duration_ms',
      threshold_value: 250,
      comparator: '<=',
      enabled: true,
      created_by: 'operator@zenvora.local',
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-12T00:00:00Z',
    },
    observed_pct: null,
    good_buckets: 0,
    total_buckets: 0,
    budget_total_pct: 5.0,
    budget_consumed_pct: null,
    error_budget_remaining_pct: null,
    burn_rate: null,
    status: 'no_data',
    evaluated_at: '2026-12-12T12:00:00Z',
  },
];

const SAMPLE_CAPACITY: CapacityForecastResponse = {
  metric: 'disk',
  metric_name: 'system.filesystem.utilization',
  window_days: 14,
  horizon_days: 30,
  forecasts: [
    {
      host_id: 'prod-pay-01',
      metric: 'disk',
      metric_name: 'system.filesystem.utilization',
      status: 'warning',
      current_pct: 76.0,
      slope_per_day: 2.0,
      r_squared: 0.94,
      days_to_full: 12.0,
      days_to_full_low: 9.0,
      days_to_full_high: 17.0,
      sample_count: 42,
      span_days: 14.0,
      summary_text: 'Disk /var full in ~12 days (range 9–17 days)',
      projection: [
        { day: 0, projected_pct: 76, low_pct: 74, high_pct: 78 },
        { day: 12, projected_pct: 100, low_pct: 95, high_pct: 100 },
      ],
    },
    {
      host_id: 'prod-new-02',
      metric: 'disk',
      metric_name: 'system.filesystem.utilization',
      status: 'insufficient_data',
      current_pct: null,
      slope_per_day: null,
      r_squared: null,
      days_to_full: null,
      days_to_full_low: null,
      days_to_full_high: null,
      sample_count: 1,
      span_days: 0.0,
      summary_text: 'Not enough historical data',
      projection: [],
    },
  ],
};

const SAMPLE_CORRELATIONS: ChangeCorrelationsResponse = {
  before_minutes: 120,
  after_minutes: 15,
  items: [
    {
      incident_id: 'inc-901',
      title: 'Payments 5xx spike on prod-pay-01',
      status: 'open',
      severity: 'critical',
      host_id: 'prod-pay-01',
      created_at: '2026-12-12T10:04:00Z',
      annotations: ['started 4 min after deploy Y'],
      correlations: [
        {
          change_id: 'chg-1',
          title: 'deploy Y',
          event_type: 'deploy',
          version: '2.14.0',
          occurred_at: '2026-12-12T10:00:00Z',
          delta_minutes: 4,
          annotation: 'started 4 min after deploy Y',
          match_reason: 'service',
        },
      ],
    },
  ],
};

const SAMPLE_CHANGES: ChangeEvent[] = [
  {
    id: 'chg-1',
    tenant_id: 'default',
    service_id: 'svc-payments',
    service_name: 'Payments API',
    host_id: 'prod-pay-01',
    event_type: 'deploy',
    title: 'deploy Y',
    version: '2.14.0',
    source: 'ui',
    actor: 'operator@zenvora.local',
    environment: 'production',
    occurred_at: '2026-12-12T10:00:00Z',
    metadata: {},
    created_by: 'operator@zenvora.local',
    created_at: '2026-12-12T10:00:00Z',
  },
];

const SAMPLE_EXECUTIVE: ExecutiveSummary = {
  workspace_name: 'default',
  generated_at: '2026-12-12T12:00:00Z',
  services_total: 1,
  services_healthy: 0,
  services_degraded: 1,
  services_critical: 0,
  services_no_data: 0,
  slos_total: 2,
  slos_evaluated: 1,
  slos_healthy: 0,
  slos_warning: 1,
  slos_breached: 0,
  availability_avg_pct: 99.6,
  target_avg_pct: 99.5,
  open_problems_total: 2,
  problems_by_severity: {
    critical: 1,
    high: 1,
    warning: 0,
    medium: 0,
    low: 0,
  },
  top_risks: [
    {
      kind: 'capacity',
      title: 'prod-pay-01 (disk)',
      severity: 'warning',
      detail: 'Disk /var full in ~12 days (range 9–17 days)',
    },
  ],
  trend: [
    { date: '2026-12-11', incidents_opened: 1, changes_recorded: 2 },
    { date: '2026-12-12', incidents_opened: 2, changes_recorded: 1 },
  ],
  services: SAMPLE_SERVICES,
};

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderView(options: { role?: 'admin' | 'operator' | 'viewer'; initialEntry?: string } = {}) {
  const store = createAppStore();
  store.dispatch(
    setAuthSession({
      token: 'test-token-123',
      authMethod: 'token',
      userLabel: options.role === 'viewer' ? 'viewer@zenvora.local' : 'operator@zenvora.local',
      role: options.role ?? 'operator',
    }),
  );

  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[options.initialEntry ?? '/service-health']}>
        <ServiceHealthSlosView />
      </MemoryRouter>
    </Provider>,
  );
}

describe('ServiceHealthSlosView (U14)', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    globalThis.fetch = fetchMock;
    fetchMock.mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/api/v1/services/executive-summary/export')) {
        return new Response('export-bytes', { status: 200 });
      }
      if (url.includes('/api/v1/services/executive-summary')) {
        return makeJsonResponse(SAMPLE_EXECUTIVE);
      }
      if (url.includes('/api/v1/services')) {
        return makeJsonResponse({ services: SAMPLE_SERVICES });
      }
      if (url.includes('/api/v1/slos')) {
        return makeJsonResponse({ slos: SAMPLE_SLOS });
      }
      if (url.includes('/api/v1/capacity/forecasts')) {
        return makeJsonResponse(SAMPLE_CAPACITY);
      }
      if (url.includes('/api/v1/changes/correlations')) {
        return makeJsonResponse(SAMPLE_CORRELATIONS);
      }
      if (url.includes('/api/v1/changes')) {
        return makeJsonResponse({ changes: SAMPLE_CHANGES });
      }
      return makeJsonResponse({}, 404);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders Services tab with owner, tier, health, open problems, and hides CRUD for viewer', async () => {
    const { container } = renderView({ role: 'viewer' });

    expect(await screen.findByText('Payments API')).toBeInTheDocument();
    expect(screen.getByText('team-payments')).toBeInTheDocument();
    expect(screen.getByText('critical')).toBeInTheDocument();
    expect(screen.getByText('Degraded')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();

    expect(screen.queryByRole('button', { name: /create service/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete/i })).not.toBeInTheDocument();

    expect(container.textContent).not.toMatch(/99\.95%|99\.99%/);
  });

  it('renders SLOs tab with error-budget remaining, burn rate, and honest No data when observed_pct is null', async () => {
    renderView({ initialEntry: '/service-health?tab=slos' });

    expect(await screen.findByText('Payments Availability')).toBeInTheDocument();
    expect(screen.getByText('80.0%')).toBeInTheDocument();
    expect(screen.getByText('Burn 1.50x')).toBeInTheDocument();
    expect(screen.getByText('Payments Cold-Start Latency')).toBeInTheDocument();
    expect(screen.getAllByText('No data yet').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Awaiting telemetry buckets')).toBeInTheDocument();
  });

  it('renders Capacity tab with forecast headline, confidence range, ECharts chart, and honest Not enough historical data', async () => {
    const { container } = renderView({ initialEntry: '/service-health?tab=capacity' });

    expect(await screen.findByText('Disk /var full in ~12 days (range 9–17 days)')).toBeInTheDocument();
    expect(screen.getByText('prod-pay-01')).toBeInTheDocument();
    expect(screen.getByText('Not enough historical data')).toBeInTheDocument();
    expect(screen.getByText('prod-new-02')).toBeInTheDocument();
    await waitFor(() => expect(mockSetOption).toHaveBeenCalled());

    expect(container.textContent).not.toMatch(/headroom/i);
    expect(container.textContent).not.toMatch(/99\.9%|99\.95%|99\.99%/);
  });

  it('renders Changes tab with deploy correlation annotation and hides ingest form for viewer role', async () => {
    renderView({ role: 'viewer', initialEntry: '/service-health?tab=changes' });

    expect(await screen.findByText('started 4 min after deploy Y')).toBeInTheDocument();
    expect(
      screen.getByText(/Correlations use recorded change events \(manual API\/UI ingest\)\./i),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Record Change Event/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete/i })).not.toBeInTheDocument();
  });

  it('allows operator to see Record Change Event button on Changes tab', async () => {
    renderView({ role: 'operator', initialEntry: '/service-health?tab=changes' });

    expect(await screen.findByText('started 4 min after deploy Y')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Record Change Event/i })).toBeInTheDocument();
  });

  it('renders Executive tab with availability vs target, n/a fallback, and triggers PDF/CSV export', async () => {
    renderView({ initialEntry: '/service-health?tab=executive' });

    expect(await screen.findByText('99.60%')).toBeInTheDocument();
    expect(screen.getByText(/Target avg: 99\.50%/)).toBeInTheDocument();
    expect(screen.getByText('Top Risks')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Export CSV/i }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/services/executive-summary/export?format=csv',
        expect.objectContaining({ method: 'GET' }),
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /Export PDF/i }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/services/executive-summary/export?format=pdf',
        expect.objectContaining({ method: 'GET' }),
      );
    });
  });

  it('shows honest n/a when availability_avg_pct is null on Executive tab', async () => {
    fetchMock.mockImplementationOnce(async () =>
      makeJsonResponse({
        ...SAMPLE_EXECUTIVE,
        availability_avg_pct: null,
        target_avg_pct: null,
        slos_evaluated: 0,
        trend: [],
      }),
    );

    const { container } = renderView({ initialEntry: '/service-health?tab=executive' });
    expect(await screen.findByText('n/a — no SLOs reporting')).toBeInTheDocument();
    expect(screen.getByText('No trend history yet')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/99\.9%|99\.95%|99\.99%/);
  });
});
