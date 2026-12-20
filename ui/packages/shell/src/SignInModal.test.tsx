import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from './layout/AppShell';
import { createAppStore } from './store/store';

const mockChartInstance = {
  setOption: vi.fn(),
  resize: vi.fn(),
  dispose: vi.fn(),
};

vi.mock('echarts', () => ({
  init: vi.fn(() => mockChartInstance),
  graphic: {
    LinearGradient: vi.fn(),
  },
}));

vi.mock('@microsoft/fetch-event-source', () => ({
  fetchEventSource: vi.fn(async () => undefined),
}));

class MockResizeObserver {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderShell() {
  const testStore = createAppStore();
  const result = render(
    <Provider store={testStore}>
      <MemoryRouter initialEntries={['/metrics']}>
        <AppShell />
      </MemoryRouter>
    </Provider>,
  );
  return { ...result, store: testStore };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.location.hash = '#/metrics';
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/v1/metrics/query')) {
        return jsonResponse({ points: [] });
      }
      if (url === '/api/v1/enterprise/sso/providers') {
        return jsonResponse({
          providers: [
            {
              id: 'okta-enterprise',
              name: 'Okta Enterprise',
              protocol: 'oidc',
              issuer: 'sso.corp.internal/okta',
            },
          ],
        });
      }
      if (url === '/api/v1/enterprise/sso/saml/exchange' && init?.method === 'POST') {
        return jsonResponse({
          authenticated: true,
          tenant_id: 'default',
          role: 'admin',
          auth_method: 'saml',
        });
      }
      return jsonResponse({}, 404);
    }),
  );
});

describe('SignInModal Workspace Authentication', () => {
  it('opens from AppShell user/auth button and updates Bearer token in-memory only', async () => {
    const { store } = renderShell();

    const userBtn = screen.getByRole('button', { name: /Workspace authentication menu/i });
    fireEvent.click(userBtn);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Profile' }));

    const dialog = await screen.findByRole(
      'dialog',
      { name: 'Workspace Authentication' },
      { timeout: 5000 },
    );
    expect(dialog).toHaveAttribute('open');
    expect(dialog).toHaveAttribute('closedby', 'any');

    fireEvent.click(screen.getByRole('tab', { name: /API Token/i }));
    const tokenInput = screen.getByLabelText('Bearer Token');
    expect(tokenInput).toHaveAttribute('type', 'password');

    fireEvent.change(tokenInput, { target: { value: 'hb_test_custom_token_0042' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply Token' }));

    expect(store.getState().auth.token).toBe('hb_test_custom_token_0042');
    expect(store.getState().auth.authMethod).toBe('token');
    expect(store.getState().auth.userLabel).toBe('API Token User');
    expect(window.localStorage.getItem('zenvora.token')).toBeNull();
    expect(JSON.stringify(window.localStorage)).not.toContain('hb_test_custom_token_0042');

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Workspace Authentication' })).not.toBeInTheDocument();
    });
  });

  it('supports OIDC SSO provider selection and continues session', async () => {
    const { store } = renderShell();

    fireEvent.click(screen.getByRole('button', { name: /Workspace authentication menu/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Profile' }));
    await screen.findByRole('dialog', { name: 'Workspace Authentication' });

    fireEvent.click(screen.getByRole('tab', { name: /OIDC SSO/i }));
    const providerSelect = await screen.findByLabelText('OIDC Identity Provider');
    expect(providerSelect).toHaveTextContent(/Okta Enterprise/);

    fireEvent.click(screen.getByRole('button', { name: 'Continue with OIDC' }));

    expect(store.getState().auth.authMethod).toBe('oidc');
    expect(store.getState().auth.userLabel).toBe('Okta Enterprise User');
    expect(store.getState().auth.token).toBeTruthy();

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Workspace Authentication' })).not.toBeInTheDocument();
    });
  });

  it('exchanges SAML 2.0 assertion via /api/v1/enterprise/sso/saml/exchange', async () => {
    const { store } = renderShell();

    fireEvent.click(screen.getByRole('button', { name: /Workspace authentication menu/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Profile' }));
    await screen.findByRole('dialog', { name: 'Workspace Authentication' });

    fireEvent.click(screen.getByRole('tab', { name: /SAML 2\.0/i }));
    const samlTextarea = screen.getByLabelText('SAML Response Base64');
    fireEvent.change(samlTextarea, {
      target: { value: 'PHNhbWxwOlJlc3BvbnNlPk9LPC9zYW1scDpSZXNwb25zZT4=' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Exchange SAML Assertion' }));

    await waitFor(() => {
      expect(store.getState().auth.authMethod).toBe('saml');
    });
    expect(store.getState().auth.token.length).toBeGreaterThan(0);
    expect(store.getState().auth.userLabel).toBe('admin (saml)');
    expect(store.getState().uiShell.activeTenantId).toBe('default');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Workspace Authentication' })).not.toBeInTheDocument();
    });
  });

  it('omits MNC Demo tab and allows Sign Out to clear auth.token', async () => {
    const { store } = renderShell();

    fireEvent.click(screen.getByRole('button', { name: /Workspace authentication menu/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Profile' }));
    await screen.findByRole('dialog', { name: 'Workspace Authentication' });

    expect(screen.queryByRole('tab', { name: /MNC Demo/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Sign Out' }));
    expect(store.getState().auth.token).toBe('');
    expect(store.getState().auth.userLabel).toBe('Signed out');

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Workspace Authentication' })).not.toBeInTheDocument();
      expect(document.title).toMatch(/^Sign in/);
    });
  });

  it('LDAP tab has no "Set one up on the Login page" copy or masked •••••••• placeholder', async () => {
    renderShell();

    fireEvent.click(screen.getByRole('button', { name: /Workspace authentication menu/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Profile' }));
    await screen.findByRole('dialog', { name: 'Workspace Authentication' });

    fireEvent.click(screen.getByRole('tab', { name: /LDAP/i }));
    expect(screen.queryByText(/Set one up on the Login page/i)).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('••••••••')).not.toBeInTheDocument();
    expect(
      screen.getByText(/Users & Access → Sign-in methods/i),
    ).toBeInTheDocument();
  });
});
