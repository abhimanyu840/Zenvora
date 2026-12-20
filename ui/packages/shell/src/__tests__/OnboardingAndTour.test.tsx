import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { GuidedTourOverlay } from '../components/GuidedTourOverlay';
import { InContextHelpDrawer } from '../components/InContextHelpDrawer';
import { KeyboardShortcutsModal } from '../components/KeyboardShortcutsModal';
import { HelpPage } from '../layout/HelpPage';
import { createAppStore } from '../store/store';
import {
  closeHelpDrawer,
  dismissChecklist,
  dismissWelcome,
  openHelpDrawer,
  setActiveTenantId,
  setDataMode,
  startTour,
  type HelpTopicId,
} from '../store/uiShellSlice';

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="location-echo">{loc.pathname}</div>;
}

describe('Phase 23 Onboarding, Guided Tour & In-Context Help', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('GuidedTourOverlay steps through 6 steps with Next/Back/Arrow keys and closes on Skip/Finish', () => {
    const store = createAppStore();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/home']}>
          <LocationEcho />
          <GuidedTourOverlay />
        </MemoryRouter>
      </Provider>,
    );

    expect(screen.queryByTestId('guided-tour-overlay')).not.toBeInTheDocument();

    act(() => {
      store.dispatch(startTour());
    });
    expect(screen.getByTestId('guided-tour-overlay')).toBeInTheDocument();
    expect(screen.getByText('Step 1 of 6')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Home' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Step 2 of 6')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Servers & Devices' })).toBeInTheDocument();
    expect(screen.getByTestId('location-echo')).toHaveTextContent('/servers');
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByText('Step 3 of 6')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Problems' })).toBeInTheDocument();
    expect(screen.getByTestId('location-echo')).toHaveTextContent('/problems');

    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByText('Step 2 of 6')).toBeInTheDocument();

    // Advance to final step (Step 6 of 6)
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Step 6 of 6')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Help' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(store.getState().uiShell.tourOpen).toBe(false);
    expect(screen.queryByTestId('guided-tour-overlay')).not.toBeInTheDocument();

    // Re-open and verify Skip tour closes it
    act(() => {
      store.dispatch(startTour());
    });
    expect(screen.getByTestId('guided-tour-overlay')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }));
    expect(store.getState().uiShell.tourOpen).toBe(false);
  });

  it('InContextHelpDrawer renders offline SVG walkthroughs for every topic with zero external URLs and links to #/help/guides', () => {
    const store = createAppStore();
    const { container } = render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/home']}>
          <LocationEcho />
          <InContextHelpDrawer />
        </MemoryRouter>
      </Provider>,
    );

    expect(screen.queryByTestId('in-context-help-drawer')).not.toBeInTheDocument();

    const topics: HelpTopicId[] = [
      'home',
      'hosts',
      'problems',
      'alerts',
      'logs',
      'topology',
      'connections',
      'admin',
      'metrics',
      'dashboards',
      'reports',
      'slos',
    ];
    const expectedSectionByTopic: Record<HelpTopicId, string> = {
      home: 'getting-started',
      hosts: 'add-servers',
      problems: 'problems',
      alerts: 'alerts',
      logs: 'problems',
      topology: 'integrations',
      connections: 'integrations',
      admin: 'admin',
      metrics: 'getting-started',
      dashboards: 'getting-started',
      reports: 'getting-started',
      slos: 'getting-started',
    };
    for (const topic of topics) {
      act(() => {
        store.dispatch(openHelpDrawer(topic));
      });
      const drawer = screen.getByTestId('in-context-help-drawer');
      expect(drawer).toBeInTheDocument();
      expect(drawer.querySelector('svg')).toBeInTheDocument();
      expect(container.innerHTML).not.toMatch(/https?:\/\//i);
      const topicGuideLink = screen.getByRole('link', { name: 'Open full guide' });
      expect(topicGuideLink).toHaveAttribute(
        'href',
        `#/help/guides?section=${expectedSectionByTopic[topic]}`,
      );
    }

    const guideLink = screen.getByRole('link', { name: 'Open full guide' });
    expect(guideLink).toHaveAttribute('href', '#/help/guides?section=getting-started');
    fireEvent.click(guideLink);

    expect(store.getState().uiShell.helpDrawerTopic).toBeNull();
    expect(screen.getByTestId('location-echo')).toHaveTextContent('/help/guides');

    act(() => {
      store.dispatch(openHelpDrawer('home'));
      store.dispatch(closeHelpDrawer());
    });
    expect(screen.queryByTestId('in-context-help-drawer')).not.toBeInTheDocument();
  });

  it('persists Welcome and Setup checklist dismissal per workspace and re-opens them from HelpPage', () => {
    const store = createAppStore();
    store.dispatch(dismissWelcome());
    store.dispatch(dismissChecklist());

    expect(store.getState().uiShell.welcomeDismissed).toBe(true);
    expect(store.getState().uiShell.checklistDismissed).toBe(true);
    expect(window.localStorage.getItem('zenvora.welcomeDismissed.default')).toBe('true');
    expect(window.localStorage.getItem('zenvora.checklistDismissed.default')).toBe('true');

    // Tenant isolation: switching to emea-core starts fresh
    store.dispatch(setActiveTenantId('emea-core'));
    expect(store.getState().uiShell.welcomeDismissed).toBe(false);
    expect(store.getState().uiShell.checklistDismissed).toBe(false);

    // Switching back to default restores persisted dismissed state
    store.dispatch(setActiveTenantId('default'));
    expect(store.getState().uiShell.welcomeDismissed).toBe(true);
    expect(store.getState().uiShell.checklistDismissed).toBe(true);

    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/help/guides']}>
          <HelpPage />
        </MemoryRouter>
      </Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Re-open Welcome screen' }));
    expect(store.getState().uiShell.welcomeDismissed).toBe(false);
    expect(window.localStorage.getItem('zenvora.welcomeDismissed.default')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: 'Show Setup checklist' }));
    expect(store.getState().uiShell.checklistDismissed).toBe(false);
    expect(window.localStorage.getItem('zenvora.checklistDismissed.default')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: 'Explore with sample data' }));
    expect(store.getState().uiShell.dataMode).toBe('demo');
    fireEvent.click(screen.getByRole('button', { name: 'Exit sample data' }));
    expect(store.getState().uiShell.dataMode).toBe('live');

    store.dispatch(setDataMode('demo'));
    expect(window.localStorage.getItem('zenvora.dataMode')).toBe('demo');
  });

  it('KeyboardShortcutsModal renders global shortcuts and g-* navigation chords', () => {
    const store = createAppStore();
    render(
      <Provider store={store}>
        <KeyboardShortcutsModal open={true} onClose={() => {}} />
      </Provider>,
    );
    const modal = screen.getByTestId('keyboard-shortcuts-modal');
    expect(modal).toBeInTheDocument();
    expect(modal).toHaveTextContent('Open command palette');
    expect(modal).toHaveTextContent('Show keyboard shortcuts');
    expect(modal).toHaveTextContent('Service Health & SLOs');
    expect(modal).toHaveTextContent('Help Center');
  });
});
