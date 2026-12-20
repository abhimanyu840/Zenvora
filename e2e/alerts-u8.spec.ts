import { expect, test } from '@playwright/test';

function assertLocalUrl(urlString: string) {
  if (urlString.startsWith('data:') || urlString.startsWith('blob:')) return;
  const parsed = new URL(urlString);
  expect(['localhost', '127.0.0.1', '::1']).toContain(parsed.hostname);
}

const SEEDED_RULES = [
  {
    id: 'rule-u8-1',
    name: 'High CPU Saturation',
    metric_name: 'system.cpu.utilization',
    aggregation: 'avg',
    operator: '>',
    threshold: 85,
    window_seconds: 300,
    severity: 'critical',
    enabled: true,
    target_type: 'all',
    channel_ids: ['ch-slack-1'],
    state: 'firing',
  },
  {
    id: 'rule-u8-2',
    name: 'Memory Pressure Warning',
    metric_name: 'system.memory.utilization',
    aggregation: 'avg',
    operator: '>',
    threshold: 90,
    window_seconds: 300,
    severity: 'warning',
    enabled: true,
    target_type: 'all',
    channel_ids: ['ch-slack-1'],
    state: 'ok',
  },
  {
    id: 'rule-u8-3',
    name: 'Disabled Disk Probe',
    metric_name: 'system.filesystem.utilization',
    aggregation: 'max',
    operator: '>=',
    threshold: 85,
    window_seconds: 600,
    severity: 'info',
    enabled: false,
    target_type: 'all',
    state: 'muted',
  },
];

const SEEDED_CHANNELS = [
  {
    id: 'ch-slack-1',
    name: 'SRE On-Call Slack',
    channel_type: 'slack',
    url: 'https://hooks.slack.com/services/T000/B000/E2E',
    secret_ref: 'vault://secret/alerts/slack-oncall',
    enabled: true,
    last_test_status: null,
    last_tested_at: null,
  },
];

const SEEDED_FIRING = [
  {
    id: 'firing-u8-1',
    incident_id: 'inc-u8-1',
    rule_id: 'rule-u8-1',
    rule_name: 'High CPU Saturation',
    title: 'High CPU Saturation on prod-app-01',
    host_id: 'prod-app-01',
    impact_count: 2,
    severity: 'critical',
    status: 'open',
    since: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    summary: 'CPU utilization averaged 92.4% across 2 hosts.',
  },
];

test.describe('Phase 29 Alert Rules (U8-01..U8-10)', () => {
  test('verifies 3 real KPIs, guided builder + 6 templates + 7-day preview, channels test-send, firing alerts /problems link, silences, and air-gap compliance', async ({
    page,
  }) => {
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

    const silences: Array<{
      id: string;
      target_type: string;
      target_value: string;
      reason: string;
      starts_at: string;
      ends_at: string;
      created_by: string;
    }> = [];

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
      window.localStorage.setItem('zenvora.themeMode', 'dark');
    });

    await page.route('**/api/v1/**', async (route) => {
      const url = route.request().url();
      const method = route.request().method();

      if (url.includes('/api/v1/alerts/rules/preview') && method === 'POST') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            points: [
              { timestamp: '2026-12-06T08:00:00Z', value: 74.1 },
              { timestamp: '2026-12-06T10:00:00Z', value: 91.5 },
              { timestamp: '2026-12-06T12:00:00Z', value: 88.2 },
            ],
            would_fire_count: 5,
            metric_found: true,
            data_points: 3,
          }),
        });
        return;
      }

      if (url.includes('/api/v1/alerts/rules')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ rules: SEEDED_RULES }),
        });
        return;
      }

      if (url.includes('/api/v1/alerts/channels/ch-slack-1/test') && method === 'POST') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, status_code: 200 }),
        });
        return;
      }

      if (url.includes('/api/v1/alerts/channels')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ channels: SEEDED_CHANNELS }),
        });
        return;
      }

      if (url.includes('/api/v1/alerts/firing')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ firing: SEEDED_FIRING }),
        });
        return;
      }

      if (url.includes('/api/v1/alerts/silences') && method === 'POST') {
        const body = JSON.parse(route.request().postData() ?? '{}');
        const created = {
          id: 'silence-u8-1',
          target_type: body.target_type ?? 'all',
          target_value: body.target_value ?? '*',
          reason: body.reason ?? 'Scheduled maintenance',
          starts_at: body.starts_at ?? new Date().toISOString(),
          ends_at: body.ends_at ?? new Date(Date.now() + 3600_000).toISOString(),
          created_by: 'admin',
        };
        silences.push(created);
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify(created),
        });
        return;
      }

      if (url.includes('/api/v1/alerts/silences')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ silences }),
        });
        return;
      }

      if (url.includes('/api/v1/overview')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            tenant_id: 'default',
            active_hosts: 2,
            online_hosts: 2,
            stale_hosts: 0,
            offline_hosts: 0,
            agent_hosts: 2,
            agentless_hosts: 0,
            metrics_per_sec: 50.0,
            open_incidents: 1,
            firing_rules: 1,
            alerts_total: 3,
            noise_reduction_ratio: 0.85,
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

    await page.goto('/#/alert-rules');

    // 3 real KPIs with zero sparklines
    const firingCard = page.getByLabel('Firing now', { exact: true });
    const enabledCard = page.getByLabel('Rules enabled', { exact: true });
    const mutedCard = page.getByLabel('Muted', { exact: true });
    await expect(firingCard).toContainText('1');
    await expect(enabledCard).toContainText('2');
    await expect(mutedCard).toContainText('1');
    await expect(firingCard.locator('polyline')).toHaveCount(0);
    await expect(enabledCard.locator('svg')).toHaveCount(0);
    await expect(mutedCard.locator('svg')).toHaveCount(0);

    // Open Guided builder, verify 6 templates and 7-day preview banner
    await page.getByRole('button', { name: 'Create alert rule' }).click();
    await expect(page.getByTestId('guided-sentence-builder')).toBeVisible();
    for (const tpl of [
      'High CPU',
      'Low disk space',
      'Host not reporting',
      'Service down',
      'High memory',
      'Network interface errors',
    ]) {
      await expect(page.getByRole('button', { name: tpl })).toBeVisible();
    }

    await page.getByRole('button', { name: 'Preview 7-day impact' }).click();
    await expect(page.getByTestId('backtest-would-fire-banner')).toContainText(
      'This rule would have fired 5 times in the last 7 days',
    );

    // Notification Channels tab + Send test delivery status
    await page.getByRole('tab', { name: /Notification Channels/i }).click();
    await expect(page.getByText('SRE On-Call Slack')).toBeVisible();
    await page.getByRole('button', { name: 'Send test' }).click();
    await expect(page.getByText('Delivered', { exact: true })).toBeVisible();

    // Firing Alerts tab + View Problem link to #/problems
    await page.getByRole('tab', { name: /Firing Alerts/i }).click();
    await expect(page.getByText('High CPU Saturation on prod-app-01')).toBeVisible();
    const viewProblemLink = page.getByRole('link', { name: 'View Problem' });
    await expect(viewProblemLink).toHaveAttribute('href', '#/problems');

    // Silences tab + create/list active silence
    await page.getByRole('tab', { name: /Silences/i }).click();
    await page.getByLabel('Reason').fill('Planned maintenance window CHG-29');
    await page.getByRole('button', { name: 'Create silence' }).click();
    await expect(page.getByText('Planned maintenance window CHG-29')).toBeVisible();

    expect(externalRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
