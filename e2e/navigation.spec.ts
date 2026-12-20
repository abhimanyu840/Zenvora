import { expect, test } from '@playwright/test';

const NAV_LINKS = [
  { label: 'Home', hash: /#\/home/ },
  { label: 'Servers & Devices', hash: /#\/servers/ },
  { label: 'Service Map', hash: /#\/service-map/ },
  { label: 'Metrics', hash: /#\/metrics/ },
  { label: 'Logs', hash: /#\/logs/ },
  { label: 'Problems', hash: /#\/problems/ },
  { label: 'Alert Rules', hash: /#\/alert-rules/ },
  { label: 'Dashboards & Reports', hash: /#\/dashboards/ },
  { label: 'Service Health (SLOs)', hash: /#\/slos/ },
  { label: 'Add Data / Integrations', hash: /#\/integrations/ },
  { label: 'Users & Access', hash: /#\/admin\/users/ },
  { label: 'Data & Privacy', hash: /#\/admin\/privacy/ },
  { label: 'Audit Log', hash: /#\/admin\/audit/ },
  { label: 'Settings & License', hash: /#\/admin\/settings/ },
];

const LEGACY_REDIRECTS = [
  { from: '/#/overview', to: /#\/home/ },
  { from: '/#/hosts', to: /#\/servers/ },
  { from: '/#/topology', to: /#\/service-map/ },
  { from: '/#/incidents', to: /#\/problems/ },
  { from: '/#/alerts', to: /#\/alert-rules/ },
  { from: '/#/connections', to: /#\/integrations/ },
  { from: '/#/admin', to: /#\/admin\/users/ },
];

test.describe('Navigation & Shell', () => {
  test('navigates all sidebar links, highlights active route, omits Demos, and renders 1 visible logo', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#/home');

    const rail = page.getByRole('complementary', { name: 'Workspace navigation rail' });
    const nav = page.getByRole('navigation', { name: 'Primary sections' });
    await expect(nav).not.toContainText('Demos');
    await expect(page.getByRole('button', { name: 'Pitch Demo' })).toHaveCount(0);

    const logos = page.getByTestId('zenvora-logo');
    const totalLogos = await logos.count();
    let visibleLogos = 0;
    for (let i = 0; i < totalLogos; i += 1) {
      if (await logos.nth(i).isVisible()) visibleLogos += 1;
    }
    expect(visibleLogos).toBe(1);

    for (const item of NAV_LINKS) {
      const link = nav.getByRole('link', { name: item.label });
      await link.click();
      await expect(page).toHaveURL(item.hash);
      await expect(link).toHaveAttribute('aria-current', 'page');
    }

    const helpLink = rail.getByRole('link', { name: 'Help' });
    await helpLink.click();
    await expect(page).toHaveURL(/#\/help/);
    await expect(helpLink).toHaveAttribute('aria-current', 'page');
  });

  test('redirects legacy U0 hash routes cleanly to U1 paths', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const redirect of LEGACY_REDIRECTS) {
      await page.goto(redirect.from);
      await expect(page).toHaveURL(redirect.to);
    }
  });
});
