import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, setDataMode } from '@zenvora/shell';
import { AddServerWizard } from './components/AddServerWizard';
import { RemoteMonitorWizard } from './components/RemoteMonitorWizard';
import { ConnectionsHubView } from './ConnectionsHubView';
import { setConnectors, setEnrolledAgents, setSources } from './connectionsSlice';
import { AgentOnboardingTab } from './tabs/AgentOnboardingTab';
import { ConnectorsTab } from './tabs/ConnectorsTab';
import { DatabasesTab } from './tabs/DatabasesTab';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Phase 23 Plan 23-03 — Wizards, Empty States & In-Context Help', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    window.location.hash = '';
  });

  it('AddServerWizard generates 15-min ephemeral token, copies command, polls /api/v1/hosts for arrival, and includes troubleshooting', async () => {
    const store = createAppStore();
    store.dispatch(setDataMode('live'));

    let hostsCallCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/connections/agents/enrollment-tokens' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        expect(body).toEqual({ os_target: 'linux_arm64', ttl_seconds: 900 });
        return jsonResponse({
          id: 'tok-wiz-1',
          token_id: 'tok-wiz-1',
          token: 'hb_enroll_ephemeral_secret_123',
          os_target: 'linux_arm64',
          ttl_seconds: 900,
          created_at: '2026-12-06T00:00:00Z',
          expires_at: '2026-12-06T00:15:00Z',
          install_commands: {
            linux_arm64: 'curl -fsSL https://gw.internal/arm64.sh | sudo sh -s -- --enroll-token "hb_enroll_ephemeral_secret_123"',
          },
        });
      }
      if (url.startsWith('/api/v1/hosts')) {
        hostsCallCount += 1;
        if (hostsCallCount === 1) {
          return jsonResponse({ hosts: [{ host_id: 'existing-host-1' }] });
        }
        return jsonResponse({
          hosts: [{ host_id: 'existing-host-1' }, { host_id: 'new-arm64-node-01' }],
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const writeTextMock = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    const onEnrolled = vi.fn();
    const onClose = vi.fn();

    render(
      <Provider store={store}>
        <AddServerWizard open={true} onClose={onClose} onEnrolled={onEnrolled} />
      </Provider>,
    );

    fireEvent.click(screen.getByLabelText(/Linux \(ARM64\)/i));
    fireEvent.click(screen.getByRole('button', { name: 'Generate install command' }));

    expect(
      await screen.findByText(/hb_enroll_ephemeral_secret_123/),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Copy command' }));
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(
        expect.stringContaining('hb_enroll_ephemeral_secret_123'),
      );
    });

    // Verify token is never persisted to localStorage
    expect(JSON.stringify(window.localStorage)).not.toContain('hb_enroll_ephemeral_secret_123');

    // Troubleshooting panel covers :9443, DNS, TLS
    const troubleshootingBtn = screen.getByRole('button', { name: 'Troubleshooting' });
    expect(troubleshootingBtn).toBeInTheDocument();
    fireEvent.click(troubleshootingBtn);
    expect(screen.getByText(/9443/)).toBeInTheDocument();

    // Advance to Step 3 and verify host arrival detection
    fireEvent.click(screen.getByRole('button', { name: 'Next: Wait for first data' }));
    expect(await screen.findByText(/Server checked in: new-arm64-node-01/)).toBeInTheDocument();
    expect(onEnrolled).toHaveBeenCalledWith('new-arm64-node-01');
  });

  it('AddServerWizard lets users skip install command when the agent is already installed', async () => {
    const store = createAppStore();
    store.dispatch(setDataMode('live'));

    let hostsCallCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/v1/hosts')) {
        hostsCallCount += 1;
        if (hostsCallCount === 1) {
          return jsonResponse({ hosts: [{ host_id: 'existing-srv-01' }] });
        }
        return jsonResponse({
          hosts: [{ host_id: 'existing-srv-01' }, { host_id: 'preinstalled-srv-02' }],
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const onEnrolled = vi.fn();
    render(
      <Provider store={store}>
        <AddServerWizard open={true} onClose={vi.fn()} onEnrolled={onEnrolled} />
      </Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'I already installed the agent' }));

    // Should never request an enrollment token
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes('enrollment-tokens')),
    ).toBe(false);

    // Jumps straight to Step 3 and detects newly reporting host
    expect(await screen.findByText(/Server checked in: preinstalled-srv-02/)).toBeInTheDocument();
    expect(onEnrolled).toHaveBeenCalledWith('preinstalled-srv-02');
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
  });

  it('RemoteMonitorWizard supports 5 types, enforces SecretRefField, tests connection, and saves connector', async () => {
    const store = createAppStore();
    store.dispatch(setDataMode('live'));

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/connections/connectors/test' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        expect(body).toEqual({
          kind: 'winrm',
          base_url: 'https://win-app-01.corp.internal:5986',
          secret_ref: 'prod/winrm-cred',
          allow_private: true,
        });
        return jsonResponse({
          status: 'healthy',
          latency_ms: 14,
          checked_at: '2026-12-06T00:00:00Z',
          resolved_ip: '10.0.1.22',
          error: null,
        });
      }
      if (url === '/api/v1/connections/connectors' && init?.method === 'POST') {
        return jsonResponse({
          id: 'conn-winrm-1',
          tenant_id: 'default',
          kind: 'winrm',
          name: 'WinRM App 01',
          base_url: 'https://win-app-01.corp.internal:5986',
          secret_ref: 'prod/winrm-cred',
          has_secret: true,
          allow_private: true,
          enabled: true,
          last_sync_at: null,
          last_status: 'healthy',
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const onSaved = vi.fn();
    const onClose = vi.fn();

    render(
      <Provider store={store}>
        <RemoteMonitorWizard open={true} onClose={onClose} onSaved={onSaved} />
      </Provider>,
    );

    expect(screen.getByLabelText(/SNMP device/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Windows via WinRM/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Linux via SSH/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/REST \/ Redfish/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Cloud account/i)).toBeInTheDocument();

    // Step 1: Choose
    fireEvent.click(screen.getByLabelText(/Windows via WinRM/i));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    // Step 2: Enter details
    fireEvent.change(screen.getByLabelText('Remote Monitor Name'), {
      target: { value: 'WinRM App 01' },
    });
    fireEvent.change(screen.getByLabelText('Remote Monitor Endpoint URL'), {
      target: { value: 'https://win-app-01.corp.internal:5986' },
    });
    fireEvent.click(screen.getByLabelText('Allow private/RFC1918 network targets'));

    // Select Vault secret ref
    fireEvent.click(screen.getByLabelText('Secret Pointer Type'));
    fireEvent.click(screen.getByRole('option', { name: /Secret Store Key/i }));
    fireEvent.change(screen.getByLabelText('Secret Ref'), {
      target: { value: 'Bearer raw-inline-secret' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Continue to test' }));
    expect(screen.getAllByText(/secret_ref must/i).length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText('Secret Ref'), {
      target: { value: 'prod/winrm-cred' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Continue to test' }));

    // Step 3: Test connection -> Step 4: Data found -> Step 5: Schedule & scope
    // First verify Save is disabled on Step 5 until test succeeds or override is checked
    fireEvent.click(screen.getByRole('button', { name: 'Continue to data preview' }));
    expect(await screen.findByText(/Discovered telemetry & entities for Windows via WinRM/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continue to schedule' }));

    const saveBtnDisabled = screen.getByRole('button', { name: 'Save' });
    expect(saveBtnDisabled).toBeDisabled();

    // Override checkbox enables Save, unchecking disables it again
    const overrideCheckbox = screen.getByLabelText(
      'Save without passing connection test (records override in audit log)',
    );
    fireEvent.click(overrideCheckbox);
    expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled();
    fireEvent.click(overrideCheckbox);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

    // Go back to Step 3 and run a passing connection test
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText(/Connection succeeded \(14 ms\)/)).toBeInTheDocument();

    // Advance through Step 4 -> Step 5 -> Save with poll_interval_sec
    fireEvent.click(screen.getByRole('button', { name: 'Continue to data preview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to schedule' }));
    fireEvent.click(screen.getByLabelText('Poll Interval'));
    fireEvent.click(screen.getByRole('option', { name: /Every 5 minutes \(300s\)/i }));

    const saveBtn = screen.getByRole('button', { name: 'Save' });
    expect(saveBtn).not.toBeDisabled();
    fireEvent.click(saveBtn);
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    const postCall = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url) === '/api/v1/connections/connectors' && init?.method === 'POST',
    );
    expect(postCall).toBeDefined();
    expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({
      kind: 'winrm',
      name: 'WinRM App 01',
      base_url: 'https://win-app-01.corp.internal:5986',
      secret_ref: 'prod/winrm-cred',
      allow_private: true,
      enabled: true,
      poll_interval_sec: 300,
      override_untested: false,
    });
  });

  it('ConnectionsHubView wires ? help drawer, wizard deep-links, and contextual empty states across tabs', async () => {
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));
    window.location.hash = '#/integrations?wizard=add-server';

    const { unmount } = render(
      <Provider store={store}>
        <ConnectionsHubView />
      </Provider>,
    );

    // Deep link opens AddServerWizard automatically
    expect(await screen.findByRole('dialog', { name: 'Add a server' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // '?' in-context help opens 'connections' topic
    const helpBtn = screen.getByRole('button', { name: /quick help|help|what is this/i });
    fireEvent.click(helpBtn);
    expect(store.getState().uiShell.helpDrawerTopic).toBe('connections');
    unmount();

    // Contextual empty states in DatabasesTab, ConnectorsTab, AgentOnboardingTab
    act(() => {
      store.dispatch(setSources([]));
      store.dispatch(setConnectors([]));
      store.dispatch(setEnrolledAgents([]));
    });

    const onNotify = vi.fn();
    render(
      <Provider store={store}>
        <DatabasesTab onNotify={onNotify} />
        <ConnectorsTab onNotify={onNotify} />
        <AgentOnboardingTab onNotify={onNotify} />
      </Provider>,
    );

    expect(screen.getByText('No databases or storage sources configured')).toBeInTheDocument();
    expect(screen.getByText('No external tools or remote collectors yet')).toBeInTheDocument();
    expect(screen.getByText('No servers connected yet')).toBeInTheDocument();
  });
});
