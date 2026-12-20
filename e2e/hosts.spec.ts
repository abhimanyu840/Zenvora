import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(__dirname, '..', 'test-results', 'screenshots');

const SEEDED_HOSTS = [
  {
    host_id: 'srv-prod-01',
    hostname: 'srv-prod-01.internal',
    ip_address: '10.10.1.11',
    host_type: 'server',
    last_seen: '2026-12-06T12:00:00Z',
    series_count: 140,
    metrics_per_sec: 48.0,
    source: 'agent',
    status: 'online',
    os: 'Ubuntu 24.04 LTS',
    cpu_pct: 42.5,
    memory_pct: 61.0,
    disk_pct: 55.0,
    agent_version: '2.1.0',
    tags: { site: 'us-east-1', env: 'production' },
    group: 'core-compute',
    owner: 'sre-core',
    open_problems: 0,
  },
  {
    host_id: 'srv-db-02',
    hostname: 'srv-db-02.internal',
    ip_address: '10.10.1.12',
    host_type: 'database',
    last_seen: '2026-12-06T12:00:00Z',
    series_count: 210,
    metrics_per_sec: 65.0,
    source: 'agent',
    status: 'online',
    os: 'RHEL 9.4',
    cpu_pct: null,
    memory_pct: null,
    disk_pct: null,
    agent_version: null,
    tags: { site: 'us-west-2', env: 'production' },
    group: 'data-tier',
    owner: null,
    open_problems: 0,
  },
  {
    host_id: 'srv-warn-03',
    hostname: 'srv-warn-03.internal',
    ip_address: '10.10.2.15',
    host_type: 'server',
    last_seen: '2026-12-06T11:55:00Z',
    series_count: 90,
    metrics_per_sec: 12.0,
    source: 'agent',
    status: 'stale',
    os: 'Debian 12.7',
    cpu_pct: 78.0,
    memory_pct: 82.0,
    disk_pct: 60.0,
    agent_version: '2.0.4',
    tags: { site: 'us-east-1', env: 'staging' },
    group: 'core-compute',
    owner: 'platform-eng',
    open_problems: 1,
  },
  {
    host_id: 'srv-offline-04',
    hostname: 'srv-offline-04.internal',
    ip_address: '10.10.3.20',
    host_type: 'container_host',
    last_seen: '2026-12-06T11:30:00Z',
    series_count: 60,
    metrics_per_sec: 0.0,
    source: 'agent',
    status: 'offline',
    os: 'Ubuntu 24.04 LTS',
    cpu_pct: null,
    memory_pct: null,
    disk_pct: null,
    agent_version: '2.0.4',
    tags: { site: 'eu-central-1', env: 'production' },
    group: 'edge-ingress',
    owner: 'sre-core',
    open_problems: 2,
  },
];

const SEEDED_OVERVIEW = {
  tenant_id: 'default',
  active_hosts: 4,
  online_hosts: 2,
  stale_hosts: 1,
  offline_hosts: 1,
  agent_hosts: 4,
  agentless_hosts: 0,
  metrics_per_sec: 125.0,
  open_incidents: 3,
  firing_rules: 1,
  alerts_total: 4,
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
    enrolled_agents: 4,
  },
};

function assertLocalUrl(urlString: string) {
  if (urlString.startsWith('data:') || urlString.startsWith('blob:')) return;
  const parsed = new URL(urlString);
  expect(['localhost', '127.0.0.1', '::1']).toContain(parsed.hostname);
}

