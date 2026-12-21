import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { apiFetch, setApiTenantId } from '../api/client';
import { createAppStore } from '../store/store';
import {
  fetchNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  resetNotifications,
  setNotificationCategoryFilter,
} from '../store/notificationsSlice';
import { hydrateUserPreferences, setPreferencesModalOpen } from '../store/uiShellSlice';
import { UserPreferencesModal } from './UserPreferencesModal';

describe('Phase 41 Wave 2 Shell Completeness (U20-01, U20-02, U20-06)', () => {
  beforeEach(() => {
    setApiTenantId(null);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('U20-01: notificationsSlice tracks unread count, category filters, mark-read, and mark-all-read', async () => {
    const store = createAppStore();
    await store.dispatch(fetchNotifications({ token: 'tok', dataMode: 'demo' }));

    expect(store.getState().notifications?.unreadCount).toBe(2);
    expect(store.getState().notifications?.items.length).toBe(4);

    store.dispatch(setNotificationCategoryFilter('problem'));
    expect(store.getState().notifications?.categoryFilter).toBe('problem');

    await store.dispatch(
      markNotificationRead({ id: 'demo-notif-1', token: 'tok', dataMode: 'demo' }),
    );
    expect(store.getState().notifications?.unreadCount).toBe(1);

    await store.dispatch(markAllNotificationsRead({ token: 'tok', dataMode: 'demo' }));
    expect(store.getState().notifications?.unreadCount).toBe(0);

    store.dispatch(resetNotifications());
    expect(store.getState().notifications?.items.length).toBe(0);
  });

  it('U20-02: UserPreferencesModal renders landing page, theme, density, timezone, language, and notification rules and saves to /api/v1/users/me/preferences', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v1/users/me/preferences') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify({ defaultLandingPage: '/home' }), { status: 200 });
      }
      if (url.includes('/api/v1/users/me/preferences') && init?.method === 'PUT') {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = createAppStore({
      auth: {
        token: 'live-token',
        authMethod: 'token',
        userLabel: 'Admin',
        role: 'admin',
        email: 'admin@example.com',
        signInModalOpen: false,
        sessionExpiredReason: null,
        lastActivityAt: Date.now(),
        reauthRequired: false,
      },
    });
    store.dispatch(setPreferencesModalOpen(true));
    const dispatchSpy = vi.spyOn(store, 'dispatch');

    render(
      <Provider store={store}>
        <MemoryRouter>
          <UserPreferencesModal />
        </MemoryRouter>
      </Provider>,
    );

    expect(screen.getByText('User Preferences')).toBeTruthy();
    await waitFor(() => {
      expect(dispatchSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: hydrateUserPreferences.type }),
      );
    });
    const landingTrigger = screen.getByRole('combobox', { name: 'Default Landing Page' });
    fireEvent.click(landingTrigger);
    fireEvent.click(screen.getByRole('option', { name: 'Problems' }));
    expect(landingTrigger.textContent).toContain('Problems');

    fireEvent.click(screen.getByText('Appearance'));
    expect(screen.getByLabelText('Theme')).toBeTruthy();
    expect(screen.getByLabelText('UI Density')).toBeTruthy();

    fireEvent.click(screen.getByText('Notifications'));
    expect(screen.getByText('Problem alerts')).toBeTruthy();

    fireEvent.click(screen.getByText('Save preferences'));

    await waitFor(() => {
      expect(store.getState().uiShell.defaultLandingPage).toBe('/problems');
      expect(store.getState().uiShell.preferencesModalOpen).toBe(false);
    });

    const putCall = fetchMock.mock.calls.find(
      ([url, init]) => String(url).includes('/api/v1/users/me/preferences') && init?.method === 'PUT',
    );
    expect(putCall).toBeTruthy();
    const putBody = JSON.parse(String((putCall?.[1] as RequestInit).body)) as Record<string, unknown>;
    expect(putBody.defaultLandingPage).toBe('/problems');
  });

  it('U20-06: setApiTenantId attaches X-Tenant-ID header to apiFetch requests', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    setApiTenantId('acme-prod');
    await apiFetch('/api/v1/workspaces', 'tok-123');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = init.headers as Headers;
    expect(headers.get('X-Tenant-ID')).toBe('acme-prod');
  });
});
