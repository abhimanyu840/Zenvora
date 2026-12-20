import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, setDataMode } from '@zenvora/shell';
import { formatCapacityBytes } from './unitFormat';
import { StorageOverviewView } from './views/StorageOverviewView';
import { StorageArraysView } from './views/StorageArraysView';
import { StorageArrayDetailView } from './views/StorageArrayDetailView';
import { StorageCapacityView } from './views/StorageCapacityView';
import { StoragePathsAccessView } from './views/StoragePathsAccessView';
import { StorageInitiatorsView } from './views/StorageInitiatorsView';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Phase 47 Plan 47-03 — StorageViews & Unit Formatter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  describe('unitFormat', () => {
    it('formats binary (GiB/TiB) and decimal (GB/TB) capacities and handles null/undefined', () => {
      const gib = 1024 ** 3;
      const tb = 1000 ** 4;

      expect(formatCapacityBytes(gib, 'binary')).toBe('1 GiB');
      expect(formatCapacityBytes(gib, 'decimal')).toBe('1.07 GB');
      expect(formatCapacityBytes(tb, 'decimal')).toBe('1 TB');
      expect(formatCapacityBytes(tb, 'binary')).toBe('931.32 GiB');
      expect(formatCapacityBytes(null, 'binary')).toBe('—');
      expect(formatCapacityBytes(undefined, 'decimal')).toBe('—');
    });
  });

  describe('StorageOverviewView', () => {
    it('renders 2 sites, totals, and stale source banner in Demo Mode', async () => {
      const store = createAppStore();
      store.dispatch(setDataMode('demo'));

      render(
        <Provider store={store}>
          <MemoryRouter initialEntries={['/storage']}>
            <StorageOverviewView />
          </MemoryRouter>
        </Provider>,
      );

      expect(await screen.findByText('Sites (2)')).toBeInTheDocument();
      expect(screen.getByText('DC East Production')).toBeInTheDocument();
      expect(screen.getByText('DC West DR')).toBeInTheDocument();
      expect(screen.getByText('Demo Data')).toBeInTheDocument();
      expect(
        screen.getByText(/1 storage collector source stale or not reporting/i),
      ).toBeInTheDocument();
      expect(screen.getByText(/powerstore-dr-01 \(DC West DR/)).toBeInTheDocument();
      expect(screen.getByText('720 TiB')).toBeInTheDocument();
    });

    it('renders honest empty state in Live Mode when no arrays are onboarded', async () => {
      const store = createAppStore();
      store.dispatch(setDataMode('live'));

      const fetchMock = vi.fn(async () =>
        jsonResponse({
          tenant_id: 'default',
          sites: [],
          totals: {
            arrays: 0,
            pools: 0,
            ports: 0,
            access_groups: 0,
            volumes: 0,
            initiators: 0,
            raw_bytes: 0,
            usable_bytes: 0,
            used_bytes: 0,
            free_bytes: 0,
            virtual_alloc_bytes: 0,
          },
          health_counts: {},
          stale_sources: [],
          last_poll_at: null,
        }),
      );
      vi.stubGlobal('fetch', fetchMock);

      render(
        <Provider store={store}>
          <MemoryRouter initialEntries={['/storage']}>
            <Routes>
              <Route path="/storage" element={<StorageOverviewView />} />
              <Route path="/integrations" element={<div>Integrations Page</div>} />
            </Routes>
          </MemoryRouter>
        </Provider>,
      );

      expect(await screen.findByText('No storage arrays onboarded yet')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Add Storage Source' }));
      expect(await screen.findByText('Integrations Page')).toBeInTheDocument();
    });

    it('renders error panel with Retry button when live fetch fails', async () => {
      const store = createAppStore();
      store.dispatch(setDataMode('live'));

      const fetchMock = vi.fn(async () => {
        throw new Error('storage api offline');
      });
      vi.stubGlobal('fetch', fetchMock);

      render(
        <Provider store={store}>
          <MemoryRouter initialEntries={['/storage']}>
            <StorageOverviewView />
          </MemoryRouter>
        </Provider>,
      );

      expect(await screen.findByText('Unable to load storage overview')).toBeInTheDocument();
      const retryBtn = screen.getByRole('button', { name: /retry/i });
      expect(retryBtn).toBeInTheDocument();
      fireEvent.click(retryBtn);
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe('StorageArraysView & StorageArrayDetailView', () => {
    it('filters arrays by vendor and state in Demo Mode', async () => {
      const store = createAppStore();
      store.dispatch(setDataMode('demo'));

      render(
        <Provider store={store}>
          <MemoryRouter initialEntries={['/storage/arrays']}>
            <StorageArraysView />
          </MemoryRouter>
        </Provider>,
      );

      expect(await screen.findByText('vsp5500-prod-01')).toBeInTheDocument();
      expect(screen.getByText('ontap-a400-01')).toBeInTheDocument();
      expect(screen.getByText('powerstore-dr-01')).toBeInTheDocument();

      fireEvent.click(screen.getByLabelText('Filter by vendor'));
      fireEvent.click(screen.getByRole('option', { name: 'Hitachi Vantara' }));

      expect(screen.getByText('vsp5500-prod-01')).toBeInTheDocument();
      expect(screen.queryByText('ontap-a400-01')).not.toBeInTheDocument();
      expect(screen.queryByText('powerstore-dr-01')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
      expect(screen.getByText('ontap-a400-01')).toBeInTheDocument();

      fireEvent.click(screen.getByLabelText('Filter by state'));
      fireEvent.click(screen.getByRole('option', { name: 'Not reporting' }));

      expect(screen.getByText('powerstore-dr-01')).toBeInTheDocument();
      expect(screen.queryByText('vsp5500-prod-01')).not.toBeInTheDocument();
    });

    it('renders all 5 tabs in StorageArrayDetailView and switches content on click', async () => {
      const store = createAppStore();
      store.dispatch(setDataMode('demo'));

      render(
        <Provider store={store}>
          <MemoryRouter initialEntries={['/storage/arrays/vsp5500-prod-01']}>
            <Routes>
              <Route path="/storage/arrays/:arrayId" element={<StorageArrayDetailView />} />
            </Routes>
          </MemoryRouter>
        </Provider>,
      );

      expect(await screen.findByRole('heading', { name: 'vsp5500-prod-01' })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: /Pools/ })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: /Ports/ })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: /Access Groups/ })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: /Volumes \/ LUNs/ })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: /Health & Changes/ })).toBeInTheDocument();

      // Default tab: Pools
      expect(screen.getByText('HDP-Thin-01')).toBeInTheDocument();

      // Switch to Ports
      fireEvent.click(screen.getByRole('tab', { name: /Ports/ }));
      expect(screen.getByText('CL1-A')).toBeInTheDocument();
      expect(screen.getByText('CL2-A')).toBeInTheDocument();

      // Switch to Access Groups
      fireEvent.click(screen.getByRole('tab', { name: /Access Groups/ }));
      expect(screen.getByText('ag-esx-cluster-a')).toBeInTheDocument();

      // Switch to Volumes / LUNs
      fireEvent.click(screen.getByRole('tab', { name: /Volumes \/ LUNs/ }));
      expect(screen.getByText('fin-ledger-nvme-01')).toBeInTheDocument();

      // Switch to Health & Changes
      fireEvent.click(screen.getByRole('tab', { name: /Health & Changes/ }));
      expect(screen.getByText(/STR-01/)).toBeInTheDocument();
      expect(screen.getByText('Port CL2-A transitioned from up -> down')).toBeInTheDocument();
    });
  });

  describe('StorageCapacityView', () => {
    it('switches pool capacity cells between GiB/TiB and GB/TB and renders Unlimited & Insufficient History', async () => {
      const store = createAppStore();
      store.dispatch(setDataMode('demo'));

      render(
        <Provider store={store}>
          <MemoryRouter initialEntries={['/storage/capacity']}>
            <StorageCapacityView />
          </MemoryRouter>
        </Provider>,
      );

      expect(await screen.findByText('HDP-Thin-01')).toBeInTheDocument();
      expect(screen.getByText('Hitachi-Unlimited-00')).toBeInTheDocument();
      expect(screen.getByText('Unlimited')).toBeInTheDocument();
      expect(screen.getAllByText('Insufficient History').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText(/200 TiB/)).toBeInTheDocument();

      // Toggle to Decimal (GB / TB)
      fireEvent.click(screen.getByRole('button', { name: 'GB / TB' }));
      expect(await screen.findByText(/219\.9 TB/)).toBeInTheDocument();
      expect(screen.queryByText(/200 TiB/)).not.toBeInTheDocument();
    });
  });

  describe('StoragePathsAccessView & StorageInitiatorsView', () => {
    it('filters paths by Degraded and Zero Active Paths and displays remediation guidance', async () => {
      const store = createAppStore();
      store.dispatch(setDataMode('demo'));

      render(
        <Provider store={store}>
          <MemoryRouter initialEntries={['/storage/paths']}>
            <StoragePathsAccessView />
          </MemoryRouter>
        </Provider>,
      );

      expect(await screen.findByText('ag-esx-cluster-a')).toBeInTheDocument();
      expect(screen.getByText('ag-orphan-backup')).toBeInTheDocument();
      expect(screen.getByText('ig-erp-db-prod')).toBeInTheDocument();

      // Filter to Degraded
      fireEvent.click(screen.getByRole('button', { name: 'Degraded' }));
      expect(screen.getByText('ag-esx-cluster-a')).toBeInTheDocument();
      expect(screen.queryByText('ag-orphan-backup')).not.toBeInTheDocument();
      expect(screen.queryByText('ig-erp-db-prod')).not.toBeInTheDocument();
      expect(
        screen.getByText(/Verify fabric zoning for HBA 10:00:00:90:fa:aa:11:02/i),
      ).toBeInTheDocument();

      // Filter to Zero Active Paths
      fireEvent.click(screen.getByRole('button', { name: 'Zero Active Paths' }));
      expect(screen.getByText('ag-orphan-backup')).toBeInTheDocument();
      expect(screen.queryByText('ag-esx-cluster-a')).not.toBeInTheDocument();
      expect(
        screen.getByText(/Confirm backup-proxy-01 host is powered on/i),
      ).toBeInTheDocument();
    });

    it('filters StorageInitiatorsView by Not Logged In', async () => {
      const store = createAppStore();
      store.dispatch(setDataMode('demo'));

      render(
        <Provider store={store}>
          <MemoryRouter initialEntries={['/storage/initiators']}>
            <StorageInitiatorsView />
          </MemoryRouter>
        </Provider>,
      );

      expect(await screen.findByText('10:00:00:90:fa:aa:11:01')).toBeInTheDocument();
      expect(screen.getByText('10:00:00:90:fa:aa:11:02')).toBeInTheDocument();
      expect(screen.getByText('iqn.2020-08.com.acme:backup-proxy-01')).toBeInTheDocument();

      fireEvent.click(screen.getByLabelText('Filter by login status'));
      fireEvent.click(screen.getByRole('option', { name: 'Not Logged In' }));

      expect(screen.getByText('10:00:00:90:fa:aa:11:02')).toBeInTheDocument();
      expect(screen.getByText('iqn.2020-08.com.acme:backup-proxy-01')).toBeInTheDocument();
      expect(screen.queryByText('10:00:00:90:fa:aa:11:01')).not.toBeInTheDocument();
    });
  });
});
