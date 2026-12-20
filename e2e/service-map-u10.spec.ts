import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(__dirname, '..', 'ai-workspace', 'screenshots', 'u10');

function assertLocalUrl(urlString: string) {
  if (urlString.startsWith('data:') || urlString.startsWith('blob:')) return;
  const parsed = new URL(urlString);
  expect(['localhost', '127.0.0.1', '::1']).toContain(parsed.hostname);
}

const SAMPLE_TOPOLOGY = {
  nodes: [
    {
      id: 'node-gw-01',
      name: 'edge-gateway-01',
      label: 'edge-gateway-01',
      entity_type: 'gateway',
      external_id: 'edge-gateway-01',
      health: 'warning',
      severity: 'warning',
      incident_count: 1,
      active_incident_count: 1,
      environment: 'production',
      site: 'us-east-1',
      service: 'checkout',
      owner: 'edge-platform',
      tags: { zone: 'us-east-1', tier: 'edge' },
    },
    {
      id: 'node-host-01',
      name: 'checkout-host-01',
      label: 'checkout-host-01',
      entity_type: 'host',
      external_id: 'checkout-host-01',
      health: 'critical',
      severity: 'critical',
      incident_count: 2,
      active_incident_count: 2,
      possible_duplicate: true,
      duplicate_count: 1,
      duplicate_candidate_uuids: ['dup-secret-uuid-9991'],
      environment: 'production',
      site: 'us-east-1',
      service: 'checkout',
      owner: 'payments-team',
      tags: { tier: 'critical', app: 'checkout' },
    },
    {
      id: 'node-db-01',
      name: 'pg-primary-01',
      label: 'pg-primary-01',
      entity_type: 'database',
      external_id: 'pg-primary-01',
      health: 'healthy',
      severity: 'ok',
      incident_count: 0,
      active_incident_count: 0,
      environment: 'staging',
      site: 'us-west-2',
      service: 'payments',
      owner: 'data-platform',
      tags: { engine: 'postgres', tier: 'data' },
    },
  ],
  edges: [
    {
      id: 'edge-gw-host',
      source: 'node-gw-01',
      target: 'node-host-01',
      relationship_type: 'routes_to',
      label: 'routes_to',
    },
    {
      id: 'edge-host-db',
      source: 'node-host-01',
      target: 'node-db-01',
      relationship_type: 'depends_on',
      label: 'depends_on',
    },
  ],
  incidents: [
    {
      id: 'inc-u10-1',
      title: 'Checkout host CPU saturation',
      severity: 'critical',
      status: 'open',
      root_cause_entity_id: 'node-host-01',
      alert_count: 9,
    },
  ],
};

const SAMPLE_CMDB_DIFF = {
  monitored_missing_from_cmdb: [
    {
      id: 'host-untracked-u10',
      name: 'ephemeral-worker-u10',
      entity_type: 'host',
      external_id: 'ephemeral-worker-u10',
      ip_address: '10.24.8.42',
    },
  ],
  cmdb_unmonitored: [
    {
      id: 'ci-unmonitored-u10',
      name: 'legacy-batch-u10',
      entity_type: 'cmdb_ci',
      cmdb_sys_id: 'sn-ci-4410',
      cmdb_class: 'cmdb_ci_linux_server',
      fqdn: 'legacy-batch-u10.corp.local',
    },
  ],
  matched_count: 14,
};

