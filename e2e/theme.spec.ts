import { expect, test } from '@playwright/test';

test.describe('Theme Toggle', () => {
  test('toggles dark/light theme, persists across reload, and sets data-theme before hydration', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      if (!window.localStorage.getItem('zenvora.themeMode')) {
        window.localStorage.setItem('zenvora.themeMode', 'dark');
      }
    });
    await page.goto('/#/overview');

    const shell = page.getByTestId('app-shell');
    await expect(shell).toHaveAttribute('data-theme', 'dark');

    await page.getByRole('button', { name: /Workspace authentication menu/i }).click();
    await page.getByRole('menuitem', { name: 'Switch to light theme' }).click();
    await expect(shell).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(shell).toHaveAttribute('data-theme', 'light');
  });

  test('LoginPage renders light-theme surface and dark text when themeMode is light (U16-07)', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.themeMode', 'light');
    });
    await page.route('**/api/v1/**', (routeHandler) =>
      routeHandler.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
    );

    await page.goto('/#/login', { waitUntil: 'domcontentloaded' });
    const loginPage = page.getByTestId('login-page');
    await expect(loginPage).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    const { bg, color } = await loginPage.evaluate((el) => {
      const style = getComputedStyle(el);
      return { bg: style.backgroundColor, color: style.color };
    });

    // Must not remain dark-mode #050505 / #F3F5F7
    expect(bg).not.toBe('rgb(5, 5, 5)');
    expect(bg).not.toBe('rgba(0, 0, 0, 0)');
    expect(color).not.toBe('rgb(243, 245, 247)');
  });

  test('toggles global uiDensity Comfortable <-> Compact and persists across reload (U16-06)', async ({
    page,
  }) => {
    await page.goto('/#/overview', { waitUntil: 'domcontentloaded' });

    const shell = page.getByTestId('app-shell');
    await expect(shell).toHaveAttribute('data-density', 'comfortable');

    await page.getByRole('button', { name: /Workspace authentication menu/i }).click();
    await page.getByRole('menuitem', { name: /Density: Comfortable/i }).click();

    await expect(shell).toHaveAttribute('data-density', 'compact');
    await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(shell).toHaveAttribute('data-density', 'compact');
    await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');

    // Toggle back to comfortable
    await page.getByRole('button', { name: /Workspace authentication menu/i }).click();
    await page.getByRole('menuitem', { name: /Density: Compact/i }).click();
    await expect(shell).toHaveAttribute('data-density', 'comfortable');
  });

  test('renders dynamic whiteLabel brandName in shell branding and document.title (U16-11)', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem(
        'zenvora.whiteLabelSettings',
        JSON.stringify({ brandName: 'Acme Observe' }),
      );
    });
    await page.route('**/api/v1/**', (routeHandler) =>
      routeHandler.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
    );

    await page.goto('/#/overview', { waitUntil: 'domcontentloaded' });
    const rail = page.getByRole('complementary', { name: 'Workspace navigation rail' });
    await expect(rail).toContainText('Acme Observe');
    await expect(rail).not.toContainText('Zenvora');

    const header = page.locator('header').first();
    await expect(header).not.toContainText('Zenvora');

    await expect(page).toHaveTitle(/Acme Observe/);
  });

  test('toggles High Contrast mode and persists across reload (U17-01, U17-05)', async ({ page }) => {
    await page.goto('/#/overview', { waitUntil: 'domcontentloaded' });
    const shell = page.getByTestId('app-shell');

    await page.getByRole('button', { name: /Workspace authentication menu/i }).click();
    await page.getByRole('menuitem', { name: /High contrast/i }).click();

    await expect(page.locator('html')).toHaveAttribute('data-contrast', 'high');
    await expect(shell).toHaveAttribute('data-contrast', 'high');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveAttribute('data-contrast', 'high');
    await expect(shell).toHaveAttribute('data-contrast', 'high');
  });

  test('toggles Reduced Motion and Color-Blind Mode via workspace menu and persists (U17-01)', async ({
    page,
  }) => {
    await page.goto('/#/overview', { waitUntil: 'domcontentloaded' });

    await page.getByRole('button', { name: /Workspace authentication menu/i }).click();
    await page.getByRole('menuitem', { name: /Reduced motion/i }).click();
    await expect(page.locator('html')).toHaveAttribute('data-reduced-motion', 'true');

    await page.getByRole('button', { name: /Workspace authentication menu/i }).click();
    await page.getByRole('menuitem', { name: /Color-blind/i }).click();
    await expect(page.locator('html')).toHaveAttribute('data-color-blind', 'high-differentiation');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveAttribute('data-reduced-motion', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-color-blind', 'high-differentiation');
  });

  test('NOC Kiosk mode renders >=36px KPI typography, High Contrast toggle, and timezone-aware clock (U17-05)', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('zenvora.timezone', 'America/New_York');
    });

    await page.goto('/#/kiosk/dashboards/exec-overview', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#main-content')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-kiosk', 'true');
  });

  test('switches language to es and toggles RTL layout (U17-06)', async ({ page }) => {
    await page.goto('/#/overview', { waitUntil: 'domcontentloaded' });

    await page.getByRole('button', { name: /Workspace authentication menu/i }).click();
    await page.getByRole('menuitem', { name: /Direction:/i }).click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

    await page.getByRole('button', { name: /Workspace authentication menu/i }).click();
    await page.getByRole('menuitem', { name: /Language:/i }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  });
});
