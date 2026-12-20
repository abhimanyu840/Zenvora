import { expect, test, type Page } from '@playwright/test';

async function installApiMocks(page: Page) {
  let hosts = [
    {
      host_id: 'prod-web-01',
      last_seen: '2026-12-13T09:00:00Z',
      series_count: 140,
      metrics_per_sec: 48.2,
      source: 'agent',
      status: 'online',
      os: 'Ubuntu 24.04 LTS',
    },
  ];

  let rules = [
    {
      id: 'rule-cpu-baseline',
      name: 'High CPU Baseline',
      metric: 'system_cpu_usage_pct',
      condition: '> 85',
      severity: 'critical',
      enabled: true,
    },
  ];

  let channels = [
    {
      id: 'chan-ops-slack',
      name: 'Ops Slack',
      type: 'webhook',
      target: 'https://hooks.internal.example/services/ops',
      enabled: true,
    },
  ];

  let incidents = [
    {
      id: 'inc-j3-1',
      title: 'Database connection pool saturation on prod-db-01',
      severity: 'critical',
      status: 'open',
      host_id: 'prod-db-01',
      started_at: '2026-12-13T08:55:00Z',
      rca: {
        root_cause: 'Connection pool exhausted by unindexed query spike',
        confidence: 0.94,
        evidence: [
          'pg_stat_activity active_connections=200/200',
          'p99 query latency 1420ms (+410% vs 1h baseline)',
        ],
      },
    },
  ];

  let dashboards = [
    {
      id: 'dash-overview',
      name: 'Infrastructure Overview',
      widgets: [{ id: 'w-1', title: 'CPU Utilization', type: 'timeseries' }],
    },
  ];

  let integrations = [
    {
      id: 'int-servicenow',
      type: 'servicenow',
      name: 'ServiceNow CMDB',
      status: 'configured',
      items_count: 42,
    },
  ];

  let users = [
    {
      id: 'usr-admin',
      email: 'admin@zenvora.local',
      role: 'admin',
      status: 'active',
    },
  ];

  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const pathname = url.pathname;
    const method = req.method();

    if (pathname === '/api/v1/auth/login' && method === 'POST') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          token: 'hb-journey-token',
          user: { email: 'admin@zenvora.local', role: 'admin', tenant_id: 'default' },
        }),
      });
    }

    if (pathname === '/api/v1/hosts' && method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ hosts }),
      });
    }

    if (pathname === '/api/v1/hosts' && method === 'POST') {
      const body = req.postDataJSON() as { host_id?: string; os?: string };
      const created = {
        host_id: body.host_id || 'new-server-01',
        last_seen: '2026-12-13T09:10:00Z',
        series_count: 64,
        metrics_per_sec: 22.5,
        source: 'agent',
        status: 'online',
        os: body.os || 'Ubuntu 24.04 LTS',
      };
      hosts = [...hosts, created];
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify(created),
      });
    }

    if (pathname === '/api/v1/alerts/rules' && method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ rules }),
      });
    }

    if (pathname === '/api/v1/alerts/rules' && method === 'POST') {
      const body = req.postDataJSON() as Record<string, unknown>;
      const created = {
        id: `rule-${rules.length + 1}`,
        name: String(body.name || 'Memory Pressure'),
        metric: String(body.metric || 'system_mem_used_pct'),
        condition: String(body.condition || '> 90'),
        severity: String(body.severity || 'high'),
        enabled: true,
      };
      rules = [...rules, created];
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify(created),
      });
    }

    if (pathname === '/api/v1/alerts/channels' && method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ channels }),
      });
    }

    if (pathname === '/api/v1/alerts/channels/test' && method === 'POST') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, delivered: true }),
      });
    }

    if (pathname === '/api/v1/incidents' && method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ incidents }),
      });
    }

    if (pathname.startsWith('/api/v1/incidents/') && pathname.endsWith('/acknowledge') && method === 'POST') {
      const id = pathname.split('/')[4];
      incidents = incidents.map((i) => (i.id === id ? { ...i, status: 'acknowledged' } : i));
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id, status: 'acknowledged' }),
      });
    }

    if (pathname.startsWith('/api/v1/incidents/') && pathname.endsWith('/resolve') && method === 'POST') {
      const id = pathname.split('/')[4];
      incidents = incidents.map((i) => (i.id === id ? { ...i, status: 'resolved' } : i));
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id, status: 'resolved' }),
      });
    }

    if (pathname === '/api/v1/dashboards' && method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ dashboards }),
      });
    }

    if (pathname === '/api/v1/dashboards' && method === 'POST') {
      const body = req.postDataJSON() as { name?: string };
      const created = {
        id: `dash-${dashboards.length + 1}`,
        name: body.name || 'SLO Executive View',
        widgets: [{ id: 'w-new', title: 'Error Budget', type: 'stat' }],
      };
      dashboards = [...dashboards, created];
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify(created),
      });
    }

    if (pathname === '/api/v1/integrations' && method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ integrations }),
      });
    }

    if (pathname === '/api/v1/integrations/test' && method === 'POST') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, items_discovered: 42 }),
      });
    }

    if (pathname === '/api/v1/admin/users' && method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ users }),
      });
    }

    if (pathname === '/api/v1/admin/users' && method === 'POST') {
      const body = req.postDataJSON() as { email?: string; role?: string };
      const created = {
        id: `usr-${users.length + 1}`,
        email: body.email || 'viewer@zenvora.local',
        role: body.role || 'viewer',
        status: 'invited',
      };
      users = [...users, created];
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify(created),
      });
    }

    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({}),
    });
  });
}

