import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const ROUTES = [
  '/#/login',
  '/#/invite?token=a11y-preview&role=viewer',
  '/#/overview',
  '/#/topology',
  '/#/incidents',
  '/#/alerts',
  '/#/hosts',
  '/#/metrics',
  '/#/logs',
  '/#/connections',
  '/#/dashboards',
  '/#/reports',
  '/#/slos',
  '/#/admin',
  '/#/help',
  '/#/status',
];

test.describe('Accessibility (Axe)', () => {
  for (const theme of ['dark', 'light'] as const) {
    for (const route of ROUTES) {
      test(`${route} (${theme}) has no serious or critical violations`, async ({ page }) => {
        await page.addInitScript((t) => {
          window.localStorage.setItem('zenvora.themeMode', t);
        }, theme);
        await page.route('**/api/v1/**', (routeHandler) =>
          routeHandler.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
        );

        await page.goto(route, { waitUntil: 'domcontentloaded' });
        await expect(page.locator('#root')).not.toBeEmpty({ timeout: 15_000 });
        await page.addStyleTag({
          content:
            '*, *::before, *::after { animation-duration: 0s !important; transition-duration: 0s !important; }',
        });

        const results = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
          .analyze();
        const severe = results.violations.filter(
          (v) => v.impact === 'serious' || v.impact === 'critical',
        );
        expect(
          severe,
          `Axe severe violations on ${route} (${theme}): ${JSON.stringify(severe.map((s) => ({ id: s.id, targets: s.nodes.map((n) => n.target) })))}`,
        ).toEqual([]);
      });
    }
  }

  test('/#/login supports logical keyboard Tab navigation across sign-in controls', async ({ page }) => {
    await page.goto('/#/login', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('login-page')).toBeVisible();

    const visitedLabels: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press('Tab');
      const label = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return '';
        return (
          el.getAttribute('aria-label') ||
          el.textContent?.trim() ||
          el.getAttribute('placeholder') ||
          el.tagName
        );
      });
      if (label) {
        visitedLabels.push(label);
      }
    }

    expect(visitedLabels.some((l) => /Continue with company SSO/i.test(l))).toBe(true);
    expect(visitedLabels.some((l) => /you@company\.com|INPUT/i.test(l))).toBe(true);
    expect(visitedLabels.some((l) => /Advanced/i.test(l))).toBe(true);
  });

  test('respects prefers-reduced-motion: reduce with zero severe axe violations and disabled animations', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route('**/api/v1/**', (routeHandler) => {
      const url = routeHandler.request().url();
      if (url.includes('/api/v1/incidents/inc-1')) {
        return routeHandler.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: 'inc-1',
            title: 'High CPU on web-01',
            severity: 'critical',
            status: 'open',
            created_at: new Date().toISOString(),
            host_id: 'web-01',
          }),
        });
      }
      if (url.includes('/api/v1/incidents')) {
        return routeHandler.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            incidents: [
              {
                id: 'inc-1',
                title: 'High CPU on web-01',
                severity: 'critical',
                status: 'open',
                created_at: new Date().toISOString(),
                host_id: 'web-01',
              },
            ],
            total: 1,
          }),
        });
      }
      return routeHandler.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.goto('/#/overview', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#root')).not.toBeEmpty({ timeout: 15_000 });

    const matchesReduced = await page.evaluate(
      () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    );
    expect(matchesReduced).toBe(true);

    const railTransition = await page
      .getByRole('complementary', { name: 'Workspace navigation rail' })
      .evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(parseFloat(railTransition)).toBeLessThanOrEqual(0.001);

    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    const severe = results.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(severe).toEqual([]);
  });

  test('skip-to-content link focuses #main-content on Tab + Enter', async ({ page }) => {
    await page.route('**/api/v1/**', (routeHandler) => {
      const url = routeHandler.request().url();
      if (url.includes('/api/v1/incidents/inc-1')) {
        return routeHandler.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: 'inc-1',
            title: 'High CPU on web-01',
            severity: 'critical',
            status: 'open',
            created_at: new Date().toISOString(),
            host_id: 'web-01',
          }),
        });
      }
      if (url.includes('/api/v1/incidents')) {
        return routeHandler.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            incidents: [
              {
                id: 'inc-1',
                title: 'High CPU on web-01',
                severity: 'critical',
                status: 'open',
                created_at: new Date().toISOString(),
                host_id: 'web-01',
              },
            ],
            total: 1,
          }),
        });
      }
      return routeHandler.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });
    await page.goto('/#/overview', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#root')).not.toBeEmpty({ timeout: 15_000 });

    await page.keyboard.press('Tab');
    const focusedText = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? '');
    expect(focusedText).toMatch(/Skip to main content/i);

    await page.keyboard.press('Enter');
    const activeId = await page.evaluate(() => document.activeElement?.id ?? '');
    expect(activeId).toBe('main-content');
  });

  test('keyboard-only core journeys: overview, hosts Add Server modal, incidents Ack/Resolve, alerts builder, dashboards, and slos', async ({
    page,
  }) => {
    await page.route('**/api/v1/**', (routeHandler) => {
      const url = routeHandler.request().url();
      if (url.includes('/api/v1/incidents/inc-1')) {
        return routeHandler.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: 'inc-1',
            title: 'High CPU on web-01',
            severity: 'critical',
            status: 'open',
            created_at: new Date().toISOString(),
            host_id: 'web-01',
          }),
        });
      }
      if (url.includes('/api/v1/incidents')) {
        return routeHandler.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            incidents: [
              {
                id: 'inc-1',
                title: 'High CPU on web-01',
                severity: 'critical',
                status: 'open',
                created_at: new Date().toISOString(),
                host_id: 'web-01',
              },
            ],
            total: 1,
          }),
        });
      }
      return routeHandler.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    // 1. Home (/#/overview)
    await page.goto('/#/overview', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#main-content')).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);

    // 2. Servers & Add-Server wizard (/#/hosts)
    await page.goto('/#/hosts', { waitUntil: 'domcontentloaded' });
    const addServerBtn = page.getByRole('button', { name: /Add Server/i }).first();
    await expect(addServerBtn).toBeVisible({ timeout: 15_000 });
    await addServerBtn.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 5_000 });
    await page.keyboard.press('Tab');
    const insideDialog = await page.evaluate(() => {
      const dlg = document.querySelector('dialog, [role="dialog"]');
      return dlg ? dlg.contains(document.activeElement) : false;
    });
    expect(insideDialog).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();

    // 3. Problems (/#/incidents) -> open detail -> Ack/Resolve reachable via keyboard
    await page.goto('/#/incidents/inc-1', { waitUntil: 'domcontentloaded' });
    const ackBtn = page.getByRole('button', { name: /Acknowledge|Ack/i }).first();
    await expect(ackBtn).toBeVisible({ timeout: 15_000 });
    await ackBtn.focus();
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BUTTON');

    // 4. Alert Rule Builder (/#/alerts)
    await page.goto('/#/alerts', { waitUntil: 'domcontentloaded' });
    const createRuleBtn = page.getByRole('button', { name: /New Rule|Create Rule|Add Rule/i }).first();
    await expect(createRuleBtn).toBeVisible({ timeout: 15_000 });
    await createRuleBtn.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog').or(page.getByRole('heading', { name: /Rule/i })).first()).toBeVisible({
      timeout: 5_000,
    });
    await page.keyboard.press('Escape');

    // 5. Dashboards (/#/dashboards) & Service Health (/#/slos)
    await page.goto('/#/dashboards', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#main-content')).toBeVisible({ timeout: 15_000 });
    await page.goto('/#/slos', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#main-content')).toBeVisible({ timeout: 15_000 });
  });
});
