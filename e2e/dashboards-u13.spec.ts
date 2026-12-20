import fs from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(__dirname, '..', 'ai-workspace', 'screenshots', 'u13');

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

const TEMPLATES = [
  {
    key: 'server_overview',
    name: 'Server overview',
    description: 'CPU, memory, disk utilization, fleet inventory, and active host problems.',
    category: 'Infrastructure',
    time_range: '1h',
    variables: { host: 'all', group: 'all' },
    widgets: [],
  },
  {
    key: 'network_overview',
    name: 'Network overview',
    description: 'Interface throughput, link errors, and network device health.',
    category: 'Network',
    time_range: '1h',
    variables: { host: 'all', group: 'all' },
    widgets: [],
  },
  {
    key: 'executive_health',
    name: 'Executive health',
    description: 'Fleet availability KPIs, open incidents, and operational notes.',
    category: 'Executive',
    time_range: '24h',
    variables: { host: 'all', group: 'all' },
    widgets: [],
  },
  {
    key: 'noc_wall',
    name: 'NOC wall',
    description: 'High-contrast wallboard layout for 24/7 operations centers.',
    category: 'Operations',
    time_range: '1h',
    variables: { host: 'all', group: 'all' },
    widgets: [],
  },
];

const SIX_WIDGETS = [
  {
    id: 'w-chart',
    type: 'chart',
    title: 'CPU Utilization',
    x: 0,
    y: 0,
    w: 6,
    h: 3,
    config: { metricName: 'system.cpu.utilization', chartStyle: 'area', unit: '%' },
  },
  {
    id: 'w-number',
    type: 'number',
    title: 'Online Servers',
    x: 6,
    y: 0,
    w: 6,
    h: 2,
    config: { kpiKey: 'online_hosts' },
  },
  {
    id: 'w-table',
    type: 'table',
    title: 'Fleet Table',
    x: 0,
    y: 3,
    w: 6,
    h: 3,
    config: { dataSource: 'hosts', limit: 20 },
  },
  {
    id: 'w-health',
    type: 'health_list',
    title: 'Server Health',
    x: 6,
    y: 3,
    w: 6,
    h: 3,
    config: { limit: 6 },
  },
  {
    id: 'w-problems',
    type: 'problem_list',
    title: 'Active Problems',
    x: 0,
    y: 6,
    w: 6,
    h: 3,
    config: { limit: 6 },
  },
  {
    id: 'w-text',
    type: 'text',
    title: 'Runbook Notes',
    x: 6,
    y: 6,
    w: 6,
    h: 3,
    config: { markdown: '# NOC Notes\nAll telemetry stays 100% local.' },
  },
];

const DASHBOARD_FIXTURE = {
  id: 'dash-1',
  tenant_id: 'default',
  name: 'Production Fleet Overview',
  description: 'Primary custom dashboard for U13 E2E verification',
  visibility: 'workspace',
  team_id: null,
  owner_id: 'admin',
  owner_label: 'Local Admin',
  time_range: '1h',
  variables: { host: 'all', group: 'all' },
  widgets: SIX_WIDGETS,
  current_version: 2,
  can_edit: true,
  created_at: '2026-12-12T10:00:00Z',
  updated_at: '2026-12-12T11:00:00Z',
};

const HOSTS_FIXTURE = [
  {
    host_id: 'prod-web-01',
    hostname: 'prod-web-01.local',
    status: 'online',
    host_type: 'server',
    group: 'production',
    os: 'Ubuntu 24.04 LTS',
    cpu_pct: 38.4,
    mem_pct: 55.2,
    metrics_per_sec: 120,
    last_seen: '2026-12-12T11:59:00Z',
  },
  {
    host_id: 'prod-db-01',
    hostname: 'prod-db-01.local',
    status: 'stale',
    host_type: 'database',
    group: 'production',
    os: 'RHEL 9.4',
    cpu_pct: 71.0,
    mem_pct: 82.0,
    metrics_per_sec: 85,
    last_seen: '2026-12-12T11:50:00Z',
  },
];

const INCIDENTS_FIXTURE = [
  {
    id: 'inc-1',
    title: 'High CPU on prod-db-01',
    severity: 'critical',
    status: 'open',
    host_id: 'prod-db-01',
    service: 'postgres',
    group: 'production',
    created_at: '2026-12-12T11:45:00Z',
  },
];

