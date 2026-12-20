import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, setDataMode } from '@zenvora/shell';
import { StorageOnboardingWizard } from './components/StorageOnboardingWizard';
import {
  STORAGE_TEST_ERROR_DIAGNOSTICS,
  type StorageSource,
  type StorageTestErrorClass,
} from './storageSourcesApi';
import { StorageSourcesTab } from './tabs/StorageSourcesTab';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Phase 46 Plan 46-03 — Storage Onboarding Wizard, Discovery Preview, Credential Health & CSV Import', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('walks through vendor selection -> inline site creation -> test connection -> discovery preview & scope selection -> save', async () => {
    const store = createAppStore();
    store.dispatch(setDataMode('live'));

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url === '/api/v1/storage/sources' && method === 'GET') {
        return jsonResponse({ sources: [] });
      }
      if (url === '/api/v1/storage/sites' && method === 'GET') {
        return jsonResponse({ sites: [] });
      }
      if (url === '/api/v1/storage/sites' && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { name: string; region: string };
        return jsonResponse({
          id: 'site-dc-1',
          tenant_id: 'default',
          name: body.name,
          region: body.region,
        });
      }
      if (url === '/api/v1/storage/sources/test' && method === 'POST') {
        return jsonResponse({
          ok: true,
          error_class: 'ok',
          latency_ms: 14.2,
          over_privileged_warning: false,
          discovery_preview: {
            arrays: 2,
            pools: 8,
            ports: 16,
            items: [
              { kind: 'array', id: 'arr-1', name: 'ontap-cluster-01', selected: true },
              { kind: 'pool', id: 'aggr-1', name: 'aggr0_nvme', selected: true },
            ],
          },
        });
      }
      if (url === '/api/v1/storage/sources' && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return jsonResponse({
          id: 'src-storage-1',
          tenant_id: 'default',
          ...body,
          has_secret: true,
          poll_state: 'pending',
          consecutive_auth_failures: 0,
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const onNotify = vi.fn();
    render(
      <Provider store={store}>
        <StorageSourcesTab onNotify={onNotify} />
      </Provider>,
    );

    expect(await screen.findByText('No storage sources configured')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Add storage source' })[0]);

    // Step 1: Select NetApp ONTAP REST & check prerequisites
    fireEvent.click(screen.getByRole('button', { name: 'Select NetApp ONTAP REST' }));
    expect(screen.getByText(/Minimum Read-Only Role: readonly/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Next: Connection & TLS/ }));

    // Step 2: Inline site creation (since GET /sites returned [])
    expect(await screen.findByLabelText('New Site Name')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('New Site Name'), {
      target: { value: 'dc-west-1' },
    });
    fireEvent.change(screen.getByLabelText('New Site Region'), {
      target: { value: 'us-west-2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Site' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/storage/sites',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    fireEvent.change(screen.getByLabelText('Storage Source Name'), {
      target: { value: 'ontap-prod-01' },
    });
    fireEvent.change(screen.getByLabelText('Storage Endpoint URL'), {
      target: { value: 'https://ontap.corp.internal:443' },
    });

    // SecretRefField
    fireEvent.click(screen.getByLabelText('Secret Pointer Type'));
    fireEvent.click(screen.getByRole('option', { name: /Secret Store Key/i }));
    fireEvent.change(screen.getByLabelText('Secret Ref'), {
      target: { value: 'prod/ontap-readonly' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Next: Test & Discover/ }));

    // Step 3: Test connection -> Discovery Preview + scope selection
    fireEvent.click(screen.getByRole('button', { name: 'Test connection (site collector)' }));
    expect(await screen.findByText('Discovery Preview')).toBeInTheDocument();
    expect(screen.getByText('Arrays: 2')).toBeInTheDocument();
    expect(screen.getByText('Pools: 8')).toBeInTheDocument();
    expect(screen.getByText('Ports: 16')).toBeInTheDocument();

    const aggrCheckbox = screen.getByLabelText(/\[pool\] aggr0_nvme/) as HTMLInputElement;
    expect(aggrCheckbox.checked).toBe(true);
    fireEvent.click(aggrCheckbox);
    expect(aggrCheckbox.checked).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /Next: Schedule & Save/ }));

    // Step 4: Save
    fireEvent.click(screen.getByRole('button', { name: 'Save Storage Source' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/storage/sources',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"discovery_scope":["arr-1"]'),
        }),
      );
    });

    expect(await screen.findByText(/is onboarded and scheduled/i)).toBeInTheDocument();
  });

  it('renders distinct diagnostic messages for all 7 test-connection error classes and over_privileged_warning', async () => {
    const store = createAppStore();
    store.dispatch(setDataMode('live'));

    const errorClasses: Array<Exclude<StorageTestErrorClass, 'ok'>> = [
      'dns_error',
      'timeout',
      'tls_trust',
      'bad_credentials',
      'insufficient_permission',
      'unsupported_version',
      'rate_limited',
    ];

    let callIdx = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/storage/sites') {
        return jsonResponse({
          sites: [{ id: 'site-1', tenant_id: 'default', name: 'DC1', region: 'us-east-1' }],
        });
      }
      if (url === '/api/v1/storage/sources/test' && init?.method === 'POST') {
        const currentClass = errorClasses[callIdx++];
        return jsonResponse({
          ok: false,
          error_class: currentClass,
          message: `Probe detail: ${currentClass}`,
          over_privileged_warning: currentClass === 'insufficient_permission',
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <Provider store={store}>
        <StorageOnboardingWizard open onClose={vi.fn()} />
      </Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Next: Connection & TLS/ }));
    await screen.findByLabelText('Site Collector Target');
    fireEvent.change(screen.getByLabelText('Storage Source Name'), {
      target: { value: 'vsp-test' },
    });
    fireEvent.change(screen.getByLabelText('Storage Endpoint URL'), {
      target: { value: 'https://vsp.corp.internal:23451' },
    });
    fireEvent.click(screen.getByLabelText('Secret Pointer Type'));
    fireEvent.click(screen.getByRole('option', { name: /Secret Store Key/i }));
    fireEvent.change(screen.getByLabelText('Secret Ref'), {
      target: { value: 'prod/vsp-ro' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Next: Test & Discover/ }));

    for (const errClass of errorClasses) {
      fireEvent.click(screen.getByRole('button', { name: 'Test connection (site collector)' }));
      const expectedTitle = STORAGE_TEST_ERROR_DIAGNOSTICS[errClass].title;
      expect(await screen.findByText(expectedTitle)).toBeInTheDocument();
      expect(screen.getByText(`Probe detail: ${errClass}`)).toBeInTheDocument();
      if (errClass === 'insufficient_permission') {
        expect(screen.getByText(/Over-privileged account detected/i)).toBeInTheDocument();
      }
    }
  });

  it('requires reason and future expiry for insecure_expiring TLS mode before advancing', async () => {
    const store = createAppStore();
    store.dispatch(setDataMode('live'));

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === '/api/v1/storage/sites') {
          return jsonResponse({
            sites: [{ id: 'site-1', tenant_id: 'default', name: 'DC1', region: 'us-east-1' }],
          });
        }
        return jsonResponse({}, 404);
      }),
    );

    render(
      <Provider store={store}>
        <StorageOnboardingWizard open onClose={vi.fn()} />
      </Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Next: Connection & TLS/ }));
    await screen.findByLabelText('Site Collector Target');

    fireEvent.change(screen.getByLabelText('Storage Source Name'), {
      target: { value: 'lab-array' },
    });
    fireEvent.change(screen.getByLabelText('Storage Endpoint URL'), {
      target: { value: 'https://lab.corp.internal:443' },
    });
    fireEvent.click(screen.getByLabelText('Secret Pointer Type'));
    fireEvent.click(screen.getByRole('option', { name: /Secret Store Key/i }));
    fireEvent.change(screen.getByLabelText('Secret Ref'), {
      target: { value: 'lab/array-ro' },
    });

    fireEvent.click(screen.getByLabelText('TLS Mode'));
    fireEvent.click(screen.getByRole('option', { name: /Insecure \(Expiring Override\)/i }));
    expect(
      screen.getByText(/TLS verification bypass is temporary/i),
    ).toBeInTheDocument();

    // Missing reason blocks advance
    fireEvent.click(screen.getByRole('button', { name: /Next: Test & Discover/ }));
    expect(
      screen.getByText(/TLS insecure reason is required/i),
    ).toBeInTheDocument();

    // Past expiry blocks advance
    fireEvent.change(screen.getByLabelText('TLS Insecure Reason'), {
      target: { value: 'LAB-123 awaiting CA cert' },
    });
    fireEvent.change(screen.getByLabelText('TLS Insecure Expires At'), {
      target: { value: '2020-01-01T00:00:00Z' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Next: Test & Discover/ }));
    expect(
      screen.getByText(/TLS insecure expiry must be a valid future timestamp/i),
    ).toBeInTheDocument();

    // Future expiry allows advance to Step 3
    fireEvent.change(screen.getByLabelText('TLS Insecure Expires At'), {
      target: { value: '2099-01-01T00:00:00Z' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Next: Test & Discover/ }));
    expect(
      screen.getByRole('button', { name: 'Test connection (site collector)' }),
    ).toBeInTheDocument();
  });

  it('displays 3-failure lockout banner in Credential Health panel and triggers rotate + retry with secret_ref only', async () => {
    const store = createAppStore();
    store.dispatch(setDataMode('live'));

    const lockedSource: StorageSource = {
      id: 'src-locked-1',
      tenant_id: 'default',
      site_id: 'site-1',
      pack_id: 'hitachi-configuration-manager',
      source_level: 'manager',
      name: 'Hitachi-CM-Prod',
      endpoint_url: 'https://cm.corp.internal:23451',
      auth_type: 'session_login',
      secret_ref: 'prod/hitachi-cm-old',
      has_secret: true,
      tls_mode: 'insecure_expiring',
      tls_insecure_reason: 'Temporary self-signed',
      tls_insecure_expires_at: '2099-01-01T00:00:00Z',
      allow_private: true,
      inventory_interval_sec: 900,
      capacity_interval_sec: 300,
      perf_interval_sec: 60,
      perf_enabled: false,
      enabled: true,
      poll_state: 'credential_error',
      consecutive_auth_failures: 3,
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/storage/sources/src-locked-1/credentials/rotate' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { secret_ref: string };
        return jsonResponse({
          ...lockedSource,
          secret_ref: body.secret_ref,
          consecutive_auth_failures: 0,
          poll_state: 'pending',
        });
      }
      if (url === '/api/v1/storage/sources/src-locked-1/retry' && init?.method === 'POST') {
        return jsonResponse({
          ...lockedSource,
          secret_ref: 'prod/hitachi-cm-v2',
          consecutive_auth_failures: 0,
          poll_state: 'healthy',
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <Provider store={store}>
        <StorageSourcesTab onNotify={vi.fn()} initialSources={[lockedSource]} />
      </Provider>,
    );

    expect(screen.getByText('TLS Expiring Override')).toBeInTheDocument();
    expect(screen.getByText('Auth failures: 3')).toBeInTheDocument();
    expect(screen.getByText(/Credential lockout active/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Rotate credential' }));
    fireEvent.change(screen.getByLabelText('Rotate Secret Ref'), {
      target: { value: 'prod/hitachi-cm-v2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm credential rotation' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/storage/sources/src-locked-1/credentials/rotate',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ secret_ref: 'prod/hitachi-cm-v2' }),
        }),
      );
    });

    expect(await screen.findByText('Auth failures: 0')).toBeInTheDocument();
    expect(screen.queryByText(/Credential lockout active/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry now' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/storage/sources/src-locked-1/retry',
        expect.objectContaining({ method: 'POST' }),
      );
    });
    expect(await screen.findByText('Healthy')).toBeInTheDocument();
  });

  it('runs Bulk CSV dry-run and renders per-row validation error table', async () => {
    const store = createAppStore();
    store.dispatch(setDataMode('live'));

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/storage/sources' && (!init?.method || init.method === 'GET')) {
        return jsonResponse({ sources: [] });
      }
      if (url === '/api/v1/storage/sources/import-csv' && init?.method === 'POST') {
        return jsonResponse({
          dry_run: true,
          total_rows: 2,
          valid_rows: [],
          errors: [
            { row: 1, field: 'endpoint_url', error: 'URL must not contain embedded user:pass@ credentials' },
            { row: 2, field: 'secret_ref', error: 'secret_ref is required for session_login' },
          ],
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <Provider store={store}>
        <StorageSourcesTab onNotify={vi.fn()} />
      </Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Bulk CSV Import' }));
    fireEvent.change(screen.getByLabelText('Bulk CSV Payload'), {
      target: {
        value:
          'name,site,pack_id,endpoint_url,auth_type,secret_ref\narr1,dc1,netapp-ontap,https://user:pass@arr1,basic,prod/a\narr2,dc1,hitachi-vsp360,https://arr2,session_login,',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Validate CSV (Dry-Run)' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/storage/sources/import-csv',
        expect.objectContaining({
          method: 'POST',
        }),
      );
    });

    expect(await screen.findByText(/Rows scanned: 2 · Valid: 0 · Errors: 2/)).toBeInTheDocument();
    expect(
      screen.getByText('URL must not contain embedded user:pass@ credentials'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('secret_ref is required for session_login'),
    ).toBeInTheDocument();
  });
});
