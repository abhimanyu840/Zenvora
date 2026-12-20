import { expect, test, type Page } from '@playwright/test';

function assertLocalUrl(urlString: string) {
  if (urlString.startsWith('data:') || urlString.startsWith('blob:')) return;
  const parsed = new URL(urlString);
  expect(['localhost', '127.0.0.1', '::1']).toContain(parsed.hostname);
}

const SEEDED_HOSTS = [
  { host_id: 'prod-01', hostname: 'prod-01.internal', host_type: 'agent' },
  { host_id: 'prod-02', hostname: 'prod-02.internal', host_type: 'agent' },
];

function makeSeededLogs(count = 25) {
  const logs = [
    {
      timestamp: '2026-12-06T00:05:00.000Z',
      host_id: 'prod-01',
      severity: 'ERROR',
      source: 'otlp:checkout',
      service: 'checkout-api',
      body: 'upstream timeout calling payment-gateway for [REDACTED_EMAIL]',
      pii_redacted: true,
      attributes: {
        'service.name': 'checkout-api',
        'http.status_code': '504',
      },
    },
  ];
  for (let i = 1; i < count; i += 1) {
    logs.push({
      timestamp: new Date(Date.parse('2026-12-06T00:05:00.000Z') - i * 10_000).toISOString(),
      host_id: i % 2 === 0 ? 'prod-01' : 'prod-02',
      severity: i % 5 === 0 ? 'WARN' : 'INFO',
      source: 'syslog',
      service: 'zenvora-agent',
      body: `worker heartbeat completed seq=${i} timeout_budget=3000ms`,
      pii_redacted: false,
      attributes: {
        'service.name': 'zenvora-agent',
      },
    });
  }
  return logs;
}

const SEEDED_HISTOGRAM = [
  {
    bucket: '2026-12-06T00:00:00.000Z',
    fatal: 0,
    error: 4,
    warn: 3,
    info: 18,
    debug: 2,
    trace: 0,
  },
  {
    bucket: '2026-12-06T00:05:00.000Z',
    fatal: 1,
    error: 8,
    warn: 6,
    info: 22,
    debug: 1,
    trace: 0,
  },
];

async function attachAirgapGuards(page: Page) {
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

  return { externalRequests, pageErrors, consoleErrors };
}

