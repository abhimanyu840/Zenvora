import { expect, test } from '@playwright/test';

const MAIN_ROUTES = [
  { name: 'login', path: '/#/login' },
  { name: 'overview', path: '/#/overview' },
  { name: 'topology', path: '/#/topology' },
  { name: 'incidents', path: '/#/incidents' },
  { name: 'alerts', path: '/#/alerts' },
  { name: 'hosts', path: '/#/hosts' },
  { name: 'metrics', path: '/#/metrics' },
  { name: 'logs', path: '/#/logs' },
  { name: 'connections', path: '/#/connections' },
  { name: 'dashboards', path: '/#/dashboards' },
  { name: 'reports', path: '/#/reports' },
  { name: 'slos', path: '/#/slos' },
  { name: 'admin', path: '/#/admin' },
  { name: 'help', path: '/#/help' },
  { name: 'status', path: '/#/status' },
];

const EMPTY_API_PAYLOAD = JSON.stringify({
  tenant_id: 'default',
  active_hosts: 0,
  online_hosts: 0,
  stale_hosts: 0,
  offline_hosts: 0,
  agent_hosts: 0,
  agentless_hosts: 0,
  metrics_per_sec: 0,
  open_incidents: 0,
  firing_rules: 0,
  alerts_total: 0,
  noise_reduction_ratio: 0,
  hosts: [],
  incidents: [],
  rules: [],
  sources: [],
  connectors: [],
  data_sources: [],
  services: [],
  slos: [],
  dashboards: [],
  reports: [],
  logs: [],
  entries: [],
  items: [],
  tokens: [],
  agents: [],
  users: [],
  audit_logs: [],
  overall_status: 'healthy',
  components: [],
});