test.describe('Phase 31 Service Map (U10-01..U10-10)', () => {
  test('verifies #/service-map graph, legend, zoom/fit, layouts, filters, grouping, problem path, drawer, 3D toggle, inventory check, and dark/light screenshots', async ({
    page,
  }) => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

    const externalRequests: string[] = [];
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];

    page.on('request', (req) => {
      try {
        assertLocalUrl(req.url());
      } catch {
        externalRequests.push(req.url());
      }
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });

    let blastRadiusCalled = false;
    let createCmdbCalled = false;

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
      window.localStorage.setItem('zenvora.themeMode', 'dark');
    });

    await page.route('**/api/v1/**', async (route) => {
      const url = route.request().url();
      const method = route.request().method();

      if (url.includes('/api/v1/topology/cmdb-diff/create-record') && method === 'POST') {
        createCmdbCalled = true;
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            entity_id: 'host-untracked-u10',
            cmdb_sys_id: 'sn-created-u10',
            ci_class: 'cmdb_ci_linux_server',
            status: 'created',
          }),
        });
        return;
      }

      if (url.includes('/api/v1/topology/cmdb-diff')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(SAMPLE_CMDB_DIFF),
        });
        return;
      }

      if (url.includes('/api/v1/topology/blast-radius')) {
        blastRadiusCalled = true;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            root_entity_id: 'node-host-01',
            upstream_ids: ['node-gw-01'],
            downstream_ids: ['node-db-01'],
            affected_services: [
              { id: 'node-db-01', name: 'pg-primary-01', entity_type: 'database' },
            ],
          }),
        });
        return;
      }

      if (url.includes('/api/v1/topology')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(SAMPLE_TOPOLOGY),
        });
        return;
      }

      if (url.includes('/api/v1/metrics/query')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            points: [{ value: 41.2 }, { value: 64.8 }, { value: 78.4 }],
          }),
        });
        return;
      }

      if (url.includes('/api/v1/overview')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            tenant_id: 'default',
            active_hosts: 3,
            online_hosts: 2,
            stale_hosts: 1,
            offline_hosts: 0,
            agent_hosts: 3,
            agentless_hosts: 0,
            metrics_per_sec: 42.0,
            open_incidents: 1,
            firing_rules: 1,
            alerts_total: 1,
            noise_reduction_ratio: 0.8,
            data_sources: [],
            connectors: [],
          }),
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: '{}',
      });
    });

    await page.goto('/#/service-map');

    // U10-01 & U10-02: Graph, legend, zoom/fit controls, plain layout options, search & filters
    const graph = page.getByTestId('topology-graph');
    await expect(graph).toBeVisible();
    await expect(page.getByLabel('Service map legend')).toBeVisible();
    await expect(page.getByRole('toolbar', { name: 'Graph zoom and fit controls' })).toBeVisible();
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await page.getByRole('button', { name: 'Fit graph to view' }).click();

    // Plain layout names: Spread, Tree, Layers
    await page.getByLabel('Graph layout').click();
    await expect(page.getByRole('option', { name: 'Spread' })).toBeVisible();
    await expect(page.getByRole('option', { name: 'Tree' })).toBeVisible();
    await expect(page.getByRole('option', { name: 'Layers' })).toBeVisible();
    await page.getByRole('option', { name: 'Layers' }).click();

    // U10-09: 3D view off by default
    const btn2d = page.getByRole('button', { name: '2D Map' });
    const btn3d = page.getByRole('button', { name: '3D Service Twin' });
    await expect(btn2d).toHaveAttribute('aria-pressed', 'true');
    await expect(btn3d).toHaveAttribute('aria-pressed', 'false');

    // U10-08: Group by (Environment / Site / Service)
    await page.getByLabel('Group by').click();
    await expect(page.getByRole('option', { name: 'Group by: Environment' })).toBeVisible();
    await expect(page.getByRole('option', { name: 'Group by: Site' })).toBeVisible();
    await expect(page.getByRole('option', { name: 'Group by: Service' })).toBeVisible();
    await page.getByRole('option', { name: 'Group by: Environment' }).click();
    await page.getByLabel('Group by').click();
    await page.getByRole('option', { name: 'Group by: None' }).click();

    // U10-05: Show path from cause to impact
    const pathBtn = page.getByRole('button', { name: 'Show path from cause to impact' });
    await expect(pathBtn).toHaveAttribute('aria-pressed', 'false');
    await pathBtn.click();
    await expect(pathBtn).toHaveAttribute('aria-pressed', 'true');

    // Dark & Light theme screenshots of #/service-map
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'dark');
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'service-map-dark.png'),
      fullPage: true,
    });

    await page.getByRole('button', { name: 'Workspace authentication menu' }).click();
    await page.getByRole('menuitem', { name: 'Switch to light theme' }).click();
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'light');
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'service-map-light.png'),
      fullPage: true,
    });

    await page.getByRole('button', { name: 'Workspace authentication menu' }).click();
    await page.getByRole('menuitem', { name: 'Switch to dark theme' }).click();
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'dark');

    // U10-02: Search & health filters
    await expect(page.getByText('Showing 3 of 3')).toBeVisible();
    await page.getByLabel('Filter by health').click();
    await page.getByRole('option', { name: 'Critical' }).click();
    await expect(page.getByText('Showing 1 of 3')).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.getByText('Showing 3 of 3')).toBeVisible();

    // Isolate checkout-host-01 so clicking graph center deterministically taps it
    await page.getByLabel('Search entities').fill('checkout-host-01');
    await expect(page.getByText('Showing 1 of 3')).toBeVisible();

    await page.getByRole('button', { name: 'Fit graph to view' }).click();
    const box = await graph.boundingBox();
    expect(box).not.toBeNull();
    await graph.click({ position: { x: Math.round((box?.width ?? 800) / 2), y: Math.round((box?.height ?? 460) * 0.45) } });

    // U10-03, U10-04, U10-06: Drawer with Possible duplicate badge (no raw UUID), 15m CPU sparkline, upstream/downstream, blast radius, Open server page
    const drawer = page.getByRole('dialog');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText('checkout-host-01');
    await expect(drawer.getByText('Possible duplicate')).toBeVisible();
    await expect(drawer).not.toContainText('dup-secret-uuid-9991');

    await expect(drawer.getByText('CPU utilization (15m)')).toBeVisible();
    await expect(drawer.getByText('78.4%')).toBeVisible();
    await expect(drawer.getByText('Upstream dependencies')).toBeVisible();
    await expect(drawer.getByText('edge-gateway-01')).toBeVisible();
    await expect(drawer.getByText('Downstream dependencies')).toBeVisible();
    await expect(drawer.getByText('pg-primary-01')).toBeVisible();

    await drawer.getByRole('button', { name: 'Show blast radius' }).click();
    await expect.poll(() => blastRadiusCalled).toBe(true);
    await expect(drawer.getByText('Affected business services')).toBeVisible();
    await expect(drawer.getByRole('button', { name: 'Hide blast radius' })).toBeVisible();

    // Open server page navigates to #/servers/:id
    await drawer.getByRole('button', { name: 'Open server page' }).click();
    await expect(page).toHaveURL(/#\/servers\/checkout-host-01/);

    // Return to #/service-map, verify U10-09 3D toggle and U10-07 Inventory check tab
    await page.goto('/#/service-map');
    await expect(graph).toBeVisible();
    await btn3d.click();
    await expect(btn3d).toHaveAttribute('aria-pressed', 'true');
    await expect(
      page.locator('[data-testid="topology-3d-canvas"], [data-testid="topology-3d-fallback"]'),
    ).toBeVisible();
    await btn2d.click();
    await expect(btn2d).toHaveAttribute('aria-pressed', 'true');
    await expect(graph).toBeVisible();
    await page.getByRole('tab', { name: 'Inventory check' }).click();
    await expect(page.getByTestId('cmdb-diff-tab')).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Servers monitored but missing from your CMDB' }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'CMDB items not seen in monitoring' }),
    ).toBeVisible();
    await expect(page.getByText('ephemeral-worker-u10')).toBeVisible();
    await expect(page.getByText('legacy-batch-u10', { exact: true })).toBeVisible();

    const csvDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).click();
    const csvFile = await csvDownload;
    expect(csvFile.suggestedFilename()).toContain('.csv');

    const jsonDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export JSON' }).click();
    const jsonFile = await jsonDownload;
    expect(jsonFile.suggestedFilename()).toContain('.json');

    await page.getByRole('button', { name: 'Create CMDB record' }).click();
    await page.getByRole('button', { name: 'Confirm & Create CMDB record' }).click();
    await expect.poll(() => createCmdbCalled).toBe(true);

    expect(externalRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('renders U10-10 empty state when no relationships are discovered', async ({ page }) => {
    const externalRequests: string[] = [];
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];

    page.on('request', (req) => {
      try {
        assertLocalUrl(req.url());
      } catch {
        externalRequests.push(req.url());
      }
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
      window.localStorage.setItem('zenvora.themeMode', 'dark');
    });

    await page.route('**/api/v1/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/api/v1/topology/cmdb-diff')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            monitored_missing_from_cmdb: [],
            cmdb_unmonitored: [],
            matched_count: 0,
          }),
        });
        return;
      }
      if (url.includes('/api/v1/topology')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ nodes: [], edges: [], incidents: [] }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: '{}',
      });
    });

    await page.goto('/#/service-map');
    await expect(page.getByText('No relationships discovered yet')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Connect your CMDB' })).toBeVisible();

    expect(externalRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
