import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(__dirname, '..', 'test-results', 'screenshots');

function assertLocalUrl(urlString: string) {
  if (urlString.startsWith('data:') || urlString.startsWith('blob:')) return;
  const parsed = new URL(urlString);
  expect(['localhost', '127.0.0.1', '::1']).toContain(parsed.hostname);
}

const SEEDED_HOSTS = [
  {
    host_id: 'srv-prod-01',
    hostname: 'srv-prod-01.internal',
    host_type: 'agent',
    group: 'core-compute',
    tags: { site: 'us-east-1', env: 'production' },
  },
  {
    host_id: 'srv-db-02',
    hostname: 'srv-db-02.internal',
    host_type: 'ssh',
    group: 'data-tier',
    tags: { site: 'us-west-2', env: 'production' },
  },
];

const SEEDED_MATRIX = {
  status: 'success',
  data: {
    resultType: 'matrix',
    result: [
      {
        metric: { __name__: 'system.cpu.utilization', host_id: 'srv-prod-01' },
        values: [
          [1700000000, '42.5'],
          [1700000060, '48.2'],
          [1700000120, '45.1'],
        ],
      },
      {
        metric: { __name__: 'system.cpu.utilization', host_id: 'srv-db-02' },
        values: [
          [1700000000, '61.0'],
          [1700000060, '64.3'],
          [1700000120, '62.8'],
        ],
      },
    ],
  },
};

async function installMetricsApiMocks(page: import('@playwright/test').Page) {
  await page.route('**/api/v1/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/v1/hosts')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ hosts: SEEDED_HOSTS }),
      });
      return;
    }
    if (url.includes('/api/v1/alerts/rules')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          rules: [
            {
              id: 'rule-cpu-80',
              name: 'High CPU warning',
              metric_name: 'system.cpu.utilization',
              operator: '>',
              threshold: 80,
              severity: 'warning',
              enabled: true,
            },
          ],
        }),
      });
      return;
    }
    if (url.includes('/api/v1/audit-logs')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ logs: [] }),
      });
      return;
    }
    if (url.includes('/api/v1/metrics/query')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          points: [
            {
              timestamp: '2026-12-06T12:00:00Z',
              value: 44.2,
              host_id: 'srv-prod-01',
              metric_name: 'system.cpu.utilization',
              unit: '%',
            },
            {
              timestamp: '2026-12-06T12:01:00Z',
              value: 47.8,
              host_id: 'srv-prod-01',
              metric_name: 'system.cpu.utilization',
              unit: '%',
            },
          ],
        }),
      });
      return;
    }
    if (url.includes('/api/v1/metrics/stream')) {
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: ': connected\n\n',
      });
      return;
    }
    if (url.includes('/api/v1/query_range')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(SEEDED_MATRIX),
      });
      return;
    }
    if (url.includes('/api/v1/query')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: {
            resultType: 'vector',
            result: [
              {
                metric: { __name__: 'system.cpu.utilization', host_id: 'srv-prod-01' },
                value: [1700000120, '45.1'],
              },
            ],
          },
        }),
      });
      return;
    }
    if (url.includes('/api/v1/label/__name__/values')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: ['system.cpu.utilization', 'system.memory.utilization', 'system.disk.utilization'],
        }),
      });
      return;
    }
    if (url.includes('/api/v1/labels')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: ['__name__', 'host_id', 'env', 'site'],
        }),
      });
      return;
    }
    if (url.includes('/api/v1/series')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'success',
          data: [{ __name__: 'system.cpu.utilization', host_id: 'srv-prod-01' }],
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
}

test.describe('Phase 27 Metrics (U6-01..U6-10)', () => {
  test('verifies starter views, MetricPicker, TargetPicker, time presets, Table view, Advanced query, chart actions, dark/light themes, and air-gap compliance', async ({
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

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
      window.localStorage.setItem('zenvora.themeMode', 'dark');
    });

    await installMetricsApiMocks(page);
    await page.goto('/#/metrics', { waitUntil: 'domcontentloaded' });

    await expect(page.getByRole('heading', { name: 'Metrics' })).toBeVisible();
    await expect(page.getByTestId('metric-chart')).toBeVisible();

    // U6-10: Starter views
    const starterGroup = page.getByRole('group', { name: 'Starter views' });
    await expect(starterGroup.getByRole('button', { name: 'Server health' })).toBeVisible();
    await expect(
      starterGroup.getByRole('button', { name: 'Network interface traffic' }),
    ).toBeVisible();
    await expect(starterGroup.getByRole('button', { name: 'Disk space' })).toBeVisible();

    // U6-01: MetricPicker search & select
    await page.getByRole('button', { name: /^Metric\b/i }).click();
    const metricDialog = page.getByRole('dialog', { name: 'Metric catalog picker' });
    await metricDialog.getByLabel('Search metrics').fill('Memory');
    await metricDialog.getByRole('option', { name: /Memory usage/i }).click();
    await expect(page.getByRole('button', { name: /^Metric\b/i })).toContainText('Memory usage');

    // U6-02: TargetPicker multi-select
    await page.getByRole('button', { name: /^Targets\b/i }).click();
    const targetDialog = page.getByRole('dialog', { name: 'Target filter picker' });
    await targetDialog.getByRole('button', { name: 'Compare servers' }).click();
    await page.keyboard.press('Escape');

    // U6-03: Time presets
    const windowGroup = page.getByRole('group', { name: 'Time window' });
    await windowGroup.getByRole('button', { name: '24h' }).click();
    await expect(page.getByTestId('metric-chart')).toBeVisible();

    // U6-07: Chart actions
    await expect(page.getByRole('button', { name: 'Create alert from this' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Copy link' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export CSV' })).toBeVisible();

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'metrics-dark.png'), fullPage: false });

    // U6-09: Table view
    await page.getByRole('button', { name: 'Table' }).click();
    const table = page.getByRole('table');
    await expect(table).toBeVisible();
    for (const col of ['Series / Host', 'Latest', 'Min', 'Max', 'Avg']) {
      await expect(table.getByText(col)).toBeVisible();
    }
    await page.getByRole('button', { name: 'Chart' }).click();

    // U6-08: Advanced query drawer open/close
    await page.getByRole('button', { name: 'Advanced query' }).click();
    const studioDialog = page.locator('dialog[open]');
    await expect(studioDialog).toBeVisible();
    await expect(studioDialog.getByLabel('PromQL Expression')).toBeVisible();
    await studioDialog.getByRole('button', { name: 'Close' }).last().click();
    await expect(studioDialog).toHaveCount(0);

    // Light theme verification + screenshot
    await page.evaluate(() => {
      window.localStorage.setItem('zenvora.themeMode', 'light');
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('metric-chart')).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'metrics-light.png'), fullPage: false });

    expect(externalRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
