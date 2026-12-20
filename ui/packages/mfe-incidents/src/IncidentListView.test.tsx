import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, setDataMode } from '@zenvora/shell';
import { IncidentListView } from './IncidentListView';

describe('IncidentListView U9 DataTable, Honest KPIs, Noise Reduction & Sandbox Empty State', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('renders honest KPIs without fake sparklines, DataTable with 8 columns, and noise reduction banner in demo mode', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const store = createAppStore();
    store.dispatch(setDataMode('demo'));

    const { container } = render(
      <Provider store={store}>
        <IncidentListView />
      </Provider>,
    );

    expect(screen.getByRole('region', { name: 'Open' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Critical' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Acknowledged' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Resolved (24h)' })).toBeInTheDocument();

    // Zero fake sparklines (Sparkline renders svg[aria-hidden="true"] or role="img")
    expect(container.querySelectorAll('svg polyline, svg path[data-sparkline]')).toHaveLength(0);

    // Real MTTR from resolved demo problem (14m)
    expect(screen.getByText('MTTR 14m')).toBeInTheDocument();

    // Noise reduction proof banner
    expect(screen.getByText(/23 alerts grouped into 3 problems \(87% fewer notifications\)/)).toBeInTheDocument();

    // DataTable with all 8 problem column headers
    for (const header of [
      'Problem',
      'Severity',
      'Status',
      'Affected items',
      'Started',
      'Duration',
      'Alerts grouped',
      'Owner',
    ]) {
      expect(screen.getByRole('columnheader', { name: header })).toBeInTheDocument();
    }

    expect(screen.getAllByText('Checkout API is responding slowly')[0]).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('opens AiEvidenceDrawer inside native <dialog closedby="any"> Drawer with deterministic RCA evidence in demo mode', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const store = createAppStore();
    store.dispatch(setDataMode('demo'));

    render(
      <Provider store={store}>
        <IncidentListView />
      </Provider>,
    );

    const evidenceButtons = screen.getAllByRole('button', { name: 'AI Evidence' });
    fireEvent.click(evidenceButtons[0]);

    const dialog = document.querySelector('dialog') as HTMLDialogElement;
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute('open');
    expect(dialog).toHaveAttribute('closedby', 'any');

    expect(screen.getByText('AI Root Cause Evidence')).toBeInTheDocument();
    expect(screen.getByText(/Likely cause/)).toBeInTheDocument();
    expect(screen.getByText(/How we know/)).toBeInTheDocument();
    expect(screen.getAllByText(/\[ev-topo-1\]/).length).toBeGreaterThan(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('hides Simulate a problem in empty live mode when sandbox_mode is false', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          incidents: [],
          summary: {
            open: 0,
            critical: 0,
            acknowledged: 0,
            resolved_24h: 0,
            mttr_seconds: null,
            alerts_grouped_total: 0,
            problems_total: 0,
            noise_reduction_pct: 0,
            sandbox_mode: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', mockFetch);

    const store = createAppStore();
    store.dispatch(setDataMode('live'));

    render(
      <Provider store={store}>
        <IncidentListView />
      </Provider>,
    );

    await waitFor(() => {
      expect(
        screen.getByText('No problems right now. Everything monitored looks healthy.'),
      ).toBeInTheDocument();
    });

    expect(screen.queryByRole('button', { name: 'Simulate a problem' })).not.toBeInTheDocument();
    expect(screen.queryByText(/alerts grouped into/)).not.toBeInTheDocument();
    expect(screen.queryByText(/MTTR/)).not.toBeInTheDocument();
  });

  it('renders Simulate a problem in empty live mode when sandbox_mode is true and calls POST /api/v1/incidents/simulate', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/v1/incidents/simulate') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            incident: {
              id: 'inc-sim-1',
              title: 'Simulated: Checkout API latency spike',
              severity: 'critical',
              status: 'open',
              host_id: 'sim-web-01',
              is_simulated: true,
              affected_count: 3,
              alerts_grouped: 3,
              created_at: '2026-12-06T00:00:00Z',
            },
            alerts_count: 3,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          incidents: [],
          summary: {
            open: 0,
            critical: 0,
            acknowledged: 0,
            resolved_24h: 0,
            mttr_seconds: null,
            alerts_grouped_total: 0,
            problems_total: 0,
            noise_reduction_pct: 0,
            sandbox_mode: true,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', mockFetch);

    const store = createAppStore();
    store.dispatch(setDataMode('live'));

    render(
      <Provider store={store}>
        <IncidentListView />
      </Provider>,
    );

    const simBtn = await screen.findByRole('button', { name: 'Simulate a problem' });
    fireEvent.click(simBtn);

    await waitFor(() => {
      const simCall = mockFetch.mock.calls.find(
        (call) =>
          String(call[0]).includes('/api/v1/incidents/simulate') &&
          call[1]?.method === 'POST',
      );
      expect(simCall).toBeDefined();
    });
  });

  it('bulk-selects rows and calls POST /api/v1/incidents/bulk-acknowledge', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/v1/incidents/bulk-acknowledge') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ acknowledged_ids: ['inc-live-1'], count: 1 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          incidents: [
            {
              id: 'inc-live-1',
              title: 'Live API Error Budget Burn',
              severity: 'critical',
              status: 'open',
              host_id: 'live-api-01',
              owner: 'sre-oncall',
              affected_count: 2,
              alerts_grouped: 5,
              created_at: '2026-12-06T00:00:00Z',
            },
          ],
          summary: {
            open: 1,
            critical: 1,
            acknowledged: 0,
            resolved_24h: 0,
            mttr_seconds: null,
            alerts_grouped_total: 5,
            problems_total: 1,
            noise_reduction_pct: 80,
            sandbox_mode: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', mockFetch);

    const store = createAppStore();
    store.dispatch(setDataMode('live'));

    render(
      <Provider store={store}>
        <IncidentListView />
      </Provider>,
    );

    await screen.findAllByText('Live API Error Budget Burn');

    const rowCheckbox = screen.getByRole('checkbox', { name: 'Select row' });
    fireEvent.click(rowCheckbox);

    const ackBtn = screen.getByRole('button', { name: 'Acknowledge selected (1)' });
    fireEvent.click(ackBtn);

    await waitFor(() => {
      const bulkCall = mockFetch.mock.calls.find(
        (call) =>
          String(call[0]).includes('/api/v1/incidents/bulk-acknowledge') &&
          call[1]?.method === 'POST',
      );
      expect(bulkCall).toBeDefined();
      expect(String(bulkCall?.[1]?.body)).toContain('inc-live-1');
    });
  });

  it('triggers /api/v1/incidents fetch immediately when switching from demo to live mode', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          incidents: [
            {
              id: 'inc-live-1',
              title: 'Live API Error Budget Burn',
              severity: 'critical',
              status: 'open',
              host_id: 'live-api-01',
              created_at: '2026-12-06T00:00:00Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', mockFetch);

    const store = createAppStore();
    store.dispatch(setDataMode('demo'));

    render(
      <Provider store={store}>
        <IncidentListView />
      </Provider>,
    );

    expect(mockFetch).not.toHaveBeenCalled();

    await act(async () => {
      store.dispatch(setDataMode('live'));
    });

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledTimes(1);
      const url = String((mockFetch.mock.calls[0] as unknown[])[0]);
      expect(url).toContain('/api/v1/incidents');
    });

    await waitFor(() => {
      expect(screen.getAllByText('Live API Error Budget Burn')[0]).toBeInTheDocument();
    });
  });
});
