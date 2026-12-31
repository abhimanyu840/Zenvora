import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CreateDashboardModal,
  ExportZnvModal,
  ImportZnvModal,
  WidgetEditorModal,
  formatZnvOriginSignatureBadge,
} from '../DashboardModals';
import { exportDashboardZnv, type DashboardTemplate } from '../dashboardsApi';

vi.mock('../dashboardsApi', async () => {
  const actual = await vi.importActual<typeof import('../dashboardsApi')>('../dashboardsApi');
  return {
    ...actual,
    exportDashboardZnv: vi.fn(),
  };
});

describe('Plan 61-05: .znv Export/Import UI, Template Picker & Advanced Formula Editor', () => {
  const mockCreateObjectURL = vi.fn(() => 'blob:mock-znv-url');
  const mockRevokeObjectURL = vi.fn();
  const mockClick = vi.fn();
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: mockCreateObjectURL,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: mockRevokeObjectURL,
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(mockClick);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('export flow triggers download with portable=true and sanitizes filename', async () => {
    vi.mocked(exportDashboardZnv).mockResolvedValueOnce({
      content: '{"znv":"1","kind":"dashboard","id":"prod-cpu"}',
      filename: 'Prod / CPU: Core*.znv',
      portableChanges: [],
    });
    const onExported = vi.fn();
    const onClose = vi.fn();

    render(
      <ExportZnvModal
        open={true}
        onClose={onClose}
        dashboardId="dash-123"
        dashboardName="Prod / CPU: Core*"
        token="tok-test"
        onExported={onExported}
      />,
    );

    const portableCheckbox = screen.getByTestId('export-znv-portable-checkbox') as HTMLInputElement;
    expect(portableCheckbox.checked).toBe(true);

    fireEvent.click(screen.getByTestId('export-znv-confirm'));

    await waitFor(() => {
      expect(exportDashboardZnv).toHaveBeenCalledWith('tok-test', 'dash-123', true);
      expect(mockCreateObjectURL).toHaveBeenCalledTimes(1);
      expect(mockClick).toHaveBeenCalledTimes(1);
      expect(onExported).toHaveBeenCalledWith('prod-cpu-core.znv');
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('import preview shows missing metrics warning and "Imported, unsigned" badge before saving', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({
        valid: true,
        id: 'imported-net',
        title: 'Imported Network Board',
        version: '1.2.0',
        min_app_version: '0.1.0',
        origin: 'imported',
        signature_status: 'unsigned',
        warnings: [],
        missing_metrics: ['net.custom.drops'],
        widget_count: 3,
        conflict: {
          exists: false,
          dashboard_id: null,
          name: null,
          can_replace: false,
        },
      }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      <ImportZnvModal
        open={true}
        onClose={vi.fn()}
        token="tok-test"
        onImported={vi.fn()}
      />,
    );

    const input = screen.getByTestId('import-znv-file-input');
    const file = new File(['{"znv":"1"}'], 'network.znv', { type: 'application/json' });
    Object.defineProperty(file, 'text', {
      value: async () => '{"znv":"1"}',
    });

    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByTestId('import-znv-preview')).toBeInTheDocument();
    });

    expect(screen.getByText('Imported Network Board')).toBeInTheDocument();
    expect(screen.getByTestId('import-znv-origin-badge')).toHaveTextContent('Imported, unsigned');
    expect(screen.getByTestId('import-znv-missing-metrics')).toHaveTextContent('net.custom.drops');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/dashboards/import/preview',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('conflict mode selection sends copy vs replace query parameter', async () => {
    const previewBody = {
      valid: true,
      id: 'dup-board',
      title: 'Duplicate Board',
      version: '1.0.0',
      min_app_version: '0.1.0',
      origin: 'imported',
      signature_status: 'unsigned',
      warnings: [],
      missing_metrics: [],
      widget_count: 1,
      conflict: {
        exists: true,
        dashboard_id: 'existing-1',
        name: 'Existing Board',
        can_replace: true,
      },
    };
    const importBody = {
      dashboard: {
        id: 'imported-1',
        name: 'Duplicate Board',
        description: '',
        visibility: 'private',
        team_id: null,
        time_range: '1h',
        variables: {},
        widgets: [],
        current_version: 2,
        created_at: '2026-12-30T00:00:00Z',
        updated_at: '2026-12-30T00:00:00Z',
      },
      origin: 'imported',
      signature_status: 'unsigned',
      conflict_mode: 'replace',
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => previewBody,
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => importBody,
      });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const onImported = vi.fn();
    render(
      <ImportZnvModal
        open={true}
        onClose={vi.fn()}
        token="tok-test"
        onImported={onImported}
      />,
    );

    const file = new File(['{"znv":"1","id":"dup-board"}'], 'dup.znv', {
      type: 'application/json',
    });
    Object.defineProperty(file, 'text', {
      value: async () => '{"znv":"1","id":"dup-board"}',
    });
    fireEvent.change(screen.getByTestId('import-znv-file-input'), {
      target: { files: [file] },
    });

    await waitFor(() => {
      expect(screen.getByTestId('import-znv-preview')).toBeInTheDocument();
    });

    const select = screen.getByLabelText('If a dashboard with this ID already exists');
    fireEvent.click(select);
    fireEvent.click(screen.getByRole('option', { name: 'Replace existing' }));
    fireEvent.click(screen.getByTestId('import-znv-confirm'));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/dashboards/import?conflict_mode=replace',
        expect.objectContaining({ method: 'POST', body: '{"znv":"1","id":"dup-board"}' }),
      );
      expect(onImported).toHaveBeenCalledTimes(1);
    });
  });

  it('never displays "signed" unless signature_status is verified', () => {
    const t = (key: string) => key;
    expect(formatZnvOriginSignatureBadge('imported', 'unsigned', t).label).toContain('Unsigned');
    expect(formatZnvOriginSignatureBadge('builtin', 'unsigned', t).label).toContain('Unsigned');
    expect(formatZnvOriginSignatureBadge('imported', 'invalid', t).label).toContain('Invalid');
    expect(formatZnvOriginSignatureBadge('imported', 'verified', t).label).toContain('Verified');
  });

  it('hides telegraf-host-overview from CreateDashboardModal template picker', () => {
    const templates: DashboardTemplate[] = [
      {
        key: 'storage-capacity',
        name: 'Storage Capacity',
        description: 'Pool usage and days-to-full.',
        category: 'Storage',
        time_range: '24h',
        variables: {},
        widgets: [],
        requires: { metrics: [], sources: [] },
      },
      {
        key: 'telegraf-host-overview',
        name: 'Telegraf Host Overview',
        description: 'Hidden until Influx ingest exists.',
        category: 'Telegraf',
        time_range: '1h',
        variables: {},
        widgets: [],
        requires: { metrics: ['cpu_usage_idle'], sources: ['influx-telegraf'] },
      },
    ];

    render(
      <CreateDashboardModal
        open={true}
        onClose={vi.fn()}
        templates={templates}
        teams={[]}
        onSubmit={vi.fn()}
      />,
    );

    expect(screen.getByText('Storage Capacity')).toBeInTheDocument();
    expect(screen.queryByText('Telegraf Host Overview')).not.toBeInTheDocument();
  });

  it('WidgetEditorModal Advanced section is collapsed by default and saves formula/compare/band/annotations', () => {
    const onSave = vi.fn();
    render(
      <WidgetEditorModal
        open={true}
        onClose={vi.fn()}
        onSave={onSave}
        demoMode={true}
      />,
    );

    expect(screen.queryByTestId('widget-editor-advanced-panel')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('widget-editor-advanced-toggle'));
    expect(screen.getByTestId('widget-editor-advanced-panel')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Formula expression'), {
      target: { value: '100 - A' },
    });
    fireEvent.click(screen.getByLabelText('Compare to previous period'));
    fireEvent.click(screen.getByRole('option', { name: '1 day ago' }));
    fireEvent.click(screen.getByLabelText('Show min / max shaded band'));
    fireEvent.click(screen.getByLabelText('Alerts'));

    fireEvent.click(screen.getByRole('button', { name: 'Add widget' }));

    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0][0];
    expect(saved.config.formula).toBe('100 - A');
    expect(saved.config.compareOffset).toBe('1d');
    expect(saved.config.includeBand).toBe(true);
    expect(saved.config.annotations).toEqual(['alerts']);
  });
});
