import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, setAuthSession, setToken } from '@zenvora/shell';
import { TopologyView } from './TopologyView';
import { normalizeEntityCategory } from './topologyIcons';

type TapHandler = (evt: { target: { id: () => string } }) => void;

const tapHandlers = new Map<string, TapHandler>();

const mockCyInstance = {
  on: vi.fn((event: string, selector: string, handler: TapHandler) => {
    tapHandlers.set(`${event}:${selector}`, handler);
  }),
  getElementById: vi.fn(() => ({ select: vi.fn() })),
  style: vi.fn(() => ({
    fromJson: vi.fn(() => ({
      update: vi.fn(),
    })),
  })),
  nodes: vi.fn(() => ({
    forEach: vi.fn(),
    removeClass: vi.fn(),
    addClass: vi.fn(),
  })),
  edges: vi.fn(() => ({
    forEach: vi.fn(),
    removeClass: vi.fn(),
    addClass: vi.fn(),
  })),
  elements: vi.fn(() => ({
    removeClass: vi.fn(),
    not: vi.fn(() => ({
      addClass: vi.fn(),
    })),
  })),
  batch: vi.fn((fn: () => void) => fn()),
  zoom: vi.fn(() => 1),
  fit: vi.fn(),
  layout: vi.fn(() => ({ run: vi.fn() })),
  destroy: vi.fn(),
};

vi.mock('cytoscape', () => ({
  default: vi.fn(() => mockCyInstance),
}));

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const sampleTopology = {
  nodes: [
    {
      id: 'node-1',
      name: 'edge-node-01 <script>alert(1)</script>',
      label: 'edge-node-01 <script>alert(1)</script>',
      entity_type: 'host',
      external_id: 'edge-node-01',
      health: 'critical',
      severity: 'critical',
      incident_count: 2,
      active_incident_count: 2,
      possible_duplicate: true,
      duplicate_count: 1,
      environment: 'production',
      site: 'us-east-1',
      service: 'checkout',
      owner: 'sre-core',
      tags: { tier: 'edge', team: 'platform' },
      attributes: {
        ip_address: '10.0.1.15',
        note: '<img src=x onerror=alert(1)>',
      },
    },
    {
      id: 'node-2',
      name: 'payments-db',
      label: 'payments-db',
      entity_type: 'database',
      external_id: 'svc-payments-db',
      health: 'healthy',
      severity: 'ok',
      incident_count: 0,
      active_incident_count: 0,
      environment: 'staging',
      site: 'us-west-2',
      service: 'payments',
      owner: 'data-team',
      tags: { tier: 'data', engine: 'postgres' },
    },
  ],
  edges: [
    {
      id: 'edge-1',
      source: 'node-1',
      target: 'node-2',
      relationship_type: 'depends_on',
      label: 'depends_on',
    },
  ],
  incidents: [
    {
      id: 'inc-1',
      title: 'CPU saturation',
      severity: 'critical',
      status: 'open',
      root_cause_entity_id: 'node-1',
      alert_count: 14,
    },
  ],
};

const sampleCmdbDiff = {
  monitored_missing_from_cmdb: [
    {
      id: 'host-untracked-1',
      name: 'ephemeral-worker-09',
      entity_type: 'host',
      external_id: 'ephemeral-worker-09',
      ip_address: '10.0.2.44',
    },
  ],
  cmdb_unmonitored: [
    {
      id: 'ci-unmonitored-1',
      name: 'legacy-billing-01',
      entity_type: 'cmdb_ci',
      cmdb_sys_id: 'sn-ci-9981',
      cmdb_class: 'cmdb_ci_linux_server',
      fqdn: 'legacy-billing-01.corp.local',
    },
  ],
  matched_count: 12,
};