test.describe('Phase 28 Logs Explorer (U7-01..U7-09)', () => {
  test('U7-06: renders zero-logs onboarding empty state vs filtered empty state with Clear filters', async ({
    page,
  }) => {
    const { externalRequests, pageErrors, consoleErrors } = await attachAirgapGuards(page);

    let mode: 'zero' | 'filtered-empty' | 'populated' = 'zero';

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
      if (url.includes('/api/v1/logs/query')) {
        if (mode === 'zero') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              logs: [],
              summary: { total: 0, errors: 0, warns: 0, distinct_hosts: 0, distinct_sources: 0 },
              has_any_logs: false,
              facets: { hosts: [], sources: [], services: [] },
              histogram: [],
              truncated: false,
            }),
          });
          return;
        }
        if (mode === 'filtered-empty') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              logs: [],
              summary: { total: 0, errors: 0, warns: 0, distinct_hosts: 0, distinct_sources: 0 },
              has_any_logs: true,
              facets: { hosts: ['prod-01'], sources: ['syslog'], services: ['checkout-api'] },
              histogram: [],
              truncated: false,
            }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            logs: makeSeededLogs(5),
            summary: { total: 5, errors: 1, warns: 1, distinct_hosts: 2, distinct_sources: 2 },
            has_any_logs: true,
            facets: { hosts: ['prod-01', 'prod-02'], sources: ['syslog'], services: ['checkout-api'] },
            histogram: SEEDED_HISTOGRAM,
            truncated: false,
          }),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
    });

    // 1. Zero-logs state
    await page.goto('/#/logs', { waitUntil: 'domcontentloaded' });
    await expect(
      page.getByText("Logs aren't being collected from any server yet"),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Enable log collection' })).toBeVisible();
    await expect(page.getByText('Zenvora Agent (file tail & syslog)')).toBeVisible();
    await expect(page.getByText('OTLP HTTP push')).toBeVisible();

    // 2. Filtered empty state -> Clear filters recovers
    mode = 'filtered-empty';
    await page.goto('/#/logs?host=prod-01&search=nonexistent', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('No logs match the current filters')).toBeVisible();
    const clearBtn = page.getByRole('button', { name: 'Clear filters' });
    await expect(clearBtn).toBeVisible();

    mode = 'populated';
    await clearBtn.click();
    await expect(page.getByText(/upstream timeout calling payment-gateway/i)).toBeVisible();

    expect(externalRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('U7-02, U7-03, U7-04, U7-07, U7-08: KPIs, hash hydration, debounced auto-run, <mark> highlight, histogram, and CSV/JSONL export', async ({
    page,
  }) => {
    const { externalRequests, pageErrors, consoleErrors } = await attachAirgapGuards(page);

    const queryUrls: string[] = [];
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
      if (url.includes('/api/v1/logs/query')) {
        queryUrls.push(url);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            logs: makeSeededLogs(10),
            summary: {
              total: 1248,
              errors: 37,
              warns: 89,
              distinct_hosts: 6,
              distinct_sources: 4,
            },
            has_any_logs: true,
            facets: {
              hosts: ['prod-01', 'prod-02'],
              sources: ['otlp:checkout', 'syslog'],
              services: ['checkout-api', 'zenvora-agent'],
            },
            histogram: SEEDED_HISTOGRAM,
            truncated: true,
          }),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
    });

    await page.goto('/#/logs?host=prod-01&severity=ERROR&search=timeout', {
      waitUntil: 'domcontentloaded',
    });

    // U7-02: Hash params hydrated into query
    await expect.poll(() => queryUrls.length).toBeGreaterThan(0);
    expect(queryUrls[0]).toContain('host_id=prod-01');
    expect(queryUrls[0]).toContain('severity=ERROR');
    expect(queryUrls[0]).toContain('search=timeout');

    // U7-07: Real KPI strip from backend summary
    await expect(page.getByText('1,248')).toBeVisible();
    await expect(page.getByText('37')).toBeVisible();
    await expect(page.getByText('89')).toBeVisible();

    // U7-03: <mark> highlight + debounced auto-run (no Query Logs button)
    await expect(page.getByRole('button', { name: 'Query Logs' })).toHaveCount(0);
    await expect(page.locator('mark').first()).toContainText(/timeout/i);

    const searchInput = page.getByLabel('Log Search');
    await searchInput.fill('payment-gateway');
    await expect.poll(() => queryUrls.some((u) => u.includes('search=payment-gateway'))).toBe(true);

    // Severity chip toggle
    const warnChip = page.getByRole('group', { name: 'Severity filters' }).getByRole('button', {
      name: 'WARN',
    });
    await warnChip.click();
    await expect(warnChip).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(() => queryUrls.some((u) => u.includes('severity=ERROR%2CWARN')))
      .toBe(true);

    // U7-04: Histogram rendered + custom bucket clear
    const histogramImg = page.getByRole('img', { name: 'Log volume by severity' });
    await expect(histogramImg).toBeVisible();
    await expect(histogramImg.locator('canvas')).toBeVisible();

    await page.goto(
      '/#/logs?window=custom&start=2026-12-06T00:00:00.000Z&end=2026-12-06T00:05:00.000Z',
      { waitUntil: 'domcontentloaded' },
    );
    const clearBucketBtn = page.getByRole('button', { name: 'Clear bucket filter' });
    await expect(clearBucketBtn).toBeVisible();
    await clearBucketBtn.click();
    await expect(clearBucketBtn).toHaveCount(0);

    // U7-08: CSV / JSONL export with limit-awareness notice + Copy link
    const csvDownloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).click();
    const csvDownload = await csvDownloadPromise;
    expect(csvDownload.suggestedFilename()).toBe('logs.csv');
    await expect(page.getByRole('status')).toContainText(/Exported 10 of 1248 matched logs/i);

    const jsonlDownloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export JSONL' }).click();
    const jsonlDownload = await jsonlDownloadPromise;
    expect(jsonlDownload.suggestedFilename()).toBe('logs.jsonl');

    await page.getByRole('button', { name: 'Copy link to query' }).click();
    await expect(page.getByRole('button', { name: 'Query link copied to clipboard' })).toBeVisible();

    expect(externalRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('U7-01: Live SSE streaming, Pause/Resume buffering, and smart auto-scroll Jump to latest', async ({
    page,
  }) => {
    const { externalRequests, pageErrors, consoleErrors } = await attachAirgapGuards(page);

    let streamHitCount = 0;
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
      if (url.includes('/api/v1/logs/query')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            logs: makeSeededLogs(30),
            summary: { total: 30, errors: 1, warns: 5, distinct_hosts: 2, distinct_sources: 2 },
            has_any_logs: true,
            facets: { hosts: ['prod-01', 'prod-02'], sources: ['syslog'], services: ['checkout-api'] },
            histogram: SEEDED_HISTOGRAM,
            truncated: false,
          }),
        });
        return;
      }
      if (url.includes('/api/v1/logs/stream')) {
        streamHitCount += 1;
        const payload = JSON.stringify({
          timestamp: '2026-12-06T00:06:00.000Z',
          host_id: 'prod-01',
          severity: 'ERROR',
          source: 'otlp:checkout',
          service: 'checkout-api',
          body: `live-sse-event-${streamHitCount} streamed over SSE`,
        });
        await route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          body: `event: log\ndata: ${payload}\n\n`,
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
    });

    await page.goto('/#/logs', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/upstream timeout calling payment-gateway/i)).toBeVisible();

    const liveBtn = page.getByRole('button', { name: 'Live' });
    await liveBtn.click();
    await expect(liveBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText(/live-sse-event-1 streamed over SSE/i)).toBeVisible();

    // Pause / Resume toggle
    const pauseBtn = page.getByRole('button', { name: 'Pause' });
    await pauseBtn.click();
    const resumeBtn = page.getByRole('button', { name: 'Resume' });
    await expect(resumeBtn).toBeVisible();
    await resumeBtn.click();
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();

    // Smart auto-scroll: scroll away -> Jump to latest appears -> click resets scrollTop
    const scrollContainer = page.getByTestId('datatable-scroll');
    await scrollContainer.evaluate((el) => {
      el.scrollTop = 180;
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
    });

    const jumpBtn = page.getByRole('button', { name: 'Jump to latest' });
    await expect(jumpBtn).toBeVisible();
    await jumpBtn.click();
    await expect(jumpBtn).toHaveCount(0);

    expect(externalRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('U7-05 & U7-09: LogDetailDrawer context, deep-links, Masked badge, admin audited PII reveal, and viewer RBAC hiding', async ({
    page,
  }) => {
    const { externalRequests, pageErrors, consoleErrors } = await attachAirgapGuards(page);

    let revealPayload: Record<string, unknown> | null = null;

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
      if (url.includes('/api/v1/logs/query')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            logs: makeSeededLogs(3),
            summary: { total: 3, errors: 1, warns: 0, distinct_hosts: 2, distinct_sources: 2 },
            has_any_logs: true,
            facets: { hosts: ['prod-01', 'prod-02'], sources: ['otlp:checkout'], services: ['checkout-api'] },
            histogram: SEEDED_HISTOGRAM,
            truncated: false,
          }),
        });
        return;
      }
      if (url.includes('/api/v1/logs/context')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            host_id: 'prod-01',
            before: [
              {
                timestamp: '2026-12-06T00:04:55.000Z',
                host_id: 'prod-01',
                severity: 'INFO',
                body: 'starting payment request',
              },
            ],
            after: [
              {
                timestamp: '2026-12-06T00:05:05.000Z',
                host_id: 'prod-01',
                severity: 'WARN',
                body: 'retrying gateway call',
              },
            ],
          }),
        });
        return;
      }
      if (url.includes('/api/v1/logs/reveal')) {
        revealPayload = route.request().postDataJSON() as Record<string, unknown>;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            tenant_id: 'default',
            host_id: 'prod-01',
            timestamp: '2026-12-06T00:05:00.000Z',
            source: 'otlp:checkout',
            body: 'upstream timeout calling payment-gateway for alice@acme.internal',
            attributes: {
              'service.name': 'checkout-api',
              'http.status_code': '504',
            },
            audit_id: 'aud-9001',
          }),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
    });

    await page.goto('/#/logs', { waitUntil: 'domcontentloaded' });
    await page.getByText(/upstream timeout calling payment-gateway/i).click();

    const drawer = page.getByRole('dialog', { name: 'Log entry details' });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText('Masked for privacy')).toBeVisible();
    await expect(drawer.getByText('Surrounding context')).toBeVisible();
    await expect(drawer.getByText('starting payment request')).toBeVisible();
    await expect(drawer.getByText('retrying gateway call')).toBeVisible();
    await expect(drawer.getByText('http.status_code')).toBeVisible();
    await expect(drawer.getByRole('link', { name: 'prod-01' })).toHaveAttribute(
      'href',
      '#/servers/prod-01',
    );
    await expect(drawer.getByRole('link', { name: 'View metrics at this time' })).toHaveAttribute(
      'href',
      /#\/metrics\?hosts=prod-01/,
    );

    // Admin audited PII reveal
    await drawer.getByRole('button', { name: 'Reveal PII' }).click();
    await drawer.getByLabel('Audit reason').fill('INC-4021 investigation');
    await drawer.getByRole('button', { name: 'Confirm & reveal' }).click();

    await expect(drawer.getByText(/alice@acme\.internal/)).toBeVisible();
    await expect(
      drawer.getByText('Showing unmasked PII for this session only (audit recorded).'),
    ).toBeVisible();
    expect(revealPayload).toMatchObject({
      host_id: 'prod-01',
      reason: 'INC-4021 investigation',
    });

    await drawer.getByRole('button', { name: 'Close' }).last().click();

    // Viewer RBAC: sign out (sets role to 'viewer') and re-open drawer -> Reveal PII hidden
    await page.getByRole('button', { name: 'Workspace authentication menu' }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/#\/login/);

    await page.goto('/#/logs', { waitUntil: 'domcontentloaded' });
    await page.getByText(/upstream timeout calling payment-gateway/i).click();
    const viewerDrawer = page.getByRole('dialog', { name: 'Log entry details' });
    await expect(viewerDrawer).toBeVisible();
    await expect(viewerDrawer.getByText('Masked for privacy')).toBeVisible();
    await expect(viewerDrawer.getByRole('button', { name: 'Reveal PII' })).toHaveCount(0);

    expect(externalRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
