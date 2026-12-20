import fs from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(__dirname, '..', 'ai-workspace', 'screenshots', 'u14');

function assertLocalUrl(url: string): void {
  if (url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('about:')) {
    return;
  }
  const parsed = new URL(url);
  expect(
    ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname),
    `Air-gap violation: unexpected external request to ${url}`,
  ).toBe(true);
}

function attachAirGapGuard(page: Page): string[] {
  const externalRequests: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (url.startsWith('http://') || url.startsWith('https://')) {
      const parsed = new URL(url);
      if (!['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
        externalRequests.push(url);
      }
      assertLocalUrl(url);
    }
  });
  return externalRequests;
}

const SERVICES_FIXTURE = [
  {
    id: 'svc-checkout',
    tenant_id: 'default',
    name: 'Checkout API',
    slug: 'checkout-api',
    description: 'Customer-facing checkout and payment orchestration.',
    owner: 'Platform SRE',
    tier: 'critical',
    entity_ids: ['svc:checkout'],
    host_ids: ['prod-web-01'],
    created_by: 'admin',
    created_at: '2026-12-12T08:00:00Z',
    updated_at: '2026-12-12T10:00:00Z',
    health_status: 'degraded',
    open_problems: 1,
    critical_problems: 0,
    slo_count: 2,
    slos_healthy: 1,
    slos_warning: 0,
    slos_breached: 0,
    slos_no_data: 1,
    slo_compliance_pct: 99.92,
  },
];

const SLOS_FIXTURE = [
  {
    slo: {
      id: 'slo-avail',
      tenant_id: 'default',
      service_id: 'svc-checkout',
      service_name: 'Checkout API',
      name: 'Checkout Availability 99.9%',
      indicator: 'availability',
      target_pct: 99.9,
      window_days: 30,
      metric_name: 'http.server.availability',
      threshold_value: 99.9,
      comparator: '>=',
      enabled: true,
      created_by: 'admin',
      created_at: '2026-12-12T08:00:00Z',
      updated_at: '2026-12-12T10:00:00Z',
    },
    observed_pct: 99.92,
    good_buckets: 719,
    total_buckets: 720,
    budget_total_pct: 0.1,
    budget_consumed_pct: 0.08,
    error_budget_remaining_pct: 20.0,
    burn_rate: 0.8,
    status: 'healthy',
    evaluated_at: '2026-12-12T12:00:00Z',
  },
  {
    slo: {
      id: 'slo-lat',
      tenant_id: 'default',
      service_id: 'svc-checkout',
      service_name: 'Checkout API',
      name: 'Checkout Latency p95',
      indicator: 'latency',
      target_pct: 99.0,
      window_days: 7,
      metric_name: 'http.server.duration_ms',
      threshold_value: 250,
      comparator: '<=',
      enabled: true,
      created_by: 'admin',
      created_at: '2026-12-12T08:00:00Z',
      updated_at: '2026-12-12T10:00:00Z',
    },
    observed_pct: null,
    good_buckets: 0,
    total_buckets: 0,
    budget_total_pct: 1.0,
    budget_consumed_pct: null,
    error_budget_remaining_pct: null,
    burn_rate: null,
    status: 'no_data',
    evaluated_at: '2026-12-12T12:00:00Z',
  },
];

const CAPACITY_FIXTURE = {
  metric: 'disk',
  metric_name: 'system.filesystem.utilization',
  window_days: 14,
  horizon_days: 30,
  forecasts: [
    {
      host_id: 'prod-db-01',
      metric: 'disk',
      metric_name: 'system.filesystem.utilization',
      status: 'warning',
      current_pct: 79.5,
      slope_per_day: 1.46,
      r_squared: 0.94,
      days_to_full: 14.0,
      days_to_full_low: 11.0,
      days_to_full_high: 18.0,
      sample_count: 336,
      span_days: 14.0,
      summary_text: 'Disk full in ~14 days (range 11–18 days)',
      projection: [
        { day: 0, projected_pct: 79.5, low_pct: 78.0, high_pct: 81.0 },
        { day: 7, projected_pct: 89.7, low_pct: 87.2, high_pct: 92.2 },
        { day: 14, projected_pct: 100.0, low_pct: 96.5, high_pct: 100.0 },
      ],
    },
    {
      host_id: 'prod-web-02',
      metric: 'disk',
      metric_name: 'system.filesystem.utilization',
      status: 'insufficient_data',
      current_pct: null,
      slope_per_day: null,
      r_squared: null,
      days_to_full: null,
      days_to_full_low: null,
      days_to_full_high: null,
      sample_count: 3,
      span_days: 0.2,
      summary_text: 'Not enough historical data',
      projection: [],
    },
  ],
};