function stubStandardFetch(topologyData: unknown = sampleTopology, cmdbDiffData: unknown = sampleCmdbDiff) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/v1/topology') {
      return jsonResponse(topologyData);
    }
    if (url === '/api/v1/topology/cmdb-diff') {
      return jsonResponse(cmdbDiffData);
    }
    if (url.startsWith('/api/v1/topology/blast-radius')) {
      return jsonResponse({
        root_entity_id: 'node-1',
        upstream_ids: [],
        downstream_ids: ['node-2'],
        affected_services: [
          { id: 'node-2', name: 'payments-db', entity_type: 'database' },
        ],
      });
    }
    if (url.startsWith('/api/v1/metrics/query')) {
      return jsonResponse({ points: [{ value: 42.5 }, { value: 55.2 }] });
    }
    if (url === '/api/v1/topology/cmdb-diff/create-record') {
      return jsonResponse({
        entity_id: 'host-untracked-1',
        cmdb_sys_id: 'sn-created-123',
        ci_class: 'cmdb_ci_linux_server',
        status: 'created',
      });
    }
    return jsonResponse({}, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
  tapHandlers.clear();
  window.location.hash = '#/topology';
});

describe('@zenvora/mfe-topology', () => {
  it('shows Skeleton while loading, fetches with Bearer auth, and calls cy.destroy() on unmount', async () => {
    let resolveTopo!: (res: Response) => void;
    let resolveDiff!: (res: Response) => void;

    const fetchMock = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/topology') {
        return new Promise<Response>((resolve) => {
          resolveTopo = resolve;
        });
      }
      if (url === '/api/v1/topology/cmdb-diff') {
        return new Promise<Response>((resolve) => {
          resolveDiff = resolve;
        });
      }
      return Promise.resolve(jsonResponse({}, 404));
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = createAppStore();
    store.dispatch(setToken('hb_test_token_123'));

    const { unmount } = render(
      <Provider store={store}>
        <TopologyView />
      </Provider>,
    );

    expect(await screen.findByTestId('chart-skeleton')).toBeInTheDocument();

    await act(async () => {
      resolveTopo(jsonResponse(sampleTopology));
      resolveDiff(jsonResponse(sampleCmdbDiff));
    });

    await waitFor(() => {
      expect(screen.getByTestId('topology-graph')).toBeInTheDocument();
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstCallHeaders = fetchMock.mock.calls[0]?.[1]?.headers as Headers;
    expect(firstCallHeaders.get('Authorization')).toBe('Bearer hb_test_token_123');

    unmount();
    expect(mockCyInstance.destroy).toHaveBeenCalledTimes(1);
  });

  it('opens XSS-safe inspector drawer on node tap with Possible duplicate badge, neighbors, blast radius, and server link (U10-03, U10-04, U10-06)', async () => {
    const fetchMock = stubStandardFetch();

    const store = createAppStore();
    render(
      <Provider store={store}>
        <TopologyView />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('topology-graph')).toBeInTheDocument();
    });

    const nodeTap = tapHandlers.get('tap:node');
    expect(nodeTap).toBeDefined();

    act(() => {
      nodeTap?.({ target: { id: () => 'node-1' } });
    });

    const drawer = await screen.findByRole('dialog');
    expect(drawer).toBeInTheDocument();
    expect(within(drawer).getByText('edge-node-01 <script>alert(1)</script>')).toBeInTheDocument();
    expect(within(drawer).getByText('Possible duplicate')).toBeInTheDocument();
    expect(within(drawer).queryByText(/duplicate_candidate_uuid/i)).not.toBeInTheDocument();
    expect(drawer.querySelector('script')).toBeNull();

    // Downstream dependency navigation
    expect(within(drawer).getByText('Downstream dependencies')).toBeInTheDocument();
    expect(within(drawer).getByText('payments-db')).toBeInTheDocument();

    // Show blast radius calls API and displays affected services
    fireEvent.click(within(drawer).getByRole('button', { name: 'Show blast radius' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/topology/blast-radius?entity_id=node-1',
        expect.anything(),
      );
    });
    expect(await within(drawer).findByText('Affected business services')).toBeInTheDocument();
    expect(within(drawer).getByRole('button', { name: 'Hide blast radius' })).toBeInTheDocument();

    // Open server page navigates to #/servers/:id
    fireEvent.click(within(drawer).getByRole('button', { name: 'Open server page' }));
    expect(window.location.hash).toBe('#/servers/edge-node-01');
  });

  it('switches to Inventory check tab, renders plain headings, exports CSV/JSON, and opens Create CMDB record modal (U10-07)', async () => {
    const fetchMock = stubStandardFetch();
    const origCreateObjectUrl = URL.createObjectURL;
    const origRevokeObjectUrl = URL.revokeObjectURL;
    const createObjectUrlSpy = vi.fn(() => 'blob:mock-export');
    const revokeObjectUrlSpy = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectUrlSpy,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectUrlSpy,
      configurable: true,
      writable: true,
    });

    try {
      const store = createAppStore();
      store.dispatch(
        setAuthSession({
          token: 'hb_admin_tok',
          authMethod: 'token',
          userLabel: 'Admin',
          role: 'admin',
        }),
      );

      render(
        <Provider store={store}>
          <TopologyView />
        </Provider>,
      );

      await waitFor(() => {
        expect(screen.getByTestId('topology-graph')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('tab', { name: 'Inventory check' }));

      expect(await screen.findByTestId('cmdb-diff-tab')).toBeInTheDocument();
      expect(screen.getByText('Servers monitored but missing from your CMDB')).toBeInTheDocument();
      expect(screen.getByText('CMDB items not seen in monitoring')).toBeInTheDocument();
      expect(screen.getByText('ephemeral-worker-09')).toBeInTheDocument();
      expect(screen.getByText('legacy-billing-01')).toBeInTheDocument();

      // CSV & JSON export
      fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
      fireEvent.click(screen.getByRole('button', { name: 'Export JSON' }));
      expect(createObjectUrlSpy).toHaveBeenCalledTimes(2);
      expect(revokeObjectUrlSpy).toHaveBeenCalledTimes(2);

      // Opt-in Create CMDB record modal
      fireEvent.click(screen.getByRole('button', { name: 'Create CMDB record' }));
      const confirmBtn = await screen.findByRole('button', {
        name: 'Confirm & Create CMDB record',
      });
      fireEvent.click(confirmBtn);

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/v1/topology/cmdb-diff/create-record',
          expect.objectContaining({ method: 'POST' }),
        );
      });
    } finally {
      Object.defineProperty(URL, 'createObjectURL', {
        value: origCreateObjectUrl,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        value: origRevokeObjectUrl,
        configurable: true,
        writable: true,
      });
    }
  });

  it('defaults to 2D Map without mounting 3D Service Twin (U10-09)', async () => {
    stubStandardFetch();

    const store = createAppStore();
    render(
      <Provider store={store}>
        <TopologyView />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('topology-graph')).toBeInTheDocument();
    });

    const btn2d = screen.getByRole('button', { name: '2D Map' });
    const btn3d = screen.getByRole('button', { name: '3D Service Twin' });
    expect(btn2d).toHaveAttribute('aria-pressed', 'true');
    expect(btn3d).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByLabelText('Graph layout')).toBeInTheDocument();
    expect(screen.queryByTestId('topology-3d-fallback')).not.toBeInTheDocument();
  });

  it('toggles to 3D Service Twin with WebGL 2D fallback and shares selection across modes (U10-09)', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    stubStandardFetch();

    const store = createAppStore();
    render(
      <Provider store={store}>
        <TopologyView />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('topology-graph')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '3D Service Twin' }));

    expect(
      await screen.findByTestId('topology-3d-fallback', {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByText('2D Fallback · WebGL unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '3D Service Twin' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.queryByLabelText('Graph layout')).not.toBeInTheDocument();

    const node1Btn = screen.getByRole('button', {
      name: /edge-node-01 <script>alert\(1\)<\/script>/i,
    });
    fireEvent.click(node1Btn);

    const drawer = await screen.findByRole('dialog');
    expect(drawer).toBeInTheDocument();
    expect(screen.getByText(/1 blast-radius neighbors/i)).toBeInTheDocument();

    const fallbackContainer = screen.getByTestId('topology-3d-fallback');
    const node2Btn = within(fallbackContainer).getByRole('button', { name: /payments-db/i });
    expect(node2Btn).toHaveAttribute('data-blast-neighbor', 'true');

    fireEvent.click(screen.getByRole('button', { name: '2D Map' }));
    await waitFor(() => {
      expect(screen.getByTestId('topology-graph')).toBeInTheDocument();
    });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
    consoleErrorSpy.mockRestore();
  });

  it('supports plain layout names, search/health/type filters, Group by selector, and problem path toggle (U10-02, U10-05, U10-08)', async () => {
    stubStandardFetch();

    const store = createAppStore();
    render(
      <Provider store={store}>
        <TopologyView />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('topology-graph')).toBeInTheDocument();
    });

    // Plain layout names: Spread, Tree, Layers
    const layoutSelect = screen.getByLabelText('Graph layout');
    fireEvent.click(layoutSelect);
    expect(screen.getByRole('option', { name: 'Spread' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Tree' })).toBeInTheDocument();
    const layersOpt = screen.getByRole('option', { name: 'Layers' });
    expect(layersOpt).toBeInTheDocument();
    fireEvent.click(layersOpt);
    expect(store.getState().topology?.layoutName).toBe('concentric');

    // Group by selector
    const groupBySelect = screen.getByLabelText('Group by');
    fireEvent.click(groupBySelect);
    fireEvent.click(screen.getByRole('option', { name: 'Group by: Environment' }));
    expect(store.getState().topology?.groupBy).toBe('environment');

    // Problem overlay toggle
    const pathBtn = screen.getByRole('button', { name: 'Show path from cause to impact' });
    expect(pathBtn).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(pathBtn);
    expect(store.getState().topology?.showProblemPath).toBe(true);
    expect(pathBtn).toHaveAttribute('aria-pressed', 'true');

    // Search & health/type filters
    expect(screen.getByText('Showing 2 of 2')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Filter by health'));
    fireEvent.click(screen.getByRole('option', { name: 'Critical' }));
    expect(screen.getByText('Showing 1 of 2')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search entities'), { target: { value: 'nonexistent' } });
    expect(screen.getByText('No entities match the current search or filters.')).toBeInTheDocument();
    const clearBtns = screen.getAllByRole('button', { name: 'Clear filters' });
    fireEvent.click(clearBtns[0]!);
    expect(screen.getByText('Showing 2 of 2')).toBeInTheDocument();
  });

  it('renders U10-10 empty state with Connect your CMDB action when no relationships are discovered', async () => {
    stubStandardFetch({ nodes: [], edges: [], incidents: [] }, sampleCmdbDiff);

    const store = createAppStore();
    render(
      <Provider store={store}>
        <TopologyView />
      </Provider>,
    );

    expect(await screen.findByText('No relationships discovered yet')).toBeInTheDocument();
    const connectBtn = screen.getByRole('button', { name: 'Connect your CMDB' });
    fireEvent.click(connectBtn);
    expect(window.location.hash).toBe('#/integrations');
  });

  it('recognizes storage_* entity types and renders Open Storage Array action in TopologyDrawer (ST-34)', async () => {
    expect(normalizeEntityCategory('storage_array')).toBe('database');
    expect(normalizeEntityCategory('storage_pool')).toBe('database');
    expect(normalizeEntityCategory('storage_volume')).toBe('database');
    expect(normalizeEntityCategory('storage_port')).toBe('switch');
    expect(normalizeEntityCategory('storage_access_group')).toBe('server');
    expect(normalizeEntityCategory('storage_initiator')).toBe('server');

    const storageTopology = {
      nodes: [
        {
          id: 'arr-hitachi-01',
          name: 'vsp-prod-01',
          label: 'vsp-prod-01',
          entity_type: 'storage_array',
          health: 'healthy',
          severity: 'ok',
          incident_count: 0,
          active_incident_count: 0,
        },
      ],
      edges: [],
      incidents: [],
    };
    stubStandardFetch(storageTopology, { monitored_missing_from_cmdb: [], cmdb_unmonitored: [], matched_count: 0 });

    const store = createAppStore();
    render(
      <Provider store={store}>
        <TopologyView />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('topology-graph')).toBeInTheDocument();
    });

    const nodeTap = tapHandlers.get('tap:node');
    expect(nodeTap).toBeDefined();
    act(() => {
      nodeTap?.({ target: { id: () => 'arr-hitachi-01' } });
    });

    const openArrayBtn = await screen.findByRole('button', { name: 'Open Storage Array' });
    fireEvent.click(openArrayBtn);
    expect(window.location.hash).toBe('#/storage/arrays/arr-hitachi-01');
  });
});