test.describe('Visual Regression', () => {
  for (const theme of ['dark', 'light'] as const) {
    for (const route of MAIN_ROUTES) {
      test(`${route.name} (${theme}) matches visual snapshot`, async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.addInitScript((t) => {
          window.localStorage.setItem('zenvora.themeMode', t);
        }, theme);
        await page.route('**/api/v1/**', (routeHandler) =>
          routeHandler.fulfill({
            status: 200,
            contentType: 'application/json',
            body: EMPTY_API_PAYLOAD,
          }),
        );

        await page.goto(route.path, { waitUntil: 'domcontentloaded' });
        await expect(page.locator('#root')).not.toBeEmpty({ timeout: 15_000 });
        await expect(page.getByRole('heading').first()).toBeVisible({
          timeout: 15_000,
        });

        await page.addStyleTag({
          content:
            '.hb-ambient-bg, .hb-login-aurora, .hb-svg-pulse { visibility: hidden !important; animation: none !important; }',
        });

        await expect(page).toHaveScreenshot(`${route.name}-${theme}.png`, {
          animations: 'disabled',
          maxDiffPixelRatio: 0.03,
        });
      });
    }
  }

  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 1024, height: 680 },
  ]) {
    test(`LoginPage F-31 footer does not overlap remember controls with Advanced expanded at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.route('**/api/v1/**', (routeHandler) =>
        routeHandler.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
      );
      await page.goto('/#/login', { waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('login-page')).toBeVisible();

      const advancedBtn = page.getByRole('button', { name: /Advanced/i });
      await advancedBtn.click();
      await expect(advancedBtn).toHaveAttribute('aria-expanded', 'true');

      const rememberHint = page.getByRole('note');
      const helpBtn = page.getByRole('button', { name: 'Need help signing in?' });
      const footer = page.locator('footer');

      await expect(rememberHint).toBeVisible();
      await expect(helpBtn).toBeVisible();
      await expect(footer).toBeVisible();
      await expect(footer.getByText('Privacy')).toBeVisible();
      await expect(footer.getByText('Security')).toBeVisible();

      const helpBox = await helpBtn.boundingBox();
      const hintBox = await rememberHint.boundingBox();
      const footerBox = await footer.boundingBox();

      expect(helpBox).not.toBeNull();
      expect(hintBox).not.toBeNull();
      expect(footerBox).not.toBeNull();

      if (helpBox && hintBox && footerBox) {
        expect(footerBox.y).toBeGreaterThanOrEqual(helpBox.y + helpBox.height - 1);
        expect(footerBox.y).toBeGreaterThanOrEqual(hintBox.y + hintBox.height - 1);
      }
    });
  }
});

const STATE_ROUTES = [
  { name: 'overview', path: '/#/overview' },
  { name: 'hosts', path: '/#/hosts' },
  { name: 'incidents', path: '/#/incidents' },
  { name: 'alerts', path: '/#/alerts' },
  { name: 'topology', path: '/#/topology' },
];

const POPULATED_API_PAYLOAD = JSON.stringify({
  tenant_id: 'default',
  active_hosts: 12,
  online_hosts: 11,
  stale_hosts: 1,
  offline_hosts: 0,
  agent_hosts: 10,
  agentless_hosts: 2,
  metrics_per_sec: 4820,
  open_incidents: 2,
  firing_rules: 3,
  alerts_total: 14,
  noise_reduction_ratio: 0.85,
  hosts: [
    {
      host_id: 'host-prod-01',
      hostname: 'prod-web-01.internal',
      os: 'linux',
      status: 'online',
      cpu_pct: 42.5,
      mem_pct: 61.2,
      agent_version: '2.3.0',
      last_seen: new Date().toISOString(),
    },
    {
      host_id: 'host-prod-02',
      hostname: 'prod-db-01.internal',
      os: 'linux',
      status: 'stale',
      cpu_pct: 88.1,
      mem_pct: 79.4,
      agent_version: '2.3.0',
      last_seen: new Date().toISOString(),
    },
  ],
  incidents: [
    {
      incident_id: 'inc-101',
      title: 'High CPU saturation on prod-db-01',
      severity: 'critical',
      status: 'open',
      created_at: new Date().toISOString(),
    },
  ],
  rules: [
    {
      rule_id: 'rule-cpu-high',
      name: 'CPU > 85%',
      severity: 'critical',
      state: 'firing',
    },
  ],
  nodes: [
    { id: 'n1', label: 'prod-web-01', type: 'host', status: 'online' },
    { id: 'n2', label: 'prod-db-01', type: 'database', status: 'degraded' },
  ],
  edges: [{ id: 'e1', source: 'n1', target: 'n2', type: 'depends_on' }],
  sources: [],
  connectors: [],
  data_sources: [],
  services: [],
  slos: [],
  dashboards: [],
  reports: [],
  logs: [],
  entries: [],
  items: [],
  tokens: [],
  agents: [],
  users: [],
  audit_logs: [],
  overall_status: 'degraded',
  components: [],
});

test.describe('Visual Regression - State Transitions (loading, error, populated)', () => {
  for (const route of STATE_ROUTES) {
    test(`${route.name} renders loading state without crashing`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.route('**/api/v1/**', async (routeHandler) => {
        await new Promise((r) => setTimeout(r, 800));
        await routeHandler.fulfill({
          status: 200,
          contentType: 'application/json',
          body: EMPTY_API_PAYLOAD,
        });
      });

      await page.goto(route.path, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('#root')).not.toBeEmpty({ timeout: 15_000 });
      await expect(page.getByRole('heading').first()).toBeVisible({ timeout: 15_000 });
    });

    test(`${route.name} renders error state cleanly on 500`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.route('**/api/v1/**', (routeHandler) =>
        routeHandler.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ detail: 'Internal Server Error' }),
        }),
      );

      await page.goto(route.path, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('#root')).not.toBeEmpty({ timeout: 15_000 });
      await expect(page.getByRole('heading').first()).toBeVisible({ timeout: 15_000 });
    });

    test(`${route.name} renders populated state with seeded data`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.route('**/api/v1/**', (routeHandler) =>
        routeHandler.fulfill({
          status: 200,
          contentType: 'application/json',
          body: POPULATED_API_PAYLOAD,
        }),
      );

      await page.goto(route.path, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('#root')).not.toBeEmpty({ timeout: 15_000 });
      await expect(page.getByRole('heading').first()).toBeVisible({ timeout: 15_000 });
    });
  }
});
