import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, setDataMode } from '@zenvora/shell';
import { ProblemDetailView } from './ProblemDetailView';

function renderDetailRoute(store: ReturnType<typeof createAppStore>, path = '/problems/inc-demo-101') {
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/problems/:id" element={<ProblemDetailView />} />
          <Route path="/problems" element={<div>Problems List</div>} />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
}

describe('ProblemDetailView U9-03..U9-07 and U9-10', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders all 7 required sections and evidence-gated Plain-English summary in demo mode', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const store = createAppStore();
    store.dispatch(setDataMode('demo'));

    renderDetailRoute(store, '/problems/inc-demo-101');

    for (const heading of [
      'What happened',
      'Likely cause',
      'Affected',
      'Timeline',
      'Related alerts',
      'Similar past problems',
      'Suggested next steps',
    ]) {
      expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    }

    const plainEnglishBtn = screen.getByRole('button', { name: 'Plain-English summary' });
    fireEvent.click(plainEnglishBtn);
    expect(screen.getByText('Generated from the evidence below')).toBeInTheDocument();
    expect(screen.getByText(/pg-primary-01 connection pool exhaustion/)).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does NOT render Plain-English summary toggle when evidence_items is empty (T-30-11)', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          incident: {
            id: 'inc-no-ev',
            title: 'Unattributed spike',
            severity: 'warning',
            status: 'open',
            created_at: '2026-12-06T00:00:00Z',
          },
          alerts: [],
          affected_entities: [],
          timeline: [],
          similar_problems: [],
          suggested_next_steps: [],
          comments: [],
          status_history: [],
          tickets: [],
          rca: {
            incident_id: 'inc-no-ev',
            candidates: [],
            evidence_items: [],
            evidence_ids: [],
            cited_evidence_ids: [],
            llm_summary: 'Should never appear without evidence',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', mockFetch);

    const store = createAppStore();
    store.dispatch(setDataMode('live'));

    renderDetailRoute(store, '/problems/inc-no-ev');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Unattributed spike' })).toBeInTheDocument();
    });

    expect(screen.queryByRole('button', { name: 'Plain-English summary' })).not.toBeInTheDocument();
    expect(screen.queryByText('Generated from the evidence below')).not.toBeInTheDocument();
    expect(screen.queryByText('Should never appear without evidence')).not.toBeInTheDocument();
  });

  it('submits AI-16 feedback when clicking This was wrong', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/rca/feedback')) {
        return new Response(
          JSON.stringify({
            id: 'fb-1',
            incident_id: 'inc-live-1',
            evidence_id: 'ev-1',
            verdict: 'wrong',
            reason: 'Wrong host',
            created_at: '2026-12-06T00:05:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          incident: {
            id: 'inc-live-1',
            title: 'High latency on API',
            severity: 'critical',
            status: 'open',
            created_at: '2026-12-06T00:00:00Z',
          },
          alerts: [],
          affected_entities: [],
          timeline: [],
          similar_problems: [],
          suggested_next_steps: [],
          comments: [],
          status_history: [],
          tickets: [],
          rca: {
            incident_id: 'inc-live-1',
            candidates: [],
            evidence_items: [
              {
                evidence_id: 'ev-1',
                kind: 'metric',
                entity_id: 'host-1',
                summary: 'cpu.utilization z=4.1',
                score_contribution: 0.7,
              },
            ],
            evidence_ids: ['ev-1'],
            cited_evidence_ids: ['ev-1'],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', mockFetch);

    const store = createAppStore();
    store.dispatch(setDataMode('live'));

    renderDetailRoute(store, '/problems/inc-live-1');

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'This was wrong' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'This was wrong' }));
    fireEvent.change(screen.getByLabelText('Feedback reason for ev-1'), {
      target: { value: 'Wrong host' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit feedback' }));

    await waitFor(() => {
      expect(
        mockFetch.mock.calls.some(([url]) => String(url).includes('/api/v1/incidents/inc-live-1/rca/feedback')),
      ).toBe(true);
    });
  });

  it('submits comments and creates/approves DIFF-02 tickets via mocked fetch', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/comments') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            id: 'cmt-99',
            author_name: 'alice',
            body: 'Checking with @bob',
            mentions: ['bob'],
            created_at: '2026-12-06T00:05:00Z',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/tickets') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            id: 'tkt-99',
            provider: 'servicenow',
            external_key: 'PENDING',
            external_url: '',
            title: 'API outage ticket',
            status: 'pending_approval',
            requires_approval: true,
            created_at: '2026-12-06T00:06:00Z',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/tickets/tkt-99/approve') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            id: 'tkt-99',
            provider: 'servicenow',
            external_key: 'INC00999',
            external_url: '',
            title: 'API outage ticket',
            status: 'created',
            requires_approval: true,
            created_at: '2026-12-06T00:06:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          incident: {
            id: 'inc-live-2',
            title: 'API outage',
            severity: 'critical',
            status: 'open',
            created_at: '2026-12-06T00:00:00Z',
          },
          alerts: [],
          affected_entities: [],
          timeline: [],
          similar_problems: [],
          suggested_next_steps: [],
          comments: [],
          status_history: [],
          tickets: [],
          rca: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', mockFetch);

    const store = createAppStore();
    store.dispatch(setDataMode('live'));

    renderDetailRoute(store, '/problems/inc-live-2');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'API outage' })).toBeInTheDocument();
    });

    // Post comment with @mention
    fireEvent.change(screen.getByLabelText('Add a comment'), {
      target: { value: 'Checking with @bob' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Post comment' }));

    await waitFor(() => {
      expect(screen.getByText('@bob')).toBeInTheDocument();
    });

    // Create ticket (pending_approval) then approve it (DIFF-02)
    fireEvent.click(screen.getByRole('button', { name: 'Create ticket' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit ticket' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Approve ticket' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Approve ticket' }));

    await waitFor(() => {
      expect(screen.getByText('INC00999')).toBeInTheDocument();
    });
  });

  it('renders Post-incident summary with Markdown, JSON, and Text export buttons for resolved problems (U9-10)', () => {
    const createObjectUrlSpy = vi.fn(() => 'blob:mock-url');
    const revokeObjectUrlSpy = vi.fn();
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: createObjectUrlSpy,
      revokeObjectURL: revokeObjectUrlSpy,
    });

    const store = createAppStore();
    store.dispatch(setDataMode('demo'));

    renderDetailRoute(store, '/problems/inc-demo-103');

    expect(screen.getByRole('heading', { name: 'Post-incident summary' })).toBeInTheDocument();
    const mdBtn = screen.getByRole('button', { name: 'Export Markdown' });
    const jsonBtn = screen.getByRole('button', { name: 'Export JSON' });
    const txtBtn = screen.getByRole('button', { name: 'Export Text' });

    expect(mdBtn).toBeInTheDocument();
    expect(jsonBtn).toBeInTheDocument();
    expect(txtBtn).toBeInTheDocument();

    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    fireEvent.click(mdBtn);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:mock-url');
  });
});
