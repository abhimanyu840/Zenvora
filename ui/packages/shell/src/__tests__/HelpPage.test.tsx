import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HelpPage } from '../layout/HelpPage';
import { setAuthSession, signOut } from '../store/authSlice';
import { setDataMode } from '../store/uiShellSlice';
import { createAppStore } from '../store/store';

beforeEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('HelpPage', () => {
  it('renders PageHeader with title "Help", tabs, and Scope promises/non-goals when section is scope', () => {
    render(
      <MemoryRouter initialEntries={['/help/scope']}>
        <HelpPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { level: 2, name: 'Help' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Glossary' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Scope' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Guides' })).toBeInTheDocument();

    expect(screen.getByText('One place to see everything')).toBeInTheDocument();
    expect(screen.getByText('Know what is wrong and why')).toBeInTheDocument();
    expect(screen.getByText('Your data stays with you')).toBeInTheDocument();

    expect(screen.getByText('Does not replace deep code-level APM')).toBeInTheDocument();
    expect(
      screen.getByText('Does not do browser/mobile user monitoring or session replay'),
    ).toBeInTheDocument();
    expect(screen.getByText('Does not do security scanning or SIEM')).toBeInTheDocument();
    expect(screen.getByText('Does not manage end-user devices')).toBeInTheDocument();
  });

  it('renders Glossary terms and filters them live via the search input', () => {
    render(
      <MemoryRouter initialEntries={['/help/glossary']}>
        <HelpPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { level: 3, name: 'Agent' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'PromQL' })).toBeInTheDocument();

    const search = screen.getByRole('searchbox', { name: 'Filter glossary terms...' });
    fireEvent.change(search, { target: { value: 'mTLS' } });

    expect(screen.getByRole('heading', { level: 3, name: 'mTLS' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 3, name: 'PromQL' })).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'zzzz-no-match' } });
    expect(screen.getByText('No glossary terms match your search.')).toBeInTheDocument();
  });

  it('switches to Guides tab and shows quick-start links', () => {
    render(
      <MemoryRouter initialEntries={['/help/glossary']}>
        <HelpPage />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Guides' }));
    expect(screen.getByRole('link', { name: 'Go to Home' })).toHaveAttribute('href', '#/home');
    expect(screen.getByRole('link', { name: 'Open Servers & Devices' })).toHaveAttribute(
      'href',
      '#/servers',
    );
    expect(screen.getByRole('link', { name: 'Open Add Data / Integrations' })).toHaveAttribute(
      'href',
      '#/integrations',
    );
    expect(screen.getByRole('link', { name: 'View Scope' })).toHaveAttribute(
      'href',
      '#/help/scope',
    );
  });

  it('renders Onboarding & Quick Actions in Guides tab when Redux store is provided', () => {
    const store = createAppStore();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/help/guides']}>
          <HelpPage />
        </MemoryRouter>
      </Provider>,
    );

    expect(screen.getByRole('heading', { level: 3, name: 'Onboarding & Quick Actions' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Take a 60-second tour' }));
    expect(store.getState().uiShell.tourOpen).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Explore with sample data' }));
    expect(store.getState().uiShell.dataMode).toBe('demo');
    expect(screen.getByRole('button', { name: 'Exit sample data' })).toBeInTheDocument();
  });

  it('renders all 10 offline Help Center topics, version badge, search filter, ?section deep-link, and zero external URLs', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/help/guides?section=alerts']}>
        <HelpPage />
      </MemoryRouter>,
    );

    expect(screen.getByText('v0.2.0')).toBeInTheDocument();
    expect(screen.getByText(/Showing guide section:/)).toBeInTheDocument();
    expect(document.getElementById('guide-alerts')).toHaveAttribute('data-focused', 'true');

    const expectedTopics = [
      'Getting started',
      'Add servers',
      'Alerts',
      'Problems',
      'Integrations',
      'Admin',
      'Security and data',
      'Glossary',
      'FAQ',
      'Scope',
    ];
    for (const topic of expectedTopics) {
      expect(screen.getByRole('heading', { level: 3, name: topic })).toBeInTheDocument();
    }

    // Air-gap guarantee: zero http:// or https:// href attributes
    const links = Array.from(container.querySelectorAll('a[href]'));
    for (const link of links) {
      const href = link.getAttribute('href') ?? '';
      expect(href).not.toMatch(/^https?:\/\//i);
    }

    const docSearch = screen.getByRole('searchbox', { name: 'Search documentation...' });
    fireEvent.change(docSearch, { target: { value: 'Ed25519' } });
    expect(screen.getByRole('heading', { level: 3, name: 'Security and data' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 3, name: 'Getting started' })).not.toBeInTheDocument();
  });

  it('renders What\'s New / Changelog tab with bundled versioned release notes', () => {
    render(
      <MemoryRouter initialEntries={['/help/changelog']}>
        <HelpPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('tab', { name: "What's New" })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { level: 3, name: /0\.2\.0/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /v2\.2/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /v2\.1/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /v1\.0/ })).toBeInTheDocument();
  });

  it('persists local feedback, exports JSON without network calls, and gates support bundle by admin role', async () => {
    const createObjectUrlSpy = vi.fn(() => 'blob:mock-url');
    const revokeObjectUrlSpy = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectUrlSpy, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectUrlSpy, configurable: true });
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ redacted: true, tenant_id: 'default' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    // 1. Non-admin viewer sees guidance instead of bundle download button
    const viewerStore = createAppStore();
    viewerStore.dispatch(
      setAuthSession({
        token: 'hb_viewer_tok',
        authMethod: 'token',
        userLabel: 'Viewer User',
        role: 'viewer',
      }),
    );

    const { unmount } = render(
      <Provider store={viewerStore}>
        <MemoryRouter initialEntries={['/help/support']}>
          <HelpPage />
        </MemoryRouter>
      </Provider>,
    );

    expect(screen.queryByRole('button', { name: 'Download redacted support bundle' })).not.toBeInTheDocument();
    expect(screen.getByText(/Only workspace administrators can generate/)).toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Feedback category' }), {
      target: { value: 'Bug' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Feedback message' }), {
      target: { value: 'Disk chart tooltip clipped on narrow screen' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save feedback locally' }));

    expect(screen.getByText(/Saved feedback \(1\)/)).toBeInTheDocument();
    expect(window.localStorage.getItem('zenvora.feedback.default')).toContain(
      'Disk chart tooltip clipped on narrow screen',
    );
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Export feedback (JSON)' }));
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();

    unmount();

    // 2. Admin can download redacted support bundle via POST /api/v1/admin/diagnostics/bundle
    const adminStore = createAppStore();
    adminStore.dispatch(
      setAuthSession({
        token: 'hb_admin_tok',
        authMethod: 'token',
        userLabel: 'Admin User',
        role: 'admin',
      }),
    );

    render(
      <Provider store={adminStore}>
        <MemoryRouter initialEntries={['/help/support']}>
          <HelpPage />
        </MemoryRouter>
      </Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Download redacted support bundle' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/diagnostics/bundle',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            Authorization: 'Bearer hb_admin_tok',
          }),
        }),
      );
    });
    expect(await screen.findByText('Redacted support bundle downloaded.')).toBeInTheDocument();
  });

  it('fetches GET /api/v1/workspace-status on System Status tab and renders ErrorPanel on failure', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          overall_status: 'degraded',
          checked_at: '2026-12-13T04:15:00Z',
          version: '0.1.0',
          components: [
            { id: 'postgres', name: 'PostgreSQL', status: 'healthy', detail: 'Reachable' },
            { id: 'clickhouse', name: 'ClickHouse', status: 'healthy', detail: 'Reachable' },
            { id: 'valkey', name: 'Valkey', status: 'unavailable', detail: 'Probe timed out or unreachable' },
            { id: 'ingestion', name: 'Ingestion Pipeline', status: 'degraded', detail: '0 enabled data sources' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const store = createAppStore();
    store.dispatch(
      setAuthSession({
        token: 'hb_viewer_tok',
        authMethod: 'token',
        userLabel: 'Viewer User',
        role: 'viewer',
      }),
    );

    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/status']}>
          <HelpPage initialSection="status" />
        </MemoryRouter>
      </Provider>,
    );

    expect(await screen.findByText('PostgreSQL')).toBeInTheDocument();
    expect(screen.getByText('ClickHouse')).toBeInTheDocument();
    expect(screen.getByText('Valkey')).toBeInTheDocument();
    expect(screen.getByText('Ingestion Pipeline')).toBeInTheDocument();
    expect(screen.getByText('Overall: degraded')).toBeInTheDocument();

    // Simulate failure on Refresh
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: 'Service unavailable' }), { status: 503 }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    expect(await screen.findByText('Workspace status unavailable')).toBeInTheDocument();
  });

  it('shows honest sign-in prompt on System Status tab when unauthenticated', () => {
    const store = createAppStore();
    store.dispatch(signOut());

    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/help/status']}>
          <HelpPage />
        </MemoryRouter>
      </Provider>,
    );

    expect(screen.getByText('Sign in to check live workspace component status.')).toBeInTheDocument();
    expect(screen.queryByText('Overall: healthy')).not.toBeInTheDocument();
  });

  it('renders interactive How it works diagram on /how-it-works with Demo sample badge in demo mode', () => {
    const store = createAppStore();
    store.dispatch(setDataMode('demo'));

    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/how-it-works']}>
          <HelpPage />
        </MemoryRouter>
      </Provider>,
    );

    expect(screen.getByTestId('how-it-works-diagram')).toBeInTheDocument();
    expect(screen.getByTestId('arch-stage-collection')).toBeInTheDocument();
    expect(screen.getByTestId('arch-stage-gateway')).toBeInTheDocument();
    expect(screen.getByTestId('arch-stage-storage')).toBeInTheDocument();
    expect(screen.getByTestId('arch-stage-rca')).toBeInTheDocument();
    expect(screen.getAllByText('Demo sample').length).toBeGreaterThanOrEqual(4);

    fireEvent.click(screen.getByTestId('arch-stage-rca'));
    expect(screen.getByTestId('arch-stage-detail')).toHaveTextContent(
      '4. Deterministic RCA & AI: Deterministic RCA & Air-Gapped AI',
    );
  });
});
