import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, setAuthSession, setDataMode } from '@zenvora/shell';
import { AlertRuleBuilderView } from './AlertRuleBuilderView';
import type {
  AlertRule,
  AlertSilence,
  FiringAlert,
  NotificationChannel,
} from './alertsApi';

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

const SEEDED_RULES: AlertRule[] = Array.from({ length: 7 }, (_, idx) => ({
  id: `rule-truth-${idx + 1}`,
  name: `Truth Alert Rule ${idx + 1}`,
  metric_name: 'system.cpu.utilization',
  aggregation: 'avg',
  operator: '>',
  threshold: 85,
  window_seconds: 300,
  severity: idx < 3 ? 'critical' : 'warning',
  enabled: true,
  target_type: 'all',
  channel_ids: ['ch-slack-1'],
  state: idx < 3 ? 'firing' : 'ok',
}));

const BASE_CHANNELS: NotificationChannel[] = [
  {
    id: 'ch-slack-1',
    name: 'SRE Slack',
    channel_type: 'slack',
    url: 'https://hooks.slack.com/services/T000/B000/TEST',
    secret_ref: 'vault://secret/alerts/slack',
    enabled: true,
    last_test_status: null,
    last_tested_at: null,
  },
];

const BASE_FIRING: FiringAlert[] = [
  {
    id: 'firing-1',
    incident_id: 'inc-101',
    rule_id: 'rule-truth-1',
    rule_name: 'Truth Alert Rule 1',
    title: 'High CPU on prod-web-01',
    host_id: 'prod-web-01',
    impact_count: 2,
    severity: 'critical',
    status: 'open',
    since: new Date(Date.now() - 12 * 60 * 1000).toISOString(),
    summary: 'CPU exceeded 85% for 5 minutes.',
  },
];

const BASE_SILENCES: AlertSilence[] = [
  {
    id: 'sil-1',
    target_type: 'host',
    target_value: 'maint-01',
    reason: 'Kernel upgrade',
    starts_at: new Date(Date.now() - 60_000).toISOString(),
    ends_at: new Date(Date.now() + 3_600_000).toISOString(),
    created_by: 'admin',
  },
];

function createLiveStore(role: 'admin' | 'operator' | 'viewer' = 'admin') {
  const store = createAppStore();
  store.dispatch(setDataMode('live'));
  store.dispatch(
    setAuthSession({
      token: 'test-token',
      authMethod: 'token',
      userLabel: 'tester',
      role,
    }),
  );
  return store;
}

function selectDropdownOption(ariaLabel: string, optionLabel: string | RegExp) {
  fireEvent.click(screen.getByRole('combobox', { name: ariaLabel }));
  const listbox = screen.getByRole('listbox');
  fireEvent.click(within(listbox).getByRole('option', { name: optionLabel }));
}

function renderView(
  initialEntries: string[] = ['/alert-rules'],
  store = createLiveStore('admin'),
) {
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={initialEntries}>
        <AlertRuleBuilderView />
      </MemoryRouter>
    </Provider>,
  );
}

