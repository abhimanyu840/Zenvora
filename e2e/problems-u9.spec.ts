import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(__dirname, '..', 'ai-workspace', 'screenshots', 'u9');

function assertLocalUrl(urlString: string) {
  if (urlString.startsWith('data:') || urlString.startsWith('blob:')) return;
  const parsed = new URL(urlString);
  expect(['localhost', '127.0.0.1', '::1']).toContain(parsed.hostname);
}

test.describe('Phase 30 Problems (U9-01..U9-10)', () => {
  test('verifies #/problems list, KPIs, noise reduction, saved views, bulk ack, #/problems/:id 7 sections, RCA feedback, comments, DIFF-02 tickets, U9-10 export, and dark/light screenshots', async ({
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

    const incidents = [
      {
        id: 'inc-u9-1',
        title: 'Checkout API latency spike',
        summary: 'p99 latency exceeded 1800ms on checkout-api.',
        severity: 'critical',
        status: 'open',
        host_id: 'prod-web-01',
        owner: 'oncall-payments',
        affected_count: 3,
        alerts_grouped: 15,
        created_at: '2026-12-06T10:00:00Z',
      },
      {
        id: 'inc-u9-2',
        title: 'Core switch SNMP polling recovered',
        summary: 'SNMP polling recovered after transient link flap.',
        severity: 'info',
        status: 'resolved',
        host_id: 'prod-net-01',
        owner: 'netops',
        affected_count: 1,
        alerts_grouped: 5,
        created_at: '2026-12-06T08:00:00Z',
        resolved_at: '2026-12-06T08:14:00Z',
      },
    ];

    let bulkAckCalled = false;

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
      window.localStorage.setItem('zenvora.themeMode', 'dark');
    });

    await page.route('**/api/v1/**', async (route) => {
      const url = route.request().url();
      const method = route.request().method();

      if (url.endsWith('/api/v1/incidents/bulk-acknowledge') && method === 'POST') {
        bulkAckCalled = true;
        incidents[0].status = 'acknowledged';
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ acknowledged_ids: ['inc-u9-1'], count: 1 }),
        });
        return;
      }

      if (url.endsWith('/api/v1/incidents/inc-u9-1/rca/feedback') && method === 'POST') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: 'fb-u9-1',
            incident_id: 'inc-u9-1',
            evidence_id: 'ev-u9-1',
            verdict: 'wrong',
            reason: 'Wrong host',
            created_at: '2026-12-06T10:05:00Z',
          }),
        });
        return;
      }

      if (url.endsWith('/api/v1/incidents/inc-u9-1/comments') && method === 'POST') {
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            id: 'cmt-u9-1',
            author_name: 'alice',
            body: 'Checking with @bob',
            mentions: ['bob'],
            created_at: '2026-12-06T10:06:00Z',
          }),
        });
        return;
      }

      if (url.endsWith('/api/v1/incidents/inc-u9-1/tickets/tkt-u9-1/approve') && method === 'POST') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: 'tkt-u9-1',
            provider: 'servicenow',
            external_key: 'INC00999',
            external_url: '',
            title: 'Checkout API latency spike',
            status: 'created',
            requires_approval: true,
            created_at: '2026-12-06T10:07:00Z',
          }),
        });
        return;
      }

      if (url.endsWith('/api/v1/incidents/inc-u9-1/tickets') && method === 'POST') {
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            id: 'tkt-u9-1',
            provider: 'servicenow',
            external_key: 'PENDING',
            external_url: '',
            title: 'Checkout API latency spike',
            status: 'pending_approval',
            requires_approval: true,
            created_at: '2026-12-06T10:07:00Z',
          }),
        });
        return;
      }

      if (url.includes('/api/v1/incidents/inc-u9-1')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            incident: incidents[0],
            alerts: [
              {
                id: 'al-u9-1',
                rule_id: 'rule-u9-1',
                entity_id: 'prod-web-01',
                host_id: 'prod-web-01',
                metric_name: 'http.server.duration.p99',
                value: 1850,
                threshold: 1500,
                severity: 'critical',
                hop_distance: 1,
                correlation_reason: 'Same service dependency chain',
                fired_at: '2026-12-06T10:00:00Z',
              },
            ],
            affected_entities: [
              {
                entity_id: 'prod-web-01',
                host_id: 'prod-web-01',
                metric_name: 'http.server.duration.p99',
                severity: 'critical',
              },
              {
                entity_id: 'pg-primary-01',
                host_id: 'pg-primary-01',
                metric_name: 'db.pool.utilization',
                severity: 'critical',
              },
            ],
            timeline: [
              {
                timestamp: '2026-12-06T09:58:00Z',
                kind: 'change',
                title: 'pg-primary-01 connections hit 98%',
                detail: { z_score: 4.6 },
              },
              {
                timestamp: '2026-12-06T10:00:00Z',
                kind: 'alert',
                title: 'Checkout p99 Latency > 1500ms fired',
                detail: { alerts_grouped: 15 },
              },
            ],
            similar_problems: [
              {
                id: 'inc-old-77',
                title: 'Database pool exhaustion on pg-primary-01',
                severity: 'critical',
                created_at: '2026-11-28T09:00:00Z',
                resolved_at: '2026-11-28T09:14:00Z',
                similarity: 0.88,
              },
            ],
            suggested_next_steps: [
              {
                id: 'step-1',
                title: 'Inspect active connections on pg-primary-01',
                rationale: 'Verify connection pool saturation before restarting workers.',
                auto_executable: false,
              },
            ],
            comments: [],
            status_history: [
              {
                id: 'sh-1',
                event_type: 'status_change',
                from_status: null,
                to_status: 'open',
                actor_name: 'correlator',
                detail: { reason: 'Auto-grouped 15 alerts' },
                created_at: '2026-12-06T10:00:00Z',
              },
            ],
            tickets: [],
            rca: {
              incident_id: 'inc-u9-1',
              root_cause_entity_id: 'pg-primary-01',
              candidates: [
                {
                  entity_id: 'pg-primary-01',
                  entity_name: 'pg-primary-01',
                  entity_type: 'database',
                  score: 0.91,
                  topology_hop: 1,
                  topology_path: ['pg-primary-01', 'prod-web-01'],
                  z_score: 4.6,
                  ewma_score: 0.85,
                  change_correlated: false,
                  evidence_ids: ['ev-u9-1'],
                },
              ],
              evidence_items: [
                {
                  evidence_id: 'ev-u9-1',
                  kind: 'metric',
                  entity_id: 'pg-primary-01',
                  summary: 'db.pool.utilization z=4.6',
                  score_contribution: 0.91,
                },
              ],
              evidence_ids: ['ev-u9-1'],
              cited_evidence_ids: ['ev-u9-1'],
              llm_summary: 'pg-primary-01 connection pool exhaustion caused checkout latency.',
            },
          }),
        });
        return;
      }

      if (url.includes('/api/v1/incidents/inc-u9-2')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            incident: incidents[1],
            alerts: [],
            affected_entities: [],
            timeline: [],
            similar_problems: [],
            suggested_next_steps: [],
            comments: [],
            status_history: [],
            tickets: [],
            rca: null,
          }),
        });
        return;
      }

      if (url.includes('/api/v1/incidents')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            incidents,
            summary: {
              open: incidents[0].status === 'open' ? 1 : 0,
              critical: 1,
              acknowledged: incidents[0].status === 'acknowledged' ? 1 : 0,
              resolved_24h: 1,
              mttr_seconds: 840,
              alerts_grouped_total: 20,
              problems_total: 2,
              noise_reduction_pct: 90,
              sandbox_mode: false,
            },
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
            active_hosts: 2,
            online_hosts: 2,
            stale_hosts: 0,
            offline_hosts: 0,
            agent_hosts: 2,
            agentless_hosts: 0,
            metrics_per_sec: 45.0,
            open_incidents: 1,
            firing_rules: 1,
            alerts_total: 1,
            noise_reduction_ratio: 0.9,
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

    await page.goto('/#/problems');

    // Honest KPIs (U9-01) with real MTTR and zero fake sparklines
    await expect(page.getByRole('region', { name: 'Open' })).toContainText('1');
    await expect(page.getByRole('region', { name: 'Critical' })).toContainText('1');
    await expect(page.getByRole('region', { name: 'Acknowledged' })).toContainText('0');
    await expect(page.getByRole('region', { name: 'Resolved (24h)' })).toContainText('1');
    await expect(page.getByText('MTTR 14m')).toBeVisible();
    await expect(page.locator('svg polyline, svg path[data-sparkline]')).toHaveCount(0);

    // Noise reduction proof banner (U9-01)
    await expect(
      page.getByText(/20 alerts grouped into 2 problems \(90% fewer notifications\)/),
    ).toBeVisible();

    // DataTable 8 columns (U9-01)
    for (const header of [
      'Problem',
      'Severity',
      'Status',
      'Affected items',
      'Started',
      'Duration',
      'Alerts grouped',
      'Owner',
    ]) {
      await expect(page.getByRole('columnheader', { name: header })).toBeVisible();
    }

    // Saved view (U9-02)
    await page.getByLabel('New view name').fill('Critical only');
    await page.getByRole('button', { name: 'Save view' }).click();
    await expect(page.getByRole('button', { name: 'Critical only', exact: true })).toBeVisible();

    // Dark & Light screenshots of #/problems
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'dark');
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'problems-list-dark.png'),
      fullPage: true,
    });

    await page.getByRole('button', { name: 'Workspace authentication menu' }).click();
    await page.getByRole('menuitem', { name: 'Switch to light theme' }).click();
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'light');
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'problems-list-light.png'),
      fullPage: true,
    });

    await page.getByRole('button', { name: 'Workspace authentication menu' }).click();
    await page.getByRole('menuitem', { name: 'Switch to dark theme' }).click();
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'dark');

    // Bulk acknowledge (U9-08)
    await page.getByRole('checkbox', { name: 'Select row' }).first().check();
    await page.getByRole('button', { name: 'Acknowledge selected (1)' }).click();
    await expect.poll(() => bulkAckCalled).toBe(true);

    // Navigate to #/problems/inc-u9-1 (U9-03..U9-07)
    await page.getByRole('button', { name: 'View details' }).first().click();
    await expect(page).toHaveURL(/#\/problems\/inc-u9-1/);

    for (const heading of [
      'What happened',
      'Likely cause',
      'Affected',
      'Timeline',
      'Related alerts',
      'Similar past problems',
      'Suggested next steps',
    ]) {
      await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    }

    // Plain-English summary toggle (U9-05)
    await page.getByRole('button', { name: 'Plain-English summary' }).click();
    await expect(page.getByText('Generated from the evidence below')).toBeVisible();
    await expect(page.getByText(/pg-primary-01 connection pool exhaustion/)).toBeVisible();

    // Expandable evidence + AI-16 feedback (U9-04)
    await page.getByRole('button', { name: 'Show details' }).click();
    await expect(page.getByRole('button', { name: 'Hide details' })).toBeVisible();
    await page.getByRole('button', { name: 'This was wrong' }).click();
    await page.getByLabel('Feedback reason for ev-u9-1').fill('Wrong host');
    await page.getByRole('button', { name: 'Submit feedback' }).click();
    await expect(page.getByRole('button', { name: 'Feedback recorded' })).toBeVisible();

    // Comments with @mention (U9-06)
    await page.getByLabel('Add a comment').fill('Checking with @bob');
    await page.getByRole('button', { name: 'Post comment' }).click();
    await expect(page.getByText('@bob')).toBeVisible();

    // Create + approve DIFF-02 ticket (U9-07)
    await page.getByRole('button', { name: 'Create ticket' }).click();
    await page.getByRole('button', { name: 'Submit ticket' }).click();
    await page.getByRole('button', { name: 'Approve ticket' }).click();
    await expect(page.getByText('INC00999', { exact: true })).toBeVisible();

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'problem-detail-dark.png'),
      fullPage: true,
    });

    // Resolved post-incident summary + export (U9-10)
    await page.goto('/#/problems/inc-u9-2');
    await expect(page.getByRole('heading', { name: 'Post-incident summary' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export Markdown' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export JSON' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export Text' })).toBeVisible();

    expect(externalRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('gates Simulate a problem on sandbox_mode in empty state (U9-09, T-30-13)', async ({
    page,
  }) => {
    let sandboxMode = false;

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
      window.localStorage.setItem('zenvora.themeMode', 'dark');
    });

    await page.route('**/api/v1/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/api/v1/incidents')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            incidents: [],
            summary: {
              open: 0,
              critical: 0,
              acknowledged: 0,
              resolved_24h: 0,
              mttr_seconds: null,
              alerts_grouped_total: 0,
              problems_total: 0,
              noise_reduction_pct: 0,
              sandbox_mode: sandboxMode,
            },
          }),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.goto('/#/problems');
    await expect(
      page.getByText('No problems right now. Everything monitored looks healthy.'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Simulate a problem' })).toHaveCount(0);

    sandboxMode = true;
    await page.reload();
    await expect(
      page.getByText('No problems right now. Everything monitored looks healthy.'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Simulate a problem' })).toBeVisible();
  });
});