const CHANGES_FIXTURE = [
  {
    id: 'chg-deploy-y',
    tenant_id: 'default',
    service_id: 'svc-checkout',
    service_name: 'Checkout API',
    host_id: 'prod-web-01',
    event_type: 'deploy',
    title: 'deploy Y',
    version: '2.14.0',
    source: 'ci',
    actor: 'release-bot',
    environment: 'production',
    occurred_at: '2026-12-12T11:41:00Z',
    metadata: {},
    created_by: 'admin',
    created_at: '2026-12-12T11:41:00Z',
  },
];

const CORRELATIONS_FIXTURE = {
  before_minutes: 60,
  after_minutes: 15,
  items: [
    {
      incident_id: 'inc-1',
      title: 'Checkout error spike on prod-web-01',
      status: 'open',
      severity: 'critical',
      host_id: 'prod-web-01',
      created_at: '2026-12-12T11:45:00Z',
      annotations: ['started 4 min after deploy Y'],
      correlations: [
        {
          change_id: 'chg-deploy-y',
          title: 'deploy Y',
          event_type: 'deploy',
          version: '2.14.0',
          occurred_at: '2026-12-12T11:41:00Z',
          delta_minutes: 4,
          annotation: 'started 4 min after deploy Y',
          match_reason: 'service',
        },
      ],
    },
  ],
};

const EXECUTIVE_FIXTURE = {
  workspace_name: 'Default Workspace',
  generated_at: '2026-12-12T12:00:00Z',
  services_total: 1,
  services_healthy: 0,
  services_degraded: 1,
  services_critical: 0,
  services_no_data: 0,
  slos_total: 2,
  slos_evaluated: 1,
  slos_healthy: 1,
  slos_warning: 0,
  slos_breached: 0,
  availability_avg_pct: 99.92,
  target_avg_pct: 99.9,
  open_problems_total: 1,
  problems_by_severity: {
    critical: 1,
    high: 0,
    warning: 0,
    medium: 0,
    low: 0,
  },
  top_risks: [
    {
      kind: 'capacity',
      title: 'prod-db-01 disk saturation',
      severity: 'warning',
      detail: 'Disk full in ~14 days (range 11–18 days)',
    },
  ],
  trend: [
    { date: '2026-12-11', incidents_opened: 0, changes_recorded: 1 },
    { date: '2026-12-12', incidents_opened: 1, changes_recorded: 1 },
  ],
  services: SERVICES_FIXTURE,
};

async function installServiceHealthMocks(page: Page) {
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const pathname = url.pathname;

    if (pathname === '/api/v1/services') {
      return route.fulfill({ json: { services: SERVICES_FIXTURE } });
    }
    if (pathname === '/api/v1/services/executive-summary') {
      return route.fulfill({ json: EXECUTIVE_FIXTURE });
    }
    if (pathname === '/api/v1/services/executive-summary/export') {
      const format = url.searchParams.get('format') ?? 'csv';
      if (format === 'pdf') {
        return route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
          body: '%PDF-1.4\n%%EOF',
        });
      }
      return route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/csv' },
        body: 'service,status\nCheckout API,degraded\n',
      });
    }
    if (pathname === '/api/v1/slos') {
      return route.fulfill({ json: { slos: SLOS_FIXTURE } });
    }
    if (pathname === '/api/v1/capacity/forecasts') {
      return route.fulfill({ json: CAPACITY_FIXTURE });
    }
    if (pathname === '/api/v1/changes/correlations') {
      return route.fulfill({ json: CORRELATIONS_FIXTURE });
    }
    if (pathname === '/api/v1/changes') {
      return route.fulfill({ json: { changes: CHANGES_FIXTURE } });
    }
    if (pathname === '/api/v1/overview') {
      return route.fulfill({
        json: {
          tenant_id: 'default',
          active_hosts: 2,
          online_hosts: 2,
          stale_hosts: 0,
          offline_hosts: 0,
          agent_hosts: 2,
          agentless_hosts: 0,
          metrics_per_sec: 150,
          open_incidents: 1,
          firing_rules: 1,
          alerts_total: 1,
          noise_reduction_ratio: 0.5,
          data_sources: [],
          connectors: [],
        },
      });
    }
    return route.fulfill({ json: {} });
  });
}

