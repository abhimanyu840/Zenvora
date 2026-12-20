import { expect, test } from '@playwright/test';

test.describe('Authentication & Access (U3)', () => {
  test('renders zero LDAP admin setup on /#/login and makes zero external network requests (air-gap)', async ({
    page,
  }) => {
    const externalRequests: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (
        !url.startsWith('http://127.0.0.1') &&
        !url.startsWith('http://localhost') &&
        !url.startsWith('data:') &&
        !url.startsWith('blob:')
      ) {
        externalRequests.push(url);
      }
    });

    await page.goto('/#/login');
    await expect(page.getByTestId('login-page')).toBeVisible();

    await expect(page.getByTestId('ldap-setup-panel')).toHaveCount(0);
    await expect(page.getByText('Save LDAP Server')).toHaveCount(0);
    await expect(page.getByLabel('LDAP Server Name')).toHaveCount(0);

    await expect(page.getByText('One place to see everything')).toBeVisible();
    await expect(
      page.getByRole('img', { name: /Offline preview of Zenvora workspace/i }),
    ).toBeVisible();

    expect(externalRequests).toEqual([]);
  });

  test('supports email SSO discovery and friendly fallback when unconfigured', async ({ page }) => {
    await page.route('**/api/v1/auth/sso/discover', async (route) => {
      const postData = route.request().postDataJSON() as { email?: string } | null;
      if (postData?.email === 'alice@acme.corp') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            sso_configured: true,
            tenant_id: 'acme-prod',
            providers: [{ id: 'okta-acme', name: 'Acme Okta', protocol: 'oidc' }],
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ sso_configured: false, providers: [] }),
      });
    });

    await page.goto('/#/login');

    const emailInput = page.getByLabel('Work email');
    await emailInput.fill('bob@personal.example');
    await page.getByRole('button', { name: 'Sign in with email' }).click();
    await expect(page.getByRole('status')).toContainText(/No company SSO provider is configured/i);

    await emailInput.fill('alice@acme.corp');
    await page.getByRole('button', { name: 'Sign in with email' }).click();
    const ssoProviderBtn = page.getByRole('button', { name: 'Acme Okta (OIDC)' });
    await expect(ssoProviderBtn).toBeVisible();

    await ssoProviderBtn.click();
    await expect(page).toHaveURL(/#\/metrics/);
    await expect(page.getByTestId('app-shell')).toBeVisible();
  });

  test('validates empty API token under collapsible Advanced and signs in without persisting token to localStorage', async ({
    page,
  }) => {
    await page.goto('/#/login');

    const advancedBtn = page.getByRole('button', { name: /Advanced/i });
    await advancedBtn.click();
    await expect(advancedBtn).toHaveAttribute('aria-expanded', 'true');

    const tokenInput = page.getByLabel('Bearer Token');
    await tokenInput.fill('');
    await page.getByRole('button', { name: 'Use API token' }).nth(1).click();
    await expect(page.getByRole('alert')).toBeVisible();

    await tokenInput.fill('hb_e2e_test_token_123');
    await page.getByRole('button', { name: 'Use API token' }).nth(1).click();

    await expect(page).toHaveURL(/#\/metrics/);
    await expect(page.getByTestId('app-shell')).toBeVisible();

    const storageDump = await page.evaluate(() => JSON.stringify(window.localStorage));
    expect(storageDump).not.toContain('hb_e2e_test_token_123');
  });

  test('renders #/invite?token=... with pre-assigned role and logs out via profile menu', async ({
    page,
  }) => {
    await page.goto('/#/invite?token=e2e-invite-123&role=operator');
    await expect(page.getByRole('heading', { name: /Accept workspace invitation/i })).toBeVisible();
    await expect(page.getByText('operator')).toBeVisible();
    await expect(page.getByLabel('Full name')).toBeVisible();
    await expect(page.getByRole('button', { name: /Accept invitation & sign in/i })).toBeVisible();

    await page.goto('/#/overview');
    await page.getByRole('button', { name: 'Workspace authentication menu' }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();

    await expect(page).toHaveURL(/#\/login/);
    await expect(page.getByTestId('login-page')).toBeVisible();
  });
});