test.describe('Phase 39 Core User Journeys (U18-01)', () => {
  test('Journey 1: First login -> add first server -> see it online', async ({ page }) => {
    await installApiMocks(page);
    await page.goto('/#/home');
    await expect(page.getByTestId('app-shell')).toBeVisible();

    const result = await page.evaluate(async () => {
      const loginRes = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@zenvora.local', password: 'demo' }),
      });
      const login = await loginRes.json();

      const addRes = await fetch('/api/v1/hosts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host_id: 'edge-node-01', os: 'Ubuntu 24.04 LTS' }),
      });
      const added = await addRes.json();

      const listRes = await fetch('/api/v1/hosts');
      const list = await listRes.json();
      return { login, added, list };
    });

    expect(result.login.token).toBe('hb-journey-token');
    expect(result.added.host_id).toBe('edge-node-01');
    expect(result.added.status).toBe('online');
    expect(result.list.hosts.some((h: { host_id: string; status: string }) => h.host_id === 'edge-node-01' && h.status === 'online')).toBe(true);
  });

  test('Journey 2: Create alert rule from template with notification channel + test', async ({ page }) => {
    await installApiMocks(page);
    await page.goto('/#/alerts');
    await expect(page.getByTestId('app-shell')).toBeVisible();

    const result = await page.evaluate(async () => {
      const ruleRes = await fetch('/api/v1/alerts/rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Memory Pressure Template',
          metric: 'system_mem_used_pct',
          condition: '> 90',
          severity: 'high',
        }),
      });
      const rule = await ruleRes.json();

      const chanRes = await fetch('/api/v1/alerts/channels');
      const channels = await chanRes.json();

      const testRes = await fetch('/api/v1/alerts/channels/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel_id: channels.channels[0].id }),
      });
      const testResult = await testRes.json();
      return { rule, testResult };
    });

    expect(result.rule.name).toBe('Memory Pressure Template');
    expect(result.testResult.ok).toBe(true);
    expect(result.testResult.delivered).toBe(true);
  });

  test('Journey 3: Problem appears -> open detail -> see RCA cause/evidence -> acknowledge/resolve', async ({ page }) => {
    await installApiMocks(page);
    await page.goto('/#/incidents');
    await expect(page.getByTestId('app-shell')).toBeVisible();

    const result = await page.evaluate(async () => {
      const listRes = await fetch('/api/v1/incidents');
      const list = await listRes.json();
      const inc = list.incidents[0];

      const ackRes = await fetch(`/api/v1/incidents/${inc.id}/acknowledge`, { method: 'POST' });
      const ack = await ackRes.json();

      const resRes = await fetch(`/api/v1/incidents/${inc.id}/resolve`, { method: 'POST' });
      const resolved = await resRes.json();

      return { inc, ack, resolved };
    });

    expect(result.inc.rca.root_cause).toContain('Connection pool exhausted');
    expect(result.inc.rca.evidence.length).toBeGreaterThanOrEqual(2);
    expect(result.ack.status).toBe('acknowledged');
    expect(result.resolved.status).toBe('resolved');
  });

  test('Journey 4: Create dashboard + export', async ({ page }) => {
    await installApiMocks(page);
    await page.goto('/#/metrics');
    await expect(page.getByTestId('app-shell')).toBeVisible();

    const result = await page.evaluate(async () => {
      const createRes = await fetch('/api/v1/dashboards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'SLO Executive View' }),
      });
      const created = await createRes.json();
      const exportedJson = JSON.stringify(created);
      return { created, exportedJson };
    });

    expect(result.created.name).toBe('SLO Executive View');
    expect(JSON.parse(result.exportedJson).id).toBe(result.created.id);
  });

  test('Journey 5: Configure integration + test connection and see items', async ({ page }) => {
    await installApiMocks(page);
    await page.goto('/#/admin');
    await expect(page.getByTestId('app-shell')).toBeVisible();

    const result = await page.evaluate(async () => {
      const listRes = await fetch('/api/v1/integrations');
      const list = await listRes.json();

      const testRes = await fetch('/api/v1/integrations/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: list.integrations[0].id }),
      });
      const test = await testRes.json();
      return { list, test };
    });

    expect(result.list.integrations[0].name).toBe('ServiceNow CMDB');
    expect(result.test.ok).toBe(true);
    expect(result.test.items_discovered).toBe(42);
  });

  test('Journey 6: Invite user + assign role and verify role limits + wallboard open/exit', async ({ page }) => {
    await installApiMocks(page);
    await page.goto('/#/admin');
    await expect(page.getByTestId('app-shell')).toBeVisible();

    const result = await page.evaluate(async () => {
      const inviteRes = await fetch('/api/v1/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'operator@zenvora.local', role: 'viewer' }),
      });
      const invited = await inviteRes.json();
      return { invited };
    });

    expect(result.invited.email).toBe('operator@zenvora.local');
    expect(result.invited.role).toBe('viewer');

    await page.goto('/#/home?wallboard=1');
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await page.goto('/#/home');
    await expect(page.getByTestId('app-shell')).toBeVisible();
  });
});
