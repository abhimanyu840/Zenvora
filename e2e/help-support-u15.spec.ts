import { expect, test } from '@playwright/test';

const GUIDE_TOPICS = [
  'Getting started',
  'Add servers',
  'Alerts',
  'Problems',
  'Integrations',
  'Admin',
  'Security and data',
  'Glossary',
  'FAQ',
  'Scope',
];

test.describe('Phase 36 Help, Guidance and Support (U15-01..U15-08)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.dataMode', 'live');
      window.localStorage.setItem('zenvora.themeMode', 'dark');
    });
    await page.route('**/api/v1/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/api/v1/workspace-status')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            tenant_id: 'default',
            overall_status: 'healthy',
            version: '0.2.0',
            checked_at: '2026-12-12T22:00:00Z',
            components: [
              { id: 'postgres', name: 'PostgreSQL', status: 'healthy', detail: 'Connected (RLS active)' },
              { id: 'clickhouse', name: 'ClickHouse', status: 'healthy', detail: 'Connected (metrics_samples)' },
              { id: 'valkey', name: 'Valkey', status: 'healthy', detail: 'Connected (PONG)' },
              { id: 'ingestion', name: 'Ingestion Gateway', status: 'healthy', detail: 'mTLS :9443 / OTLP :4318' },
            ],
          }),
        });
        return;
      }
      if (url.includes('/api/v1/hosts')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            hosts: [{ host_id: 'prod-api-01', hostname: 'prod-api-01.internal', status: 'online' }],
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
            active_hosts: 1,
            online_hosts: 1,
            stale_hosts: 0,
            offline_hosts: 0,
            agent_hosts: 1,
            agentless_hosts: 0,
            metrics_per_sec: 42,
            open_incidents: 0,
            firing_rules: 0,
            alerts_total: 0,
            noise_reduction_ratio: 1,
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
              enrolled_agents: 1,
            },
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
  });

  test('U15-01 & U15-05: offline Help Center guides (10 topics, live search, v0.2.0) and Changelog with zero external links', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    await page.goto('/#/help/guides');
    await expect(page.getByRole('heading', { name: 'Help' })).toBeVisible();
    await expect(page.getByText('v0.2.0')).toBeVisible();

    for (const topic of GUIDE_TOPICS) {
      await expect(page.getByRole('button', { name: topic, exact: true })).toBeVisible();
    }

    const searchInput = page.getByRole('searchbox', { name: 'Search documentation...' });
    await searchInput.fill('PromQL');
    await expect(page.locator('#guide-alerts')).toBeVisible();
    await expect(page.locator('#guide-add-servers')).toHaveCount(0);

    const externalGuideLinks = await page.locator('a[href^="http"]').count();
    expect(externalGuideLinks).toBe(0);

    await page.goto('/#/help/changelog');
    await expect(page.getByRole('heading', { name: /0\.2\.0/i })).toBeVisible();
    const externalChangelogLinks = await page.locator('a[href^="http"]').count();
    expect(externalChangelogLinks).toBe(0);
    expect(consoleErrors).toEqual([]);
  });

  test('U15-02: contextual help (?) on /#/metrics and /#/slos deep-links to /#/help/guides?section=...', async ({
    page,
  }) => {
    await page.goto('/#/metrics');
    await page.getByRole('button', { name: /Quick help|Help/i }).first().click();
    const drawer = page.getByTestId('in-context-help-drawer');
    await expect(drawer).toBeVisible();
    await drawer.getByRole('link', { name: 'Open full guide' }).click();
    await expect(page).toHaveURL(/#\/help\/guides\?section=/);

    await page.goto('/#/slos');
    await page.getByRole('button', { name: /Quick help|Help/i }).first().click();
    await expect(drawer).toBeVisible();
    await drawer.getByRole('link', { name: 'Open full guide' }).click();
    await expect(page).toHaveURL(/#\/help\/guides\?section=/);
  });

  test('U15-03, U15-04 & U15-08: Command Palette (Ctrl+K + recents), Keyboard Shortcuts (? + g s), and icon-only button audit', async ({
    page,
  }) => {
    await page.goto('/#/home');
    await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();

    // U15-08: audit all visible icon-only buttons in header/sidebar
    const missingAttrs = await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button'));
      return buttons
        .filter((btn) => {
          const rect = btn.getBoundingClientRect();
          const isVisible = rect.width > 0 && rect.height > 0;
          const isIconOnly = (btn.textContent ?? '').trim() === '';
          return isVisible && isIconOnly;
        })
        .filter((btn) => {
          const ariaLabel = btn.getAttribute('aria-label')?.trim() ?? '';
          const title = btn.getAttribute('title')?.trim() ?? '';
          return ariaLabel.length === 0 || title.length === 0;
        })
        .map((btn) => btn.outerHTML.slice(0, 120));
    });
    expect(missingAttrs).toEqual([]);

    // U15-04: '?' opens Keyboard Shortcuts modal, Escape closes it, 'g' then 's' navigates to /#/servers
    await page.keyboard.press('Shift+?');
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toHaveCount(0);
    await page.getByRole('heading', { name: 'Home' }).click();

    await page.keyboard.press('g');
    await page.keyboard.press('s');
    await expect(page).toHaveURL(/#\/servers/);

    // U15-03: Ctrl+K opens Command Palette, shows hints, selects an item, and persists Recent
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette).toBeVisible();
    await expect(palette.getByText(/Esc Close/i)).toBeVisible();

    const searchInput = palette.getByRole('combobox', { name: 'Search commands' });
    await searchInput.fill('System status');
    await palette.getByRole('option', { name: /System status/i }).first().click();
    await expect(palette).toHaveCount(0);
    await expect(page).toHaveURL(/#\/help\/status/);

    await page.waitForTimeout(100);
    await page.keyboard.press('Control+k');
    const reopened = page.getByRole('dialog', { name: 'Command palette' });
    await expect(reopened).toBeVisible();
    await expect(reopened.getByText('Recent', { exact: true })).toBeVisible();
    await expect(reopened.getByRole('option', { name: /System status/i }).first()).toBeVisible();
  });

  test('U15-06 & U15-07: local feedback persistence + JSON export and live Workspace System Status', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    // U15-06: local feedback & JSON export
    await page.goto('/#/help/support');
    await page.getByLabel('Feedback message').fill('Metrics chart tooltip formatting looks sharp.');
    await page.getByRole('button', { name: 'Save feedback locally' }).click();
    await expect(page.getByText(/Saved feedback \(1\)/i)).toBeVisible();

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export feedback (JSON)' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain('zenvora-feedback-');

    // Reload and verify local persistence
    await page.reload();
    await expect(page.getByText(/Saved feedback \(1\)/i)).toBeVisible();

    // U15-07: Sign in via #/login and verify #/help/status renders real component pills
    await page.goto('/#/login');
    await page.getByRole('button', { name: /Advanced/i }).click();
    await page.getByLabel('Bearer Token').fill('hb_e2e_status_token');
    await page.getByRole('button', { name: 'Use API token' }).nth(1).click();
    await expect(page).toHaveURL(/#\/metrics/);

    await page.goto('/#/help/status');
    await expect(page.getByText('Overall: healthy')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'PostgreSQL' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'ClickHouse' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Valkey' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Ingestion Gateway' })).toBeVisible();
    expect(consoleErrors).toEqual([]);
  });
});
