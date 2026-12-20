import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from '../layout/AppShell';
import { IdleTimeoutModal } from '../layout/IdleTimeoutModal';
import { InvitePage } from '../layout/InvitePage';
import { LoginPage } from '../layout/LoginPage';
import { expireSession, setReauthRequired } from '../store/authSlice';
import { createAppStore } from '../store/store';

vi.mock('echarts', () => ({
  init: vi.fn(() => ({ setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() })),
  graphic: { LinearGradient: vi.fn() },
}));

vi.mock('@microsoft/fetch-event-source', () => ({
  fetchEventSource: vi.fn(async () => undefined),
}));

vi.mock('cytoscape', () => ({
  default: vi.fn(() => ({
    on: vi.fn(),
    getElementById: vi.fn(() => ({ select: vi.fn() })),
    style: vi.fn(() => ({ fromJson: vi.fn(() => ({ update: vi.fn() })) })),
    destroy: vi.fn(),
  })),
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

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => jsonResponse({})),
  );
});

describe('LoginAndSession — Phase 24 (U3-01..U3-10)', () => {
  it('discovers company SSO by work email and handles friendly fallback when unconfigured (U3-05)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/auth/sso/discover' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as { email?: string };
        if (body.email === 'alice@acme.corp') {
          return jsonResponse({
            sso_configured: true,
            tenant_id: 'acme-prod',
            providers: [
              { id: 'okta-acme', name: 'Acme Okta', protocol: 'oidc' },
            ],
          });
        }
        return jsonResponse({
          sso_configured: false,
          providers: [],
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = createAppStore();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/login']}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/metrics" element={<div data-testid="metrics-landing">Metrics</div>} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );

    const emailInput = screen.getByLabelText('Work email');
    fireEvent.change(emailInput, { target: { value: 'bob@personal.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with email' }));

    const fallbackStatus = await screen.findByRole('status');
    expect(fallbackStatus).toHaveTextContent(/No company SSO provider is configured/i);

    fireEvent.change(emailInput, { target: { value: 'alice@acme.corp' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with email' }));

    const ssoBtn = await screen.findByRole('button', { name: 'Acme Okta (OIDC)' });
    expect(screen.getByRole('status')).toHaveTextContent(/Company SSO is configured for acme\.corp/i);
    expect(store.getState().uiShell.activeTenantId).toBe('acme-prod');

    fireEvent.click(ssoBtn);
    await waitFor(() => {
      expect(screen.getByTestId('metrics-landing')).toBeInTheDocument();
    });
    expect(store.getState().auth.authMethod).toBe('oidc');
    expect(store.getState().auth.email).toBe('alice@acme.corp');
  });

  it('displays all 5 sign-in error states in role="alert" aria-live="assertive" (U3-06, U3-10)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/auth/sso/discover') {
        const callCount = fetchMock.mock.calls.filter(
          (c) => String(c[0]) === '/api/v1/auth/sso/discover',
        ).length;
        if (callCount === 1) {
          return jsonResponse({ detail: 'Account locked due to too many attempts' }, 423);
        }
        return jsonResponse({ detail: 'Forbidden for workspace' }, 403);
      }
      if (url === '/api/v1/enterprise/sso/saml/exchange') {
        return jsonResponse({ detail: 'Invalid SAML signature' }, 401);
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. expired_session (pre-populated via expireSession)
    const store = createAppStore();
    store.dispatch(expireSession('Your session ended due to inactivity or an expired token.'));

    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/login']}>
          <LoginPage />
        </MemoryRouter>
      </Provider>,
    );

    const expiredAlert = await screen.findByRole('alert');
    expect(expiredAlert).toHaveAttribute('aria-live', 'assertive');
    expect(expiredAlert).toHaveTextContent(/Session expired/i);

    // 2. wrong_credentials (empty/invalid work email)
    fireEvent.change(screen.getByLabelText('Work email'), { target: { value: 'invalid-email' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with email' }));
    const wrongCredsAlert = await screen.findByRole('alert');
    expect(wrongCredsAlert).toHaveAttribute('aria-live', 'assertive');
    expect(wrongCredsAlert).toHaveTextContent(/Incorrect email, username, or token/i);

    // 3. locked_account (HTTP 423 from /api/v1/auth/sso/discover)
    fireEvent.change(screen.getByLabelText('Work email'), { target: { value: 'locked@corp.local' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with email' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Account temporarily locked/i);
    });

    // 4. no_permission (HTTP 403 from /api/v1/auth/sso/discover)
    fireEvent.change(screen.getByLabelText('Work email'), { target: { value: 'denied@corp.local' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with email' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Access denied/i);
    });

    // 5. sso_failed (HTTP 401 from /api/v1/enterprise/sso/saml/exchange)
    fireEvent.click(screen.getByRole('button', { name: /Advanced/i }));
    fireEvent.click(screen.getByRole('button', { name: /Sign in with SAML/i }));
    fireEvent.change(screen.getByLabelText('SAML Response Base64'), {
      target: { value: 'PHNhbWw+YmFkPC9zYW1sPg==' },
    });
    const samlForm = screen.getByLabelText('SAML Response Base64').closest('form');
    fireEvent.submit(samlForm!);
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Single sign-on could not complete/i);
    });
  });

  it('persists non-secret Remember this device email preference and never writes bearer tokens to localStorage (U3-07)', () => {
    const store = createAppStore();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/login']}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/metrics" element={<div data-testid="metrics-landing">Metrics</div>} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );

    const rememberCheckbox = screen.getByLabelText('Remember this device');
    const describedById = rememberCheckbox.getAttribute('aria-describedby');
    expect(describedById).toBeTruthy();
    const tooltipNote = screen.getByRole('note');
    expect(tooltipNote).toHaveAttribute('id', describedById!);
    expect(tooltipNote).toHaveTextContent(/access token is never saved to browser storage/i);

    fireEvent.change(screen.getByLabelText('Work email'), {
      target: { value: 'ops.lead@corp.local' },
    });
    fireEvent.click(rememberCheckbox);

    expect(window.localStorage.getItem('zenvora.rememberDevice')).toBe('true');
    expect(window.localStorage.getItem('zenvora.rememberedEmail')).toBe('ops.lead@corp.local');

    fireEvent.click(screen.getByRole('button', { name: /Advanced/i }));
    const tokenInput = screen.getByLabelText('Bearer Token');
    fireEvent.change(tokenInput, { target: { value: 'hb_super_secret_token_999' } });
    fireEvent.submit(tokenInput.closest('form')!);

    expect(store.getState().auth.token).toBe('hb_super_secret_token_999');
    expect(window.localStorage.getItem('zenvora.token')).toBeNull();
    expect(JSON.stringify(window.localStorage)).not.toContain('hb_super_secret_token_999');
  });

  it('IdleTimeoutModal supports Stay signed in, Sign out, and sensitive-action re-auth (U3-07)', async () => {
    const store = createAppStore();
    const onStaySignedIn = vi.fn();
    const onSignOut = vi.fn();
    const onReauthSuccess = vi.fn();

    const { rerender } = render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/home']}>
          <Routes>
            <Route
              path="/home"
              element={
                <IdleTimeoutModal
                  open={true}
                  mode="idle"
                  remainingSeconds={45}
                  onStaySignedIn={onStaySignedIn}
                  onSignOut={onSignOut}
                />
              }
            />
            <Route path="/login" element={<div data-testid="login-redirect">Login</div>} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );

    expect(screen.getByText(/45 seconds/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
    expect(onStaySignedIn).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(store.getState().auth.token).toBe('');
    expect(store.getState().auth.sessionExpiredReason).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId('login-redirect')).toBeInTheDocument();
    });

    // Re-auth mode
    store.dispatch(setReauthRequired(true));
    rerender(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/home']}>
          <IdleTimeoutModal open={true} mode="reauth" onReauthSuccess={onReauthSuccess} />
        </MemoryRouter>
      </Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Verify and continue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Enter your API token/i);

    fireEvent.change(screen.getByLabelText('API token'), {
      target: { value: 'hb_reauth_verified_123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify and continue' }));

    expect(onReauthSuccess).toHaveBeenCalledTimes(1);
    expect(store.getState().auth.reauthRequired).toBe(false);
  });

  it('InvitePage accepts valid invite and handles missing, expired, and used errors (U3-08)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/auth/invites/accept' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as { token?: string; display_name?: string };
        if (body.token === 'tok-expired') {
          return jsonResponse({ detail: 'Invite token expired' }, 410);
        }
        if (body.token === 'tok-used') {
          return jsonResponse({ detail: 'Invite token already used' }, 400);
        }
        return jsonResponse({
          token: 'hb_invite_session_token_abc',
          role: 'operator',
          email: 'invited@corp.local',
          tenant_id: 'prod-eu',
          display_name: body.display_name,
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. Missing token
    const storeMissing = createAppStore();
    const { unmount } = render(
      <Provider store={storeMissing}>
        <MemoryRouter initialEntries={['/invite']}>
          <InvitePage />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/Invalid invitation link/i);
    unmount();

    // 2. Expired invite (HTTP 410)
    const storeExpired = createAppStore();
    const expiredView = render(
      <Provider store={storeExpired}>
        <MemoryRouter initialEntries={['/invite?token=tok-expired&role=viewer']}>
          <InvitePage />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByText('viewer')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Alex Morgan' } });
    fireEvent.click(screen.getByRole('button', { name: /Accept invitation & sign in/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Invitation expired/i);
    });
    expiredView.unmount();

    // 3. Used invite
    const storeUsed = createAppStore();
    const usedView = render(
      <Provider store={storeUsed}>
        <MemoryRouter initialEntries={['/invite?token=tok-used&role=operator']}>
          <InvitePage />
        </MemoryRouter>
      </Provider>,
    );
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Alex Morgan' } });
    fireEvent.click(screen.getByRole('button', { name: /Accept invitation & sign in/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Invitation already used/i);
    });
    usedView.unmount();

    // 4. Valid invite acceptance
    const storeValid = createAppStore();
    render(
      <Provider store={storeValid}>
        <MemoryRouter initialEntries={['/invite?token=tok-valid&role=operator&workspace=prod-eu']}>
          <Routes>
            <Route path="/invite" element={<InvitePage />} />
            <Route path="/home" element={<div data-testid="home-landing">Home</div>} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByText('operator')).toBeInTheDocument();
    expect(screen.getByText('prod-eu')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Alex Morgan' } });
    fireEvent.click(screen.getByRole('button', { name: /Accept invitation & sign in/i }));

    await waitFor(() => {
      expect(screen.getByTestId('home-landing')).toBeInTheDocument();
    });
    expect(storeValid.getState().auth.token).toBe('hb_invite_session_token_abc');
    expect(storeValid.getState().auth.role).toBe('operator');
    expect(storeValid.getState().auth.userLabel).toBe('Alex Morgan');
    expect(storeValid.getState().uiShell.activeTenantId).toBe('prod-eu');
    expect(JSON.stringify(window.localStorage)).not.toContain('hb_invite_session_token_abc');
  });

  it('AppShell profile menu displays workspace, language, timezone, personal API tokens, theme toggle, and sign out (U3-09)', async () => {
    const store = createAppStore();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/home']}>
          <AppShell />
        </MemoryRouter>
      </Provider>,
    );

    const trigger = screen.getByRole('button', { name: /Workspace authentication menu/i });
    fireEvent.click(trigger);

    expect(screen.getByText(/Workspace:/i)).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Profile' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Language: English \(en\)/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Time zone:/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Personal API tokens' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Switch to light theme' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByTestId('app-shell')).toBeInTheDocument();
    });
  });
});