test.describe('Phase 35 Service Health, SLOs & Capacity (U14-01..U14-06)', () => {
  test('U14-01..U14-06: renders all 5 tabs, honest SLO/capacity states, change correlation, and executive exports with zero fabricated SLA text', async ({
    page,
  }) => {
    const externalRequests = attachAirGapGuard(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
      window.localStorage.setItem('zenvora.themeMode', 'dark');
    });
    await installServiceHealthMocks(page);

    await page.goto('/#/slos');
    await expect(page.getByRole('heading', { name: 'Service Health, SLOs & Capacity' })).toBeVisible();

    const tablist = page.getByRole('tablist', { name: 'Service health sections' });
    await expect(tablist.getByRole('tab', { name: 'Services' })).toBeVisible();
    await expect(tablist.getByRole('tab', { name: 'SLOs & Budgets' })).toBeVisible();
    await expect(tablist.getByRole('tab', { name: 'Capacity Forecasts' })).toBeVisible();
    await expect(tablist.getByRole('tab', { name: 'Change Events' })).toBeVisible();
    await expect(tablist.getByRole('tab', { name: 'Executive Summary' })).toBeVisible();

    // U14-01: Services tab
    await expect(page.getByText('Checkout API')).toBeVisible();
    await expect(page.getByText('Platform SRE')).toBeVisible();
    await expect(page.getByText('Degraded')).toBeVisible();
    await expect(page.locator('body')).not.toContainText('99.98%');
    await expect(page.locator('body')).not.toContainText(/headroom/i);

    // U14-02 & U14-03: SLOs & Budgets tab
    await tablist.getByRole('tab', { name: 'SLOs & Budgets' }).click();
    await expect(page.getByRole('heading', { name: 'Checkout Availability 99.9%' })).toBeVisible();
    await expect(page.getByText('20.0%', { exact: true })).toBeVisible();
    await expect(page.getByText('Burn 0.80x')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Checkout Latency p95' })).toBeVisible();
    await expect(page.getByText('No data yet').first()).toBeVisible();
    await expect(page.locator('body')).not.toContainText('99.98%');

    // U14-04: Capacity Forecasts tab
    await tablist.getByRole('tab', { name: 'Capacity Forecasts' }).click();
    await expect(page.getByText('Disk full in ~14 days (range 11–18 days)')).toBeVisible();
    await expect(page.getByText('Not enough historical data').first()).toBeVisible();
    await expect(page.locator('body')).not.toContainText(/headroom/i);

    // U14-05: Change Events tab
    await tablist.getByRole('tab', { name: 'Change Events' }).click();
    await expect(page.getByText('started 4 min after deploy Y')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Checkout error spike on prod-web-01' })).toBeVisible();

    // U14-06: Executive Summary tab
    await tablist.getByRole('tab', { name: 'Executive Summary' }).click();
    await expect(page.getByText('Availability vs Target')).toBeVisible();
    await expect(page.getByText('Problems by Severity')).toBeVisible();
    await expect(page.getByText('Top Risks')).toBeVisible();
    await expect(page.getByText('prod-db-01 disk saturation')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export CSV' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export PDF' })).toBeVisible();
    await expect(page.locator('body')).not.toContainText('99.98%');

    expect(externalRequests).toEqual([]);
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`WCAG 2.2 AA & screenshots (${theme}): #/slos`, async ({ page }) => {
      fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
      const externalRequests = attachAirGapGuard(page);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.addInitScript((t) => {
        window.localStorage.setItem('zenvora.dataMode', 'live');
        window.localStorage.setItem('zenvora.themeMode', t);
      }, theme);
      await installServiceHealthMocks(page);

      await page.goto('/#/slos', { waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('heading', { name: 'Service Health, SLOs & Capacity' })).toBeVisible();
      await page.addStyleTag({
        content:
          '*, *::before, *::after { animation-duration: 0s !important; transition-duration: 0s !important; }',
      });
      await page.waitForTimeout(250);

      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .disableRules(['label-content-name-mismatch'])
        .analyze();
      const severe = results.violations.filter(
        (v) => v.impact === 'serious' || v.impact === 'critical',
      );
      expect(
        severe,
        `Axe severe violations on #/slos (${theme}): ${JSON.stringify(
          severe.map((s) => ({ id: s.id, help: s.help })),
        )}`,
      ).toEqual([]);

      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `slos-${theme}.png`),
        fullPage: true,
      });

      expect(externalRequests).toEqual([]);
    });
  }
});
