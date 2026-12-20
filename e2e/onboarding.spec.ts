import { expect, test, type Page } from '@playwright/test';

const MOCK_OVERVIEW = {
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
  data_sources: [],
  connectors: [],
  ai_engine: {
    provider: 'ollama-local',
    model_name: 'llama3.1:8b',
    pii_masking_enabled: true,
    rag_enabled: true,
    status: 'healthy',
  },
  agent_footprint: {
    max_binary_mb: 2.75,
    max_rss_mb: 7.36,
    enrolled_agents: 0,
  },
};

function attachAirGapMonitor(page: Page): string[] {
  const externalRequests: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (
      (url.startsWith('http://') || url.startsWith('https://')) &&
      !url.startsWith('http://localhost') &&
      !url.startsWith('http://127.0.0.1') &&
      !url.startsWith('https://localhost') &&
      !url.startsWith('https://127.0.0.1')
    ) {
      externalRequests.push(url);
    }
  });
  return externalRequests;
}

async function mockBaseApis(page: Page) {
  await page.route('**/api/v1/overview*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(MOCK_OVERVIEW),
    });
  });
  await page.route('**/api/v1/alerts/rules*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ rules: [] }),
    });
  });
  await page.route('**/api/v1/alerts/webhooks*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ webhooks: [] }),
    });
  });
  await page.route('**/api/v1/admin/tokens*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ tokens: [] }),
    });
  });
  await page.route('**/api/v1/incidents*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ incidents: [] }),
    });
  });
  await page.route('**/api/v1/hosts*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ hosts: [] }),
    });
  });
}