describe('AlertRuleBuilderView (U8: Alert Rules)', () => {
  beforeEach(() => {
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
    mockChartInstance.setOption.mockClear();
    mockChartInstance.dispose.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('U8-10: renders 3 real KPI cards (Firing now, Rules enabled, Muted) with zero sparklines', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/alerts/rules')) {
        return new Response(
          JSON.stringify({
            rules: [
              ...SEEDED_RULES.slice(0, 3),
              {
                ...SEEDED_RULES[3],
                enabled: false,
                state: 'muted',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/v1/alerts/channels')) {
        return new Response(JSON.stringify({ channels: BASE_CHANNELS }), { status: 200 });
      }
      if (url.includes('/api/v1/alerts/firing')) {
        return new Response(JSON.stringify({ firing: BASE_FIRING }), { status: 200 });
      }
      if (url.includes('/api/v1/alerts/silences')) {
        return new Response(JSON.stringify({ silences: BASE_SILENCES }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderView();

    const firingCard = await screen.findByLabelText('Firing now');
    const enabledCard = screen.getByLabelText('Rules enabled');
    const mutedCard = screen.getByLabelText('Muted');

    expect(within(firingCard).getByText('1')).toBeInTheDocument();
    expect(within(enabledCard).getByText('3')).toBeInTheDocument();
    expect(within(mutedCard).getByText('2')).toBeInTheDocument(); // 1 muted rule + 1 active silence

    // Zero sparkline SVGs (<polyline> is only rendered by Sparkline, never by Icon)
    expect(firingCard.querySelectorAll('polyline')).toHaveLength(0);
    expect(enabledCard.querySelectorAll('svg')).toHaveLength(0);
    expect(mutedCard.querySelectorAll('svg')).toHaveLength(0);
  });

  it('U8-02 & U8-03: renders 6 templates, populates guided builder on click, and pre-fills from ?metric=&threshold=', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/alerts/rules')) {
        return new Response(JSON.stringify({ rules: [] }), { status: 200 });
      }
      if (url.includes('/api/v1/alerts/channels')) {
        return new Response(JSON.stringify({ channels: BASE_CHANNELS }), { status: 200 });
      }
      if (url.includes('/api/v1/alerts/firing')) {
        return new Response(JSON.stringify({ firing: [] }), { status: 200 });
      }
      if (url.includes('/api/v1/alerts/silences')) {
        return new Response(JSON.stringify({ silences: [] }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderView(['/alert-rules?metric=system.cpu.utilization&threshold=92']);

    // Deep-link pre-fill
    const thresholdInput = (await screen.findByLabelText('Threshold')) as HTMLInputElement;
    expect(thresholdInput.value).toBe('92');
    expect(screen.getByRole('combobox', { name: 'Metric' })).toHaveTextContent(
      /system\.cpu\.utilization/,
    );

    // All 6 built-in templates are rendered
    const expectedTemplates = [
      'High CPU',
      'Low disk space',
      'Host not reporting',
      'Service down',
      'High memory',
      'Network interface errors',
    ];
    for (const tplName of expectedTemplates) {
      expect(screen.getByRole('button', { name: tplName })).toBeInTheDocument();
    }

    // Clicking a template populates the guided sentence builder
    fireEvent.click(screen.getByRole('button', { name: 'High memory' }));
    expect(screen.getByRole('combobox', { name: 'Metric' })).toHaveTextContent(
      /system\.memory\.utilization/,
    );
    expect((screen.getByLabelText('Threshold') as HTMLInputElement).value).toBe('90');
    expect((screen.getByLabelText('Rule Name') as HTMLInputElement).value).toBe('High memory');
    expect(screen.getByTestId('rule-plain-summary')).toHaveTextContent(/90%/);
  });

  it('U8-01: warns on critical rule without channel and creates/tests a channel on Notification Channels tab', async () => {
    const channelsStore: NotificationChannel[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/v1/alerts/rules') && method === 'GET') {
        return new Response(JSON.stringify({ rules: [] }), { status: 200 });
      }
      if (url.endsWith('/api/v1/alerts/channels') && method === 'GET') {
        return new Response(JSON.stringify({ channels: channelsStore }), { status: 200 });
      }
      if (url.endsWith('/api/v1/alerts/channels') && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const created: NotificationChannel = {
          id: 'ch-new-1',
          name: body.name,
          channel_type: body.channel_type,
          url: body.url ?? '',
          secret_ref: body.secret_ref ?? null,
          enabled: true,
          last_test_status: null,
          last_tested_at: null,
        };
        channelsStore.push(created);
        return new Response(JSON.stringify(created), { status: 201 });
      }
      if (url.includes('/api/v1/alerts/channels/ch-new-1/test') && method === 'POST') {
        return new Response(JSON.stringify({ ok: true, status_code: 200 }), { status: 200 });
      }
      if (url.includes('/api/v1/alerts/firing')) {
        return new Response(JSON.stringify({ firing: [] }), { status: 200 });
      }
      if (url.includes('/api/v1/alerts/silences')) {
        return new Response(JSON.stringify({ silences: [] }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderView();

    // Default template is High CPU (critical) with 0 channels -> warning shown & Save rule disabled
    const warningBanner = await screen.findByTestId('critical-no-channel-warning');
    expect(warningBanner).toHaveTextContent(/no notification channel selected/i);
    expect(screen.getByRole('button', { name: 'Save rule' })).toBeDisabled();

    // Switch to Notification Channels tab
    fireEvent.click(screen.getByRole('tab', { name: /Notification Channels/i }));
    fireEvent.change(screen.getByLabelText(/Channel name/i), {
      target: { value: 'Ops Webhook' },
    });
    fireEvent.change(screen.getByLabelText(/Destination URL/i), {
      target: { value: 'https://hooks.internal/alerts' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add channel' }));

    await screen.findByText('Ops Webhook');
    expect(screen.getByText('Untested')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Send test' }));
    await screen.findByText('Delivered');
  });

  it('U8-04: clicking "Preview 7-day impact" calls /api/v1/alerts/rules/preview and renders firing count banner', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v1/alerts/rules/preview') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            points: [
              { timestamp: '2026-12-06T10:00:00Z', value: 78.2 },
              { timestamp: '2026-12-06T11:00:00Z', value: 91.4 },
            ],
            would_fire_count: 4,
            metric_found: true,
            data_points: 2,
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/alerts/rules')) {
        return new Response(JSON.stringify({ rules: [] }), { status: 200 });
      }
      if (url.includes('/api/v1/alerts/channels')) {
        return new Response(JSON.stringify({ channels: BASE_CHANNELS }), { status: 200 });
      }
      if (url.includes('/api/v1/alerts/firing')) {
        return new Response(JSON.stringify({ firing: [] }), { status: 200 });
      }
      if (url.includes('/api/v1/alerts/silences')) {
        return new Response(JSON.stringify({ silences: [] }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderView();

    const previewBtn = await screen.findByRole('button', { name: 'Preview 7-day impact' });
    fireEvent.click(previewBtn);

    const banner = await screen.findByTestId('backtest-would-fire-banner');
    expect(banner).toHaveTextContent('This rule would have fired 4 times in the last 7 days');
    expect(
      fetchMock.mock.calls.some(([req]) => String(req).includes('/api/v1/alerts/rules/preview')),
    ).toBe(true);
  });

  it('U8-05 & U8-09: filters rules, duplicates a rule, shows Error guidance, and preserves SEEDED_RULES when secondary endpoints fail', async () => {
    const rulesWithError: AlertRule[] = [
      ...SEEDED_RULES,
      {
        id: 'rule-error-1',
        name: 'Broken Custom Probe',
        metric_name: 'custom.missing.metric',
        aggregation: 'avg',
        operator: '>',
        threshold: 50,
        window_seconds: 300,
        severity: 'info',
        enabled: true,
        target_type: 'all',
        state: 'error',
        last_eval_error: 'Metric not found',
      },
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/alerts/rules')) {
        return new Response(JSON.stringify({ rules: rulesWithError }), { status: 200 });
      }
      // Simulate secondary endpoints failing (500) to verify Promise.allSettled resilience
      return new Response(JSON.stringify({ detail: 'Service unavailable' }), { status: 500 });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderView();

    // All 7 truth rules + error rule render even though secondary endpoints failed
    await screen.findByText('Truth Alert Rule 1');
    expect(screen.getByText('Truth Alert Rule 7')).toBeInTheDocument();
    expect(screen.getByText('Broken Custom Probe')).toBeInTheDocument();
    expect(screen.getByText(/Evaluation error: Metric not found/i)).toBeInTheDocument();
    expect(screen.getByText(/Fix guidance:/i)).toBeInTheDocument();

    // Filter by status = error
    selectDropdownOption('Filter by status', 'Error');
    expect(screen.getByText('Broken Custom Probe')).toBeInTheDocument();
    expect(screen.queryByText('Truth Alert Rule 1')).not.toBeInTheDocument();

    // Reset status, filter by severity = critical + search
    selectDropdownOption('Filter by status', 'All statuses');
    selectDropdownOption('Filter by severity', 'Critical');
    fireEvent.change(screen.getByLabelText('Search alert rules'), {
      target: { value: 'Rule 2' },
    });
    expect(screen.getByText('Truth Alert Rule 2')).toBeInTheDocument();
    expect(screen.queryByText('Truth Alert Rule 1')).not.toBeInTheDocument();

    // Duplicate rule opens builder in duplicate mode with (Copy)
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
    expect(screen.getByRole('heading', { name: 'Duplicate Alert Rule' })).toBeInTheDocument();
    expect((screen.getByLabelText('Rule Name') as HTMLInputElement).value).toBe(
      'Truth Alert Rule 2 (Copy)',
    );
  });

  it('U8-06 & U8-07: Firing Alerts tab acknowledges/mutes and links to /problems; Silences tab creates and cancels a silence', async () => {
    const silencesStore: AlertSilence[] = [...BASE_SILENCES];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v1/alerts/rules')) {
        return new Response(JSON.stringify({ rules: SEEDED_RULES }), { status: 200 });
      }
      if (url.includes('/api/v1/alerts/channels')) {
        return new Response(JSON.stringify({ channels: BASE_CHANNELS }), { status: 200 });
      }
      if (url.includes('/api/v1/alerts/firing')) {
        return new Response(JSON.stringify({ firing: BASE_FIRING }), { status: 200 });
      }
      if (url.includes('/api/v1/incidents/inc-101/acknowledge') && method === 'POST') {
        return new Response(JSON.stringify({ status: 'acknowledged' }), { status: 200 });
      }
      if (url.endsWith('/api/v1/alerts/silences') && method === 'GET') {
        return new Response(JSON.stringify({ silences: silencesStore }), { status: 200 });
      }
      if (url.endsWith('/api/v1/alerts/silences') && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const created: AlertSilence = {
          id: 'sil-new-1',
          target_type: body.target_type,
          target_value: body.target_value ?? '*',
          reason: body.reason,
          starts_at: body.starts_at ?? new Date().toISOString(),
          ends_at: body.ends_at,
          created_by: 'tester',
        };
        silencesStore.push(created);
        return new Response(JSON.stringify(created), { status: 201 });
      }
      if (url.includes('/api/v1/alerts/silences/') && method === 'DELETE') {
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderView();

    // Firing Alerts tab
    fireEvent.click(await screen.findByRole('tab', { name: /Firing Alerts/i }));
    await screen.findByText('High CPU on prod-web-01');
    expect(screen.getByRole('button', { name: 'Acknowledge' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mute' })).toBeInTheDocument();
    const viewProblemLink = screen.getByRole('link', { name: 'View Problem' });
    expect(viewProblemLink).toHaveAttribute('href', '/problems');

    // Acknowledge firing alert
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Acknowledged' })).toBeDisabled();
    });

    // Click Mute -> switches to Silences tab with prefill
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
    expect(screen.getByRole('heading', { name: 'Schedule Silence' })).toBeInTheDocument();

    // Create a silence
    fireEvent.change(screen.getByLabelText(/Reason/i), {
      target: { value: 'Planned deploy window' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create silence' }));
    await screen.findByText('Planned deploy window');

    // Cancel a silence
    const cancelButtons = screen.getAllByRole('button', { name: 'Cancel silence' });
    fireEvent.click(cancelButtons[0]);
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([req, reqInit]) =>
            String(req).includes('/api/v1/alerts/silences/') && reqInit?.method === 'DELETE',
        ),
      ).toBe(true);
    });
  });
});
