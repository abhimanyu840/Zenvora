import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(__dirname, '..', 'ai-workspace', 'screenshots', 'u0');

const SEEDED_HOSTS = [
  {
    host_id: 'truth-host-01',
    last_seen: '2026-12-06T12:00:00Z',
    series_count: 120,
    metrics_per_sec: 45.0,
    source: 'agent',
    status: 'online',
    os: 'Ubuntu 24.04 LTS',
  },
  {
    host_id: 'truth-host-02',
    last_seen: '2026-12-06T12:00:00Z',
    series_count: 110,
    metrics_per_sec: 40.0,
    source: 'agent',
    status: 'online',
    os: 'Ubuntu 24.04 LTS',
  },
  {
    host_id: 'truth-host-03',
    last_seen: '2026-12-06T12:00:00Z',
    series_count: 95,
    metrics_per_sec: 30.0,
    source: 'agent',
    status: 'online',
    os: 'RHEL 9.4',
  },
  {
    host_id: 'truth-host-04',
    last_seen: '2026-12-06T11:57:00Z',
    series_count: 80,
    metrics_per_sec: 10.0,
    source: 'agent',
    status: 'stale',
    os: 'Debian 12.7',
  },
  {
    host_id: 'truth-host-05',
    last_seen: '2026-12-06T11:40:00Z',
    series_count: 60,
    metrics_per_sec: 0.0,
    source: 'agent',
    status: 'offline',
    os: 'Windows Server 2022',
  },
];

const SEEDED_INCIDENTS = [
  {
    id: 'inc-truth-1',
    title: 'Truth Incident 01: High CPU on truth-host-01',
    severity: 'critical',
    status: 'open',
    host_id: 'truth-host-01',
    created_at: '2026-12-06T11:55:00Z',
  },
  {
    id: 'inc-truth-2',
    title: 'Truth Incident 02: Stale heartbeat on truth-host-04',
    severity: 'warning',
    status: 'open',
    host_id: 'truth-host-04',
    created_at: '2026-12-06T11:57:00Z',
  },
];

const SEEDED_RULES = Array.from({ length: 7 }, (_, idx) => ({
  id: `rule-truth-${idx + 1}`,
  name: `Truth Alert Rule ${idx + 1}`,
  metric_name: 'system.cpu.utilization',
  aggregation: 'avg',
  operator: '>',
  threshold: 85,
  window_seconds: 300,
  severity: idx < 3 ? 'critical' : 'warning',
  enabled: true,
  state: idx < 3 ? 'firing' : 'ok',
}));

const SEEDED_OVERVIEW = {
  tenant_id: 'default',
  active_hosts: 5,
  online_hosts: 3,
  stale_hosts: 1,
  offline_hosts: 1,
  agent_hosts: 5,
  agentless_hosts: 0,
  metrics_per_sec: 125.0,
  open_incidents: 2,
  firing_rules: 3,
  alerts_total: 7,
  noise_reduction_ratio: 0.85,
  data_sources: [],
  connectors: [],
  ai_engine: {
    provider: 'deterministic',
    model_name: 'local-rag',
    pii_masking_enabled: true,
    rag_enabled: true,
    status: 'healthy',
  },
  agent_footprint: {
    max_binary_mb: 7.0,
    max_rss_mb: 10.0,
    enrolled_agents: 5,
  },
};