test.describe('Phase 23 First-Run Experience & Onboarding', () => {
  test('WelcomeCard is non-blocking, runs 60s Guided Tour (Next/Back/Escape), and toggles Sample Data mode with zero external requests', async ({
    page,
  }) => {
    const externalRequests = attachAirGapMonitor(page);
    await mockBaseApis(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#/home');

    // Non-blocking WelcomeCard + exactly 1 visible logo in shell
    await expect(page.getByRole('heading', { level: 3, name: 'Welcome to Zenvora' })).toBeVisible();
    const logos = page.getByTestId('zenvora-logo');
    const logoCount = await logos.count();
    let visibleLogos = 0;
    for (let i = 0; i < logoCount; i += 1) {
      if (await logos.nth(i).isVisible()) visibleLogos += 1;
    }
    expect(visibleLogos).toBe(1);

    // Sidebar remains clickable while WelcomeCard is visible
    const nav = page.getByRole('navigation', { name: 'Primary sections' });
    await expect(nav.getByRole('link', { name: 'Servers & Devices' })).toBeEnabled();

    // Launch 60-second Guided Tour
    await page.getByRole('button', { name: 'Take a 60-second tour' }).click();
    const tourOverlay = page.getByTestId('guided-tour-overlay');
    await expect(tourOverlay).toBeVisible();
    await expect(tourOverlay).toContainText('Step 1 of 6');

    await page.getByRole('button', { name: 'Next' }).click();
    await expect(tourOverlay).toContainText('Step 2 of 6');
    await expect(page).toHaveURL(/#\/servers/);

    await page.getByRole('button', { name: 'Back' }).click();
    await expect(tourOverlay).toContainText('Step 1 of 6');
    await expect(page).toHaveURL(/#\/home/);

    // Escape closes the tour
    await page.keyboard.press('Escape');
    await expect(tourOverlay).toHaveCount(0);

    // Re-run from #/help/guides and activate Sample Data mode
    await page.goto('/#/help/guides');
    await page.getByRole('button', { name: 'Take a 60-second tour' }).click();
    await expect(page.getByTestId('guided-tour-overlay')).toBeVisible();
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Explore with sample data' }).click();
    const demoBanner = page.getByTestId('demo-data-banner');
    await expect(demoBanner).toBeVisible();
    await expect(demoBanner).toContainText('DEMO DATA');

    // Exit Sample Data mode back to Live
    await demoBanner.getByRole('button', { name: 'Switch to Live mode' }).click();
    await expect(demoBanner).toHaveCount(0);

    expect(externalRequests).toEqual([]);
  });

  test('renders 6-step SetupChecklistCard on Home for admin and Health Summary for viewer', async ({
    page,
  }) => {
    const externalRequests = attachAirGapMonitor(page);
    await mockBaseApis(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#/home');

    // Admin sees EmptyWorkspaceHero + expanded 6-step SetupChecklistCard (0/6 complete)
    await expect(page.getByTestId('empty-workspace-hero')).toBeVisible();
    const checklist = page.getByRole('region', { name: 'Workspace setup checklist' });
    await expect(checklist).toBeVisible();
    await expect(checklist.getByText('Add your first server')).toBeVisible();
    await expect(checklist.getByText('Create your first alert rule')).toBeVisible();
    await expect(checklist.getByText('Add a notification channel')).toBeVisible();
    await expect(checklist.getByText('Invite a teammate')).toBeVisible();
    await expect(checklist.getByText('Connect an existing tool (optional)')).toBeVisible();
    await expect(checklist.getByText('Turn on AI explanations (optional)')).toBeVisible();

    // Sign out (sets role to viewer), sign back in with token, and verify viewer Home
    await page.getByRole('button', { name: 'Workspace authentication menu' }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/#\/login/);

    await page.getByRole('button', { name: /Advanced/i }).click();
    await page.getByLabel('Bearer Token').fill('hb_e2e_viewer_token');
    await page.getByRole('button', { name: 'Use API token' }).nth(1).click();
    await expect(page).toHaveURL(/#\/metrics/);

    await page.goto('/#/home');
    await expect(page.getByTestId('role-focus-viewer')).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 3, name: 'Workspace Health Summary' }),
    ).toBeVisible();

    expect(externalRequests).toEqual([]);
  });

  test('opens InContextHelpDrawer from ? trigger with offline SVG and links to #/help/guides, plus contextual EmptyState', async ({
    page,
  }) => {
    const externalRequests = attachAirGapMonitor(page);
    await mockBaseApis(page);
    await page.route('**/api/v1/hosts*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ hosts: [] }),
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#/servers');

    // Contextual EmptyState on Servers & Devices
    await expect(
      page.getByRole('heading', { level: 3, name: 'No servers or devices reporting yet' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add your first server' })).toBeVisible();

    // Open ? InContextHelpDrawer
    await page.getByRole('button', { name: 'Quick help' }).click();
    const drawer = page.getByTestId('in-context-help-drawer');
    await expect(drawer).toBeVisible();
    await expect(drawer.locator('svg')).toBeVisible();

    const guideLink = drawer.getByRole('link', { name: 'Open full guide' });
    await expect(guideLink).toHaveAttribute('href', '#/help/guides');
    await guideLink.click();
    await expect(page).toHaveURL(/#\/help\/guides/);

    expect(externalRequests).toEqual([]);
  });

  test('completes AddServerWizard and RemoteMonitorWizard flows with mocked APIs', async ({
    page,
  }) => {
    const externalRequests = attachAirGapMonitor(page);
    await mockBaseApis(page);

    let hostsCallCount = 0;
    await page.route('**/api/v1/hosts*', async (route) => {
      hostsCallCount += 1;
      const hosts =
        hostsCallCount >= 2
          ? [
              {
                host_id: 'e2e-linux-01',
                last_seen: '2026-12-06T12:00:00Z',
                series_count: 64,
                metrics_per_sec: 20,
                source: 'agent',
                status: 'online',
                os: 'Ubuntu 24.04 LTS',
              },
            ]
          : [];
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ hosts }),
      });
    });

    await page.route('**/api/v1/connections/agents/enrollment-tokens', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'tok-e2e-1',
          token_id: 'tok-e2e-1',
          token: 'hb_enroll_e2e_ephemeral_001',
          os_target: 'linux_amd64',
          ttl_seconds: 900,
          created_at: '2026-12-06T12:00:00Z',
          expires_at: '2026-12-06T12:15:00Z',
          install_commands: {
            linux_amd64:
              'curl -fsSL https://gw.internal/install.sh | sudo sh -s -- --enroll-token "hb_enroll_e2e_ephemeral_001"',
          },
        }),
      });
    });

    await page.route('**/api/v1/connections/sources*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ sources: [] }),
      });
    });

    await page.route('**/api/v1/connections/agents*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ agents: [] }),
      });
    });

    await page.route('**/api/v1/connections/connectors/test', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'healthy',
          latency_ms: 9,
          checked_at: '2026-12-06T12:00:00Z',
          resolved_ip: '10.0.2.15',
          error: null,
        }),
      });
    });

    await page.route('**/api/v1/connections/connectors*', async (route) => {
      if (route.request().method() === 'POST') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: 'conn-e2e-winrm',
            tenant_id: 'default',
            kind: 'winrm',
            name: 'WinRM E2E Host',
            base_url: 'https://win-e2e.corp.internal:5986',
            secret_ref: 'prod/winrm-e2e',
            has_secret: true,
            allow_private: true,
            enabled: true,
            last_sync_at: null,
            last_status: 'healthy',
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ connectors: [] }),
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });

    // 1. Add-a-server wizard via deep-link ?wizard=add-server
    await page.goto('/#/integrations?wizard=add-server');
    await expect(page.getByRole('heading', { name: 'Add a server' })).toBeVisible();
    await page.getByRole('button', { name: 'Generate install command' }).click();
    await expect(page.getByText(/hb_enroll_e2e_ephemeral_001/)).toBeVisible();
    await page.getByRole('button', { name: 'Next: Wait for first data' }).click();
    await expect(page.getByText(/Server checked in: e2e-linux-01/)).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).last().click();

    // 2. Monitor-without-installing wizard via button on Integrations
    await page.goto('/#/integrations');
    await page.getByRole('button', { name: 'Monitor without installing' }).click();
    await expect(page.getByRole('heading', { name: 'Monitor without installing' })).toBeVisible();

    await page.getByLabel(/Windows via WinRM/i).click();
    await page.getByRole('button', { name: 'Continue' }).click();

    await page.getByLabel('Remote Monitor Name').fill('WinRM E2E Host');
    await page
      .getByLabel('Remote Monitor Endpoint URL')
      .fill('https://win-e2e.corp.internal:5986');
    await page.getByLabel('Allow private/RFC1918 network targets').click();
    await page.getByLabel('Secret Pointer Type').click();
    await page.getByRole('option', { name: /Secret Store Key/i }).click();
    await page.getByLabel('Secret Ref').fill('prod/winrm-e2e');
    await page.getByRole('button', { name: 'Continue to test' }).click();

    await page.getByRole('button', { name: 'Test connection' }).click();
    await expect(page.getByText(/Connection succeeded \(9 ms\)/)).toBeVisible();
    await page.getByRole('button', { name: 'Continue to data preview' }).click();
    await expect(
      page.getByText(/Discovered telemetry & entities for Windows via WinRM/),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Continue to schedule' }).click();
    await page.getByRole('button', { name: 'Save' }).click();

    expect(externalRequests).toEqual([]);
  });
});
