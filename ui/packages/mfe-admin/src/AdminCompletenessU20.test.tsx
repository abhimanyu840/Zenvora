import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppStore } from '@zenvora/shell';
import { AdminView } from './AdminView';

function makeAdminStore() {
  return createAppStore({
    auth: {
      token: 'live-admin-token',
      authMethod: 'token',
      userLabel: 'Admin',
      role: 'admin',
      email: 'admin@corp.local',
      signInModalOpen: false,
      sessionExpiredReason: null,
      lastActivityAt: Date.now(),
      reauthRequired: false,
    },
  });
}

describe('Phase 41 Wave 3 Admin Completeness (U20-08, U20-09, U20-10)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('U20-10 & U20-08: renders Usage & Quotas meters and Bulk Config Import dry-run preview', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v1/admin/usage')) {
        return new Response(
          JSON.stringify({
            hosts: { used: 8500, limit: 10000, unit: 'hosts' },
            ingest_gb_per_day: { used: 240, limit: 250, unit: 'GB/day' },
            retention_days: { used: 30, limit: 90, unit: 'days' },
            ai_queries_30d: { used: 100, limit: 5000, unit: 'queries' },
            users: { used: 20, limit: 100, unit: 'users' },
            api_tokens: { used: 19, limit: 20, unit: 'tokens' },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v1/config/import') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            dry_run: true,
            applied: false,
            summary: {
              alert_rules: { create: 2, update: 1, skip: 0 },
              notification_channels: { create: 1, update: 0, skip: 0 },
            },
            warnings: ['notification_channels: requires_secret_binding'],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = makeAdminStore();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/admin/settings']}>
          <AdminView />
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByText('Usage & Quotas')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Hosts' })).toHaveAttribute('aria-valuenow', '8500');
    expect(screen.getByText('85%')).toBeInTheDocument();
    expect(screen.getByText('96%')).toBeInTheDocument();

    const fileInput = screen.getByLabelText('Upload config bundle JSON') as HTMLInputElement;
    const bundleFile = new File(
      [JSON.stringify({ schema_version: '1.0', bundle: { alert_rules: [{ name: 'cpu' }] } })],
      'bundle.json',
      { type: 'application/json' },
    );
    Object.defineProperty(bundleFile, 'text', {
      value: async () => JSON.stringify({ schema_version: '1.0', bundle: { alert_rules: [{ name: 'cpu' }] } }),
    });
    fireEvent.change(fileInput, { target: { files: [bundleFile] } });

    const previewBtn = await screen.findByRole('button', { name: 'Preview Import (Dry Run)' });
    await waitFor(() => expect(previewBtn).not.toBeDisabled());
    fireEvent.click(previewBtn);

    expect(await screen.findByText('notification_channels: requires_secret_binding')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply Import' })).toBeInTheDocument();
  });

  it('U20-09: displays email_delivery_status badge and copies full invite URL', async () => {
    const writeTextMock = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v1/auth/invites') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            id: 'inv-1',
            email: 'airgap@corp.local',
            role: 'operator',
            expires_at: '2026-12-20T00:00:00Z',
            invite_url: '/#/invite?token=airgap-tok',
            email_delivery_status: 'not_configured_airgapped',
          }),
          { status: 201 },
        );
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = makeAdminStore();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/admin/users']}>
          <AdminView />
        </MemoryRouter>
      </Provider>,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Sign-in & Access' }));
    const emailInput = await screen.findByLabelText('Admin Invite Email');
    fireEvent.change(emailInput, { target: { value: 'airgap@corp.local' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create invite' }));

    expect(await screen.findByText('Air-gapped: copy link manually')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }));
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(`${window.location.origin}/#/invite?token=airgap-tok`);
    });
  });
});