test.describe('Phase U0 Truth Parity (U0-13)', () => {
  test('displays exact seeded counts across Home, Servers & Devices, Problems, Alert Rules, and Sidebar badges + dark/light screenshots', async ({
    page,
  }) => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
      window.localStorage.setItem('zenvora.themeMode', 'dark');
    });

    await page.route('**/api/v1/overview', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(SEEDED_OVERVIEW),
      });
    });

    await page.route('**/api/v1/hosts*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ hosts: SEEDED_HOSTS }),
      });
    });

    await page.route('**/api/v1/incidents*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ incidents: SEEDED_INCIDENTS }),
      });
    });

    await page.route('**/api/v1/alerts/rules*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ rules: SEEDED_RULES }),
      });
    });

    await page.route('**/api/v1/connections/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sources: [],
          connectors: [],
          tokens: [],
          agents: [],
          provider: 'template',
          endpoint_url: '',
          model_name: '',
          secret_ref: '',
          has_secret: false,
          pii_masking_enabled: true,
          rag_enabled: true,
        }),
      });
    });

    await page.goto('/#/overview');

    // Live mode must never show DEMO DATA banner or demo fixture numbers
    await expect(page.getByTestId('demo-data-banner')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('1,248');
    await expect(page.locator('body')).not.toContainText('48,620');

    // Home assertions
    await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
    await expect(
      page.getByText(/Workspace: default · 5 active hosts \(5 agent \/ 0 remote monitoring/i),
    ).toBeVisible();
    await expect(page.getByLabel('Servers & devices', { exact: true })).toContainText('3 / 5');
    await expect(page.getByLabel('Open problems', { exact: true })).toContainText('2');
    await expect(page.getByLabel('Alerts firing', { exact: true })).toContainText('3');
    await expect(page.getByLabel('Data flowing', { exact: true })).toContainText('Yes');

    // Sidebar badges must reflect real counts (2 open incidents, 3 firing rules; never 3 / 12)
    const incidentsBadge = page.getByTestId('nav-badge-incidents');
    const alertsBadge = page.getByTestId('nav-badge-alerts');
    await expect(incidentsBadge).toHaveText('2');
    await expect(alertsBadge).toHaveText('3');

    // Capture Dark Mode screenshot
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'dark');
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'truth-overview-dark.png'),
      fullPage: true,
    });

    // Toggle to Light Mode via profile menu and capture Light Mode screenshot
    await page.getByRole('button', { name: 'Workspace authentication menu' }).click();
    await page.getByRole('menuitem', { name: 'Switch to light theme' }).click();
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'light');
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'truth-overview-light.png'),
      fullPage: true,
    });

    const nav = page.getByRole('navigation', { name: 'Primary sections' });

    // Navigate to Servers & Devices (#/servers)
    await nav.getByRole('link', { name: 'Servers & Devices' }).click();
    await expect(page.getByText('truth-host-01', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Total', { exact: true })).toContainText('5');
    await expect(page.getByLabel('Healthy', { exact: true })).toContainText('3');
    await expect(page.getByLabel('Warning', { exact: true })).toContainText('1');
    await expect(page.getByLabel('Not reporting', { exact: true })).toContainText('1');

    // Navigate to Problems (#/problems)
    await nav.getByRole('link', { name: /Problems/ }).click();
    await expect(page.getByText('Truth Incident 01: High CPU on truth-host-01').first()).toBeVisible();
    await expect(page.getByText('Truth Incident 02: Stale heartbeat on truth-host-04').first()).toBeVisible();

    // Navigate to Alert Rules (#/alert-rules)
    await nav.getByRole('link', { name: /Alert Rules/ }).click();
    await expect(page.getByText('Truth Alert Rule 1')).toBeVisible();
    await expect(page.getByText('Truth Alert Rule 7')).toBeVisible();
  });

  test('hides sidebar badges when counts are 0 and renders ErrorPanel without Live chip on 500', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
      window.localStorage.setItem('zenvora.themeMode', 'dark');
    });

    await page.route('**/api/v1/overview', async (route) => {
      await route.fulfill({
        status: 500,
        headers: { 'X-Request-ID': 'req-truth-500' },
        contentType: 'application/json',
        body: JSON.stringify({ detail: 'Overview service unavailable' }),
      });
    });

    await page.goto('/#/overview');

    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toHaveAttribute('data-cause', 'server');
    await expect(alert).toContainText('Request ID: req-truth-500');
    await expect(page.getByText('Unavailable')).toBeVisible();
    await expect(page.getByText('Live', { exact: true })).toHaveCount(0);
    await expect(page.getByTestId('nav-badge-incidents')).toHaveCount(0);
    await expect(page.getByTestId('nav-badge-alerts')).toHaveCount(0);
  });
});
