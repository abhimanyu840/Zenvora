import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(__dirname, '..', 'ai-workspace', 'screenshots', 'pitch');

const PITCH_ROUTES = [
  { file: '01-overview.png', hashPath: '/#/home' },
  { file: '02-service-map.png', hashPath: '/#/service-map' },
  { file: '03-problems-rca.png', hashPath: '/#/problems' },
  { file: '04-hosts.png', hashPath: '/#/servers' },
  { file: '05-metrics.png', hashPath: '/#/metrics' },
  { file: '06-logs.png', hashPath: '/#/logs' },
  { file: '07-how-it-works.png', hashPath: '/#/help/status' },
] as const;

test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
});

test.describe('Phase 40 Pitch Deck Screenshots (U19-03)', () => {
  test('boots in demo mode via Try with sample data, steps to peak RCA state, and captures 7 1440x900@2x PNGs', async ({
    page,
  }) => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.themeMode', 'dark');
    });

    await page.route('**/api/v1/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/api/v1/workspace-status')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            overall_status: 'healthy',
            version: '2.3.0',
            checked_at: '2026-12-13T10:00:00Z',
            components: [
              { id: 'agent', name: 'Rust Host Agent', status: 'healthy', detail: 'mTLS :9443' },
              { id: 'gateway', name: 'Ingestion Gateway', status: 'healthy', detail: 'OTLP :4317/:4318' },
              { id: 'storage', name: 'Kafka + ClickHouse + Postgres', status: 'healthy', detail: 'RLS active' },
              { id: 'ai', name: 'Deterministic RCA & Local AI', status: 'healthy', detail: 'Air-gapped' },
            ],
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({}),
      });
    });

    // Enter Demo Mode via "Try with sample data" on /#/login
    await page.goto('/#/login', { waitUntil: 'domcontentloaded' });
    const trySampleBtn = page.getByTestId('try-sample-data-btn');
    await expect(trySampleBtn).toBeVisible({ timeout: 15_000 });
    await trySampleBtn.click();

    // Verify permanent Demo Mode banner is visible
    const demoBanner = page.getByTestId('demo-data-banner');
    await expect(demoBanner).toBeVisible({ timeout: 15_000 });

    // Step the deterministic "Checkout is slow" scenario to peak Problem/RCA state (Step 5/6)
    const stepBtn = page.getByTestId('demo-scenario-step-btn');
    for (let i = 0; i < 4; i += 1) {
      await stepBtn.click();
    }
    await expect(page.getByTestId('demo-scenario-step-label')).toContainText('5/6');

    for (const route of PITCH_ROUTES) {
      await page.goto(route.hashPath, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('#root')).not.toBeEmpty({ timeout: 15_000 });
      await expect(page.getByRole('heading').first()).toBeVisible({ timeout: 15_000 });
      await expect(demoBanner).toBeVisible();

      await page.addStyleTag({
        content:
          '.hb-ambient-bg, .hb-login-aurora, .hb-svg-pulse { visibility: hidden !important; animation: none !important; }',
      });

      const outPath = path.join(SCREENSHOT_DIR, route.file);
      await page.screenshot({
        path: outPath,
        animations: 'disabled',
      });

      expect(fs.existsSync(outPath)).toBe(true);
      expect(fs.statSync(outPath).size).toBeGreaterThan(0);
    }
  });
});