const OVERVIEW_FIXTURE = {
  tenant_id: 'default',
  active_hosts: 2,
  online_hosts: 1,
  stale_hosts: 1,
  offline_hosts: 0,
  agent_hosts: 2,
  agentless_hosts: 0,
  metrics_per_sec: 205,
  open_incidents: 1,
  firing_rules: 1,
  alerts_total: 2,
  noise_reduction_ratio: 0.5,
  data_sources: [],
  connectors: [],
  ai_engine: {
    provider: 'template',
    model_name: 'local-rag',
    pii_masking_enabled: true,
    rag_enabled: true,
    status: 'healthy',
  },
};

async function installCommonMocks(page: Page) {
  let dashboardState = structuredClone(DASHBOARD_FIXTURE);
  const savedViews: Array<{
    id: string;
    scope: string;
    name: string;
    filters: Record<string, unknown>;
    pinned_nav: boolean;
    pinned_home: boolean;
    visibility: string;
  }> = [];
  const reports: Array<{
    id: string;
    name: string;
    report_type: string;
    format: string;
    cadence: string;
    recipients: string[];
    enabled: boolean;
    last_run_at: string | null;
    created_at: string;
    updated_at: string;
  }> = [
    {
      id: 'rep-1',
      name: 'Weekly Executive Health',
      report_type: 'weekly_health',
      format: 'pdf',
      cadence: 'weekly',
      recipients: ['sre@company.local'],
      enabled: true,
      last_run_at: null,
      created_at: '2026-12-12T08:00:00Z',
      updated_at: '2026-12-12T08:00:00Z',
    },
  ];
  const runsByReport: Record<string, Array<Record<string, unknown>>> = {};

  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const pathname = url.pathname;
    const method = req.method().toUpperCase();

    if (pathname === '/api/v1/dashboards/templates') {
      return route.fulfill({ json: { templates: TEMPLATES } });
    }
    if (pathname === '/api/v1/dashboards/teams') {
      return route.fulfill({ json: { teams: [{ id: 'team-sre', name: 'SRE On-Call' }] } });
    }
    if (pathname === '/api/v1/dashboards' && method === 'GET') {
      return route.fulfill({ json: { dashboards: [dashboardState] } });
    }
    if (pathname === '/api/v1/dashboards/dash-1' && method === 'GET') {
      return route.fulfill({ json: dashboardState });
    }
    if (pathname === '/api/v1/dashboards/dash-1' && method === 'PUT') {
      const body = req.postDataJSON() as Record<string, unknown>;
      dashboardState = {
        ...dashboardState,
        ...(body.widgets ? { widgets: body.widgets as typeof SIX_WIDGETS } : {}),
        ...(body.visibility ? { visibility: String(body.visibility) } : {}),
        current_version: dashboardState.current_version + 1,
        updated_at: new Date().toISOString(),
      };
      return route.fulfill({ json: dashboardState });
    }
    if (pathname === '/api/v1/dashboards/dash-1/versions') {
      return route.fulfill({
        json: {
          versions: [
            {
              version_number: dashboardState.current_version,
              change_summary: 'Updated layout',
              created_by_label: 'Local Admin',
              created_at: '2026-12-12T11:00:00Z',
              time_range: '1h',
              variables: { host: 'all', group: 'all' },
              widgets: dashboardState.widgets,
            },
            {
              version_number: 1,
              change_summary: 'Initial creation',
              created_by_label: 'Local Admin',
              created_at: '2026-12-12T10:00:00Z',
              time_range: '1h',
              variables: { host: 'all', group: 'all' },
              widgets: SIX_WIDGETS.slice(0, 2),
            },
          ],
        },
      });
    }
    if (pathname === '/api/v1/kiosk/dashboards/dash-1') {
      const tokenHeader = req.headers()['x-kiosk-token'];
      if (tokenHeader === 'hbk_demo_secret') {
        return route.fulfill({
          json: {
            dashboard: dashboardState,
            live_data: {
              hosts: HOSTS_FIXTURE,
              incidents: INCIDENTS_FIXTURE,
              overview: OVERVIEW_FIXTURE,
              seriesByMetric: {
                'system.cpu.utilization': [
                  { timestamp: '2026-12-12T11:55:00Z', value: 38.4, host_id: 'prod-web-01' },
                  { timestamp: '2026-12-12T11:59:00Z', value: 42.1, host_id: 'prod-web-01' },
                ],
              },
              fetchedAt: '2026-12-12T12:00:00Z',
            },
            fetched_at: '2026-12-12T12:00:00Z',
          },
        });
      }
      return route.fulfill({
        status: 403,
        json: { detail: 'Token is not scoped to this dashboard' },
      });
    }
    if (pathname === '/api/v1/saved-views' && method === 'GET') {
      return route.fulfill({ json: { saved_views: savedViews } });
    }
    if (pathname === '/api/v1/saved-views' && method === 'POST') {
      const body = req.postDataJSON() as Record<string, unknown>;
      const created = {
        id: `sv-${savedViews.length + 1}`,
        scope: String(body.scope ?? 'servers'),
        name: String(body.name ?? 'Saved View'),
        filters: (body.filters as Record<string, unknown>) ?? {},
        pinned_nav: Boolean(body.pinned_nav),
        pinned_home: Boolean(body.pinned_home),
        visibility: String(body.visibility ?? 'private'),
      };
      savedViews.push(created);
      return route.fulfill({ status: 201, json: { saved_view: created } });
    }
    if (pathname.startsWith('/api/v1/saved-views/') && method === 'PATCH') {
      const id = pathname.split('/').pop() ?? '';
      const body = req.postDataJSON() as Record<string, unknown>;
      const match = savedViews.find((v) => v.id === id);
      if (match) {
        if ('pinned_nav' in body) match.pinned_nav = Boolean(body.pinned_nav);
        if ('pinned_home' in body) match.pinned_home = Boolean(body.pinned_home);
        return route.fulfill({ json: { saved_view: match } });
      }
      return route.fulfill({ status: 404, json: { detail: 'Not found' } });
    }
    if (pathname === '/api/v1/reports' && method === 'GET') {
      return route.fulfill({ json: { reports } });
    }
    if (pathname === '/api/v1/reports' && method === 'POST') {
      const body = req.postDataJSON() as Record<string, unknown>;
      const created = {
        id: `rep-${reports.length + 1}`,
        name: String(body.name ?? 'Scheduled Report'),
        report_type: String(body.report_type ?? 'weekly_health'),
        format: String(body.format ?? 'pdf'),
        cadence: String(body.cadence ?? 'weekly'),
        recipients: Array.isArray(body.recipients) ? (body.recipients as string[]) : [],
        enabled: true,
        last_run_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      reports.push(created);
      return route.fulfill({ status: 201, json: created });
    }
    if (pathname.endsWith('/run') && pathname.startsWith('/api/v1/reports/') && method === 'POST') {
      const reportId = pathname.split('/')[4];
      const run = {
        id: `run-${Date.now()}`,
        report_id: reportId,
        status: 'completed',
        format: 'pdf',
        filename: `${reportId}-offline.pdf`,
        byte_size: 2048,
        row_count: 2,
        created_at: new Date().toISOString(),
      };
      runsByReport[reportId] = [run, ...(runsByReport[reportId] ?? [])];
      return route.fulfill({ status: 201, json: run });
    }
    if (pathname.endsWith('/runs') && pathname.startsWith('/api/v1/reports/') && method === 'GET') {
      const reportId = pathname.split('/')[4];
      return route.fulfill({ json: { runs: runsByReport[reportId] ?? [] } });
    }
    if (pathname.includes('/api/v1/reports/runs/') && pathname.endsWith('/download')) {
      return route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'attachment; filename="offline-report.pdf"',
        },
        body: '%PDF-1.4\n%%EOF',
      });
    }
    if (pathname.startsWith('/api/v1/hosts')) {
      return route.fulfill({ json: { hosts: HOSTS_FIXTURE } });
    }
    if (pathname.startsWith('/api/v1/incidents')) {
      return route.fulfill({ json: { incidents: INCIDENTS_FIXTURE } });
    }
    if (pathname.startsWith('/api/v1/overview')) {
      return route.fulfill({ json: OVERVIEW_FIXTURE });
    }
    if (pathname.startsWith('/api/v1/query_range')) {
      return route.fulfill({
        json: {
          data: {
            result: [
              {
                metric: { host_id: 'prod-web-01' },
                values: [
                  [1733997300, '38.4'],
                  [1733997600, '42.1'],
                ],
              },
            ],
          },
        },
      });
    }
    return route.fulfill({ json: {} });
  });
}

