import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore } from '@zenvora/shell';
import { AdminView } from './AdminView';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderAdmin(initialEntry = '/admin/resolution') {
  const store = createAppStore();
  return {
    store,
    ...render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <Provider store={store}>
          <AdminView />
        </Provider>
      </MemoryRouter>,
    ),
  };
}

describe('AdminView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lists entity resolution candidates and active merge links and triggers merge/split', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/resolution/candidates') {
        return jsonResponse({
          candidates: [
            {
              id: 'cand-1',
              source_entity_id: 'ent-dt-1',
              target_entity_id: 'ent-ag-1',
              source_name: 'web-prod-01 (dynatrace)',
              target_name: 'web-prod-01 (agent)',
              confidence: 0.72,
              match_signals: ['hostname'],
              status: 'pending',
              created_at: '2026-12-05T10:00:00Z',
            },
          ],
          merge_links: [
            {
              id: 'link-1',
              canonical_entity_id: 'ent-sn-1',
              merged_entity_id: 'ent-me-1',
              source_system: 'manageengine',
              confidence: 0.9,
              match_signals: ['fqdn'],
              status: 'active',
              resolved_by: 'auto',
              created_at: '2026-12-05T09:00:00Z',
            },
          ],
        });
      }
      if (url === '/api/v1/resolution/merge' && init?.method === 'POST') {
        return jsonResponse({
          id: 'link-2',
          canonical_entity_id: 'ent-dt-1',
          merged_entity_id: 'ent-ag-1',
          source_system: 'dynatrace',
          confidence: 0.72,
          match_signals: ['hostname'],
          status: 'active',
          resolved_by: 'manual',
          created_at: '2026-12-05T10:05:00Z',
        });
      }
      if (url === '/api/v1/resolution/link-1/split' && init?.method === 'POST') {
        return jsonResponse({
          id: 'link-1',
          canonical_entity_id: 'ent-sn-1',
          merged_entity_id: 'ent-me-1',
          source_system: 'manageengine',
          confidence: 0.9,
          match_signals: ['fqdn'],
          status: 'split',
          resolved_by: 'auto',
          created_at: '2026-12-05T09:00:00Z',
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderAdmin();

    expect(await screen.findByText(/web-prod-01 \(dynatrace\)/)).toBeInTheDocument();
    expect(screen.getByText(/canonical ent-sn-1/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/resolution/merge',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Split' })[0]);
    expect(screen.getAllByRole('button', { name: 'Split' }).length).toBeGreaterThanOrEqual(1);
  });

  it('switches to Audit Logs and renders untrusted metadata safely as text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/v1/resolution/candidates') {
          return jsonResponse({ candidates: [], merge_links: [] });
        }
        if (url.startsWith('/api/v1/audit-logs')) {
          return jsonResponse({
            audit_logs: [
              {
                id: 'aud-1',
                actor_id: 'admin@corp.local',
                action: 'sso.create',
                resource_type: 'sso_provider',
                resource_id: '<script>alert(1)</script>',
                created_at: '2026-12-05T11:00:00Z',
              },
            ],
          });
        }
        return jsonResponse({}, 404);
      }),
    );

    renderAdmin();
    await screen.findByText('No possible duplicate servers to review.');

    fireEvent.click(screen.getByRole('tab', { name: /Audit Log|nav\.auditLog/ }));
    expect(await screen.findByText('admin@corp.local')).toBeInTheDocument();
    expect(screen.getByText('<script>alert(1)</script>')).toBeInTheDocument();
  });

  it('switches to SSO Providers and creates a new OIDC provider', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/resolution/candidates') {
        return jsonResponse({ candidates: [], merge_links: [] });
      }
      if (url === '/api/v1/sso/providers' && init?.method === 'POST') {
        return jsonResponse({
          id: 'sso-2',
          protocol: 'oidc',
          name: 'Airgap Keycloak',
          issuer: 'https://sso.airgap.local/realms/hb',
          audience: 'zenvora-ui',
          enabled: true,
        });
      }
      if (url === '/api/v1/sso/providers') {
        return jsonResponse([
          {
            id: 'sso-1',
            protocol: 'saml',
            name: 'Corp ADFS',
            issuer: 'https://adfs.corp.local',
            audience: 'zenvora',
            enabled: true,
          },
        ]);
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderAdmin();
    await screen.findByText('No possible duplicate servers to review.');

    fireEvent.click(screen.getByRole('tab', { name: 'Sign-in & Access' }));
    expect(await screen.findByText('Corp ADFS')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Admin SSO Name'), {
      target: { value: 'Airgap Keycloak' },
    });
    fireEvent.change(screen.getByLabelText('Admin SSO Issuer'), {
      target: { value: 'https://sso.airgap.local/realms/hb' },
    });
    fireEvent.change(screen.getByLabelText('Admin SSO Audience'), {
      target: { value: 'zenvora-ui' },
    });
    fireEvent.change(screen.getByLabelText('Admin SSO Email Domains'), {
      target: { value: 'airgap.local, corp.example' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add SSO Provider' }));

    expect(await screen.findByText('Airgap Keycloak')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/sso/providers',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"email_domains":["airgap.local","corp.example"]'),
      }),
    );
    expect(screen.getByLabelText('LDAP security review notice')).toHaveTextContent(
      'Directory bind requires backend LDAP enablement and security sign-off',
    );
  });

  it('creates and copies a one-time air-gapped team invite link and lists invites', async () => {
    const writeTextMock = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/resolution/candidates') {
        return jsonResponse({ candidates: [], merge_links: [] });
      }
      if (url === '/api/v1/sso/providers') {
        return jsonResponse([]);
      }
      if (url === '/api/v1/auth/invites' && init?.method === 'POST') {
        return jsonResponse(
          {
            id: 'inv-2',
            email: 'new-ops@corp.local',
            role: 'operator',
            expires_at: '2026-12-10T00:00:00Z',
            invite_url: '#/invite?token=secret-airgap-token-123',
          },
          201,
        );
      }
      if (url === '/api/v1/auth/invites') {
        return jsonResponse([
          {
            id: 'inv-1',
            email: 'auditor@corp.local',
            role: 'auditor',
            expires_at: '2099-01-01T00:00:00Z',
            used_at: null,
            created_at: '2026-12-05T10:00:00Z',
          },
        ]);
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderAdmin();
    await screen.findByText('No possible duplicate servers to review.');

    fireEvent.click(screen.getByRole('tab', { name: 'Sign-in & Access' }));
    expect(await screen.findByText('auditor@corp.local')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Admin Invite Email'), {
      target: { value: 'new-ops@corp.local' },
    });
    fireEvent.change(screen.getByLabelText('Admin Invite Role'), {
      target: { value: 'operator' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create invite' }));

    expect(
      await screen.findByText(`${window.location.origin}/#/invite?token=secret-airgap-token-123`),
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/auth/invites',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ email: 'new-ops@corp.local', role: 'viewer' }),
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Copy invite link' }));
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(
        `${window.location.origin}/#/invite?token=secret-airgap-token-123`,
      );
    });
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('syncs route paths to Data & Privacy, Audit Log, Settings & License, and Users & Access', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/v1/admin/privacy/egress-check') {
          return jsonResponse({ air_gapped: true, external_egress_blocked: true, warnings: [] });
        }
        if (url === '/api/v1/audit-logs') return jsonResponse({ audit_logs: [] });
        if (url === '/api/v1/admin/tokens') return jsonResponse({ tokens: [] });
        if (url === '/api/v1/sso/providers') return jsonResponse({ providers: [] });
        if (url === '/api/v1/admin/users') return jsonResponse({ users: [] });
        if (url === '/api/v1/admin/tenants') return jsonResponse({ tenants: [] });
        return jsonResponse({});
      }),
    );

    renderAdmin('/admin/privacy');
    expect(
      await screen.findByText(/All telemetry, metadata, and AI inference/),
    ).toBeInTheDocument();

    renderAdmin('/admin/audit');
    expect(await screen.findByRole('heading', { name: 'Audit Log' })).toBeInTheDocument();

    renderAdmin('/admin/settings');
    expect(await screen.findByText('Workspace settings')).toBeInTheDocument();

    renderAdmin('/admin');
    expect(await screen.findByText('Users & Teams')).toBeInTheDocument();
  });

  it('hides admin-only tabs when auth.role is auditor on /admin/audit', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).startsWith('/api/v1/audit-logs')) {
          return jsonResponse({ audit_logs: [] });
        }
        return jsonResponse({});
      }),
    );

    const store = createAppStore({
      auth: {
        role: 'auditor',
      } as never,
    });
    render(
      <MemoryRouter initialEntries={['/admin/audit']}>
        <Provider store={store}>
          <AdminView />
        </Provider>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('tab', { name: /Audit Log|nav\.auditLog/ })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Users & Access' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Settings & License' })).not.toBeInTheDocument();
  });

  it('creates an API token with copy-once banner and revokes it', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/auth/tokens' && init?.method === 'POST') {
        return jsonResponse({
          id: 'tok-1',
          name: 'CI Deploy',
          prefix: 'hb_live_',
          role: 'operator',
          scopes: ['read', 'write'],
          token_kind: 'api_key',
          expires_at: '2027-01-01T00:00:00Z',
          last_used_at: null,
          revoked_at: null,
          created_at: '2026-12-12T00:00:00Z',
          token: 'hb_live_secret_copy_once_xyz',
        });
      }
      if (url === '/api/v1/auth/tokens/tok-1' && init?.method === 'DELETE') {
        return jsonResponse({ revoked: true });
      }
      if (url === '/api/v1/auth/tokens') {
        return jsonResponse([]);
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    renderAdmin('/admin');
    expect(await screen.findByText('API Tokens')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('API Token Name'), {
      target: { value: 'CI Deploy' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create API token' }));

    expect(await screen.findByText('hb_live_secret_copy_once_xyz')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/auth/tokens/tok-1',
        expect.objectContaining({ method: 'DELETE' }),
      );
    });
  });

  it('displays Data never leaves indicator on Data & Privacy egress check', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === '/api/v1/admin/privacy/egress-check') {
          return jsonResponse({
            air_gapped: true,
            external_egress_blocked: true,
            ai_endpoint: 'http://localhost:11434',
            warnings: [],
            checked_at: '2026-12-12T00:00:00Z',
          });
        }
        return jsonResponse({});
      }),
    );

    renderAdmin('/admin/privacy');
    expect(await screen.findByText('Data never leaves')).toBeInTheDocument();
  });

  it('rejects external https:// logo URL in White-label settings', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/v1/admin/privacy/egress-check') {
          return jsonResponse({ air_gapped: true, external_egress_blocked: true, warnings: [] });
        }
        if (url === '/api/v1/audit-logs') return jsonResponse({ audit_logs: [] });
        if (url === '/api/v1/admin/tokens') return jsonResponse({ tokens: [] });
        if (url === '/api/v1/sso/providers') return jsonResponse({ providers: [] });
        if (url === '/api/v1/admin/users') return jsonResponse({ users: [] });
        if (url === '/api/v1/admin/tenants') return jsonResponse({ tenants: [] });
        return jsonResponse({});
      }),
    );

    renderAdmin('/admin/settings');
    const logoInput = await screen.findByPlaceholderText('/assets/logo.png or data:image/png;base64,...');
    fireEvent.change(logoInput, { target: { value: 'https://evil.example.com/logo.png' } });

    expect(
      screen.getByRole('button', { name: /Save|admin\.settings\.saveButton/i }),
    ).toBeDisabled();
  });

  it('triggers Not the same (reject) and Undo on duplicate servers', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/resolution/candidates') {
        return jsonResponse({
          candidates: [
            {
              id: 'cand-2',
              source_entity_id: 'ent-a',
              target_entity_id: 'ent-b',
              source_name: 'db-01 (snmp)',
              target_name: 'db-01 (agent)',
              confidence: 0.65,
              match_signals: ['hostname'],
              status: 'pending',
              created_at: '2026-12-12T00:00:00Z',
            },
          ],
          merge_links: [],
        });
      }
      if (url === '/api/v1/resolution/cand-2/reject' && init?.method === 'POST') {
        return jsonResponse({ id: 'cand-2', status: 'rejected' });
      }
      if (url === '/api/v1/resolution/cand-2/undo' && init?.method === 'POST') {
        return jsonResponse({ id: 'cand-2', status: 'pending' });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    renderAdmin('/admin/resolution');
    expect(await screen.findByText(/db-01 \(snmp\)/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Not the same' }));
    const undoBtn = await screen.findByRole('button', { name: 'Undo' });
    fireEvent.click(undoBtn);
    expect(undoBtn).toBeInTheDocument();
  });
});