test.describe('Phase 26 Servers & Devices (U5-01..U5-10)', () => {
  test('verifies columns, n/a truthfulness, filters, grouping, density, bulk maintenance, CSV export, Host Detail, and air-gap compliance', async ({
    page,
  }) => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const externalRequests: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      try {
        assertLocalUrl(url);
      } catch {
        externalRequests.push(url);
      }
    });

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

    await page.route('**/api/v1/hosts**', async (route) => {
      const url = route.request().url();
      const method = route.request().method();

      if (url.includes('/api/v1/hosts/maintenance')) {
        if (method === 'POST') {
          await route.fulfill({
            status: 201,
            contentType: 'application/json',
            body: JSON.stringify({
              id: 'mw-e2e-1',
              tenant_id: 'default',
              target_type: 'host',
              target_value: 'srv-prod-01',
              reason: 'Kernel patching',
              starts_at: '2026-12-06T12:00:00Z',
              ends_at: '2026-12-06T13:00:00Z',
              created_by: 'e2e-admin',
            }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ windows: [] }),
        });
        return;
      }

      if (url.includes('/api/v1/hosts/srv-offline-04')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            tenant_id: 'default',
            host: SEEDED_HOSTS[3],
            open_problems: [
              {
                id: 'prob-offline-1',
                title: 'Host heartbeat lost',
                status: 'open',
                severity: 'critical',
                summary: 'No telemetry received for 30 minutes',
                created_at: '2026-12-06T11:30:00Z',
              },
            ],
            recent_logs: [
              {
                timestamp: '2026-12-06T11:30:00Z',
                host_id: 'srv-offline-04',
                severity: 'error',
                service: 'zenvora-agent',
                message: 'mTLS gateway connection timed out',
              },
            ],
            recent_changes: [
              {
                id: 'chg-1',
                actor_id: 'sre-core',
                action: 'host.metadata.update',
                resource_type: 'host',
                resource_id: 'srv-offline-04',
                metadata: { group: 'edge-ingress' },
                created_at: '2026-12-06T10:00:00Z',
              },
            ],
            topology_neighbors: [],
            active_maintenance: null,
            agent_info: {
              token_id: 'tok-offline-04',
              os_target: 'linux',
              enrolled_at: '2026-11-01T00:00:00Z',
              agent_version: '2.0.4',
              desired_agent_version: '2.1.0',
              update_status: 'update_available',
              config_state: 'synced',
            },
          }),
        });
        return;
      }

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
        body: JSON.stringify({ incidents: [] }),
      });
    });

    await page.route('**/api/v1/alerts/rules*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ rules: [] }),
      });
    });

    await page.route('**/api/v1/connections/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ sources: [], connectors: [], tokens: [], agents: [] }),
      });
    });

    await page.goto('/#/servers');

    // U5-01 KPI strip
    await expect(page.getByText('srv-prod-01', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Total', { exact: true })).toContainText('4');
    await expect(page.getByLabel('Healthy', { exact: true })).toContainText('2');
    await expect(page.getByLabel('Warning', { exact: true })).toContainText('1');
    await expect(page.getByLabel('Not reporting', { exact: true })).toContainText('1');

    // U5-02 n/a truthfulness & relative last_seen with ISO title
    await expect(page.getByText('n/a').first()).toBeVisible();
    await expect(page.getByTitle('2026-12-06T12:00:00Z').first()).toBeVisible();

    // U5-02 Density toggle
    await page.getByRole('button', { name: 'Compact' }).click();
    await expect(page.locator('[data-density="compact"]')).toBeVisible();
    await page.getByRole('button', { name: 'Comfortable' }).click();
    await expect(page.locator('[data-density="comfortable"]')).toBeVisible();

    // U5-03 Filters & Grouping
    await page.getByRole('combobox', { name: 'Status' }).click();
    await page.getByRole('option', { name: 'Not reporting' }).click();
    await expect(page.getByText('srv-offline-04', { exact: true })).toBeVisible();
    await expect(page.getByText('srv-prod-01', { exact: true })).toHaveCount(0);

    await page.getByRole('combobox', { name: 'Group by' }).click();
    await page.getByRole('option', { name: 'Site' }).click();
    await expect(page.getByText('Grouped by site')).toBeVisible();
    await page.getByRole('button', { name: 'Reset filters' }).click();
    await expect(page.getByText('srv-prod-01', { exact: true })).toBeVisible();

    // Dark screenshot of Servers & Devices
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'dark');
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'servers-dark.png'),
      fullPage: true,
    });

    // Light screenshot of Servers & Devices
    await page.getByRole('button', { name: 'Workspace authentication menu' }).click();
    await page.getByRole('menuitem', { name: 'Switch to light theme' }).click();
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'light');
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'servers-light.png'),
      fullPage: true,
    });

    // U5-05 & U5-07 Row selection + Maintenance modal + CSV export
    await page.getByLabel('Select row').first().click();
    await expect(page.getByText('1 selected')).toBeVisible();
    await page.getByRole('button', { name: 'Export CSV' }).click();

    await page.getByRole('button', { name: 'Mute / Maintenance window' }).click();
    await expect(page.getByText('Schedule maintenance window')).toBeVisible();
    await page.getByPlaceholder('OS patching or planned reboot').fill('Kernel patching');
    await page.getByRole('button', { name: 'Start maintenance' }).click();
    await expect(page.getByText('Kernel patching')).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByText('Schedule maintenance window')).toBeHidden();

    // U5-04 & U5-06 Navigate to Host Detail (#/servers/srv-offline-04)
    await page.getByRole('link', { name: 'srv-offline-04' }).click();
    await expect(page.getByRole('heading', { name: 'srv-offline-04.internal' })).toBeVisible();

    // Not-reporting diagnostic banner
    const banner = page.getByRole('status');
    await expect(banner).toContainText(/No data for \d+ min\./i);
    await expect(banner).toContainText(/Possible causes: agent stopped, network blocked, or host down\./i);

    // Switch across tabs
    await page.getByRole('tab', { name: 'Metrics' }).click();
    await expect(page.getByText('Host Metrics')).toBeVisible();
    await page.getByRole('tab', { name: 'Logs' }).click();
    await expect(page.getByRole('button', { name: 'Open in Logs' })).toBeVisible();
    await page.getByRole('tab', { name: 'Processes / Services' }).click();
    await expect(page.getByText('No process telemetry reported yet')).toBeVisible();
    await page.getByRole('tab', { name: 'Connections' }).click();
    await expect(page.getByText('Agent management')).toBeVisible();
    await page.getByRole('tab', { name: 'Properties / Tags' }).click();
    await expect(page.getByText('Properties & Tags')).toBeVisible();
    await page.getByRole('tab', { name: 'History' }).click();
    await expect(page.getByText('Audit & Change History')).toBeVisible();
    await page.getByRole('tab', { name: 'Overview' }).click();

    // Light screenshot of Host Detail
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'host-detail-light.png'),
      fullPage: true,
    });

    // Toggle back to Dark and capture Host Detail dark screenshot
    await page.getByRole('button', { name: 'Workspace authentication menu' }).click();
    await page.getByRole('menuitem', { name: 'Switch to dark theme' }).click();
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'dark');
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'host-detail-dark.png'),
      fullPage: true,
    });

    // Zero external network requests (air-gap compliance)
    expect(externalRequests).toEqual([]);
  });

  test('renders U5-10 empty state when live fleet has zero hosts', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
    });

    await page.route('**/api/v1/overview', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...SEEDED_OVERVIEW, active_hosts: 0, online_hosts: 0, stale_hosts: 0, offline_hosts: 0 }),
      });
    });

    await page.route('**/api/v1/hosts*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ hosts: [] }),
      });
    });

    await page.goto('/#/servers');
    await expect(page.getByText('No servers or devices reporting yet')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add your first server' })).toBeVisible();
  });
});