test.describe('Phase 34 Dashboards, Saved Views, Offline Reports & Kiosk (U13-01..U13-07)', () => {
  test('U13-01, U13-02, U13-03, U13-06: templates, 6 widgets, layout editing, CSV/JSON export, Share & Version history', async ({
    page,
  }) => {
    const externalRequests = attachAirGapGuard(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
      window.localStorage.setItem('zenvora.themeMode', 'dark');
    });
    await installCommonMocks(page);

    await page.goto('/#/dashboards');
    await expect(page.getByTestId('dashboard-template-server_overview')).toBeVisible();
    await expect(page.getByTestId('dashboard-template-network_overview')).toBeVisible();
    await expect(page.getByTestId('dashboard-template-executive_health')).toBeVisible();
    await expect(page.getByTestId('dashboard-template-noc_wall')).toBeVisible();

    await page
      .getByTestId('dashboard-card-dash-1')
      .getByRole('button', { name: 'Open' })
      .click();
    await expect(page).toHaveURL(/#\/dashboards\/dash-1/);
    await expect(page.getByTestId('dashboard-widget-w-chart')).toBeVisible();
    await expect(page.getByTestId('dashboard-widget-w-number')).toBeVisible();
    await expect(page.getByTestId('dashboard-widget-w-table')).toBeVisible();
    await expect(page.getByTestId('dashboard-widget-w-health')).toBeVisible();
    await expect(page.getByTestId('dashboard-widget-w-problems')).toBeVisible();
    await expect(page.getByTestId('dashboard-widget-w-text')).toBeVisible();

    // Edit layout: move right + widen + save
    await page.getByRole('button', { name: 'Edit layout' }).click();
    const chartToolbar = page.getByRole('toolbar', {
      name: 'Layout controls for CPU Utilization',
    });
    await chartToolbar.getByRole('button', { name: 'Move right' }).click();
    await chartToolbar.getByRole('button', { name: 'Wider' }).click();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('button', { name: 'Edit layout' })).toBeVisible();

    // Trigger CSV & JSON exports
    await page.getByRole('button', { name: 'Export CSV for Fleet Table' }).click();
    await page.getByRole('button', { name: 'Export JSON for Fleet Table' }).click();

    // Share modal
    await page.getByRole('button', { name: 'Share' }).click();
    const shareDialog = page.getByRole('dialog');
    await expect(shareDialog).toBeVisible();
    await shareDialog.getByRole('button', { name: 'Cancel' }).click();

    // Version history drawer
    await page.getByRole('button', { name: 'Version history' }).click();
    await expect(page.getByText(/Initial creation/i)).toBeVisible();

    expect(externalRequests).toEqual([]);
  });

  test('U13-04: saves a Servers view, pins to sidebar and Home, and restores filters on click', async ({
    page,
  }) => {
    const externalRequests = attachAirGapGuard(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
      window.localStorage.setItem('zenvora.themeMode', 'dark');
    });
    await installCommonMocks(page);

    await page.goto('/#/servers');
    await expect(page.getByText('prod-web-01', { exact: true })).toBeVisible();

    // Apply Status=stale (Warning) filter and save view
    await page.getByRole('combobox', { name: 'Status' }).click();
    await page.getByRole('option', { name: 'Warning' }).click();
    await page.getByLabel('New saved view name').fill('Stale Production Servers');
    await page.getByRole('button', { name: 'Save view' }).click();

    // Select the saved view and pin to sidebar + Home
    const savedViewsCombobox = page.getByRole('combobox', { name: 'Saved views' });
    await savedViewsCombobox.click();
    await page.getByRole('option', { name: 'Stale Production Servers' }).click();

    await page.getByRole('button', { name: 'Pin to sidebar' }).click();
    await page.getByRole('button', { name: 'Pin to Home' }).click();

    // Separate Pinned views nav landmark appears while Primary sections stays intact
    const pinnedNav = page.getByRole('navigation', { name: 'Pinned views' });
    await expect(pinnedNav).toBeVisible();
    await expect(pinnedNav).toContainText('Stale Production Servers');
    await expect(page.getByRole('navigation', { name: 'Primary sections' })).toBeVisible();

    // Navigate to Home and verify Pinned views card restores #/servers?... filters
    await page.getByRole('navigation', { name: 'Primary sections' }).getByRole('link', { name: 'Home' }).click();
    await expect(page).toHaveURL(/#\/home/);
    const pinnedCard = page.getByTestId('pinned-views-card');
    await expect(pinnedCard).toBeVisible();
    await pinnedCard.getByRole('link', { name: 'Stale Production Servers' }).click();
    await expect(page).toHaveURL(/#\/servers\?.*status=stale/);

    expect(externalRequests).toEqual([]);
  });

  test('U13-05: creates offline scheduled report, triggers Run now, and shows download with zero 99.98% text', async ({
    page,
  }) => {
    const externalRequests = attachAirGapGuard(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
      window.localStorage.setItem('zenvora.themeMode', 'dark');
    });
    await installCommonMocks(page);

    await page.goto('/#/reports');
    await expect(page.getByText('100% Offline PDF & CSV')).toBeVisible();
    await expect(page.locator('body')).not.toContainText('99.98%');

    // Create a new Weekly health schedule
    await page.getByRole('button', { name: 'New scheduled report' }).click();
    const modal = page.getByRole('dialog');
    await modal.getByLabel('Report name').fill('Airgap Weekly Ops PDF');
    await modal.getByLabel(/Email recipients/i).fill('noc@company.local');
    await modal.getByRole('button', { name: 'Create schedule' }).click();
    await expect(page.getByRole('heading', { name: 'Airgap Weekly Ops PDF' })).toBeVisible();

    // Trigger Run now on existing report and verify Download button in run history
    const card = page.getByTestId('scheduled-report-rep-1');
    await card.getByRole('button', { name: 'Run now' }).click();
    await expect(card.getByRole('button', { name: 'Download' })).toBeVisible();
    await expect(page.locator('body')).not.toContainText('99.98%');

    expect(externalRequests).toEqual([]);
  });

  test('U13-07: renders chrome-free kiosk with X-Kiosk-Token header and shows accessible 403 error on wrong dashboard', async ({
    page,
  }) => {
    const externalRequests = attachAirGapGuard(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
      window.localStorage.setItem('zenvora.themeMode', 'dark');
    });
    await installCommonMocks(page);

    const kioskHeaders: Array<string | undefined> = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/v1/kiosk/dashboards/')) {
        kioskHeaders.push(req.headers()['x-kiosk-token']);
        expect(req.url()).not.toContain('hbk_demo_secret');
      }
    });

    await page.goto('/#/dashboards/dash-1?kiosk=1&token=hbk_demo_secret');
    await expect(page.getByTestId('kiosk-main')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Primary sections' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Production Fleet Overview' })).toBeVisible();
    expect(kioskHeaders).toContain('hbk_demo_secret');

    // Wrong dashboard token -> 403 accessible error panel
    await page.goto('/#/kiosk/dashboards/dash-1?token=hbk_wrong_token');
    await expect(page.getByTestId('kiosk-main')).toBeVisible();
    await expect(page.getByText(/Token is not scoped to this dashboard/i)).toBeVisible();

    expect(externalRequests).toEqual([]);
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`WCAG 2.2 AA & screenshots (${theme}): #/dashboards, #/reports, and #/kiosk/dashboards/dash-1`, async ({
      page,
    }) => {
      fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
      const externalRequests = attachAirGapGuard(page);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.addInitScript((t) => {
        window.localStorage.setItem('zenvora.dataMode', 'live');
        window.localStorage.setItem('zenvora.themeMode', t);
      }, theme);
      await installCommonMocks(page);

      const routesToCheck = [
        { hash: '/#/dashboards', shot: `dashboards-${theme}.png` },
        { hash: '/#/reports', shot: `reports-${theme}.png` },
        {
          hash: '/#/kiosk/dashboards/dash-1?token=hbk_demo_secret',
          shot: `kiosk-${theme}.png`,
        },
      ];

      for (const entry of routesToCheck) {
        await page.goto(entry.hash, { waitUntil: 'domcontentloaded' });
        await expect(page.locator('#root')).not.toBeEmpty({ timeout: 15_000 });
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
          `Axe severe violations on ${entry.hash} (${theme}): ${JSON.stringify(
            severe.map((s) => ({ id: s.id, help: s.help })),
          )}`,
        ).toEqual([]);

        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, entry.shot),
          fullPage: true,
        });
      }

      expect(externalRequests).toEqual([]);
    });
  }
});
