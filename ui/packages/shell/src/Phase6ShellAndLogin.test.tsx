import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from './layout/AppShell';
import { LoginPage } from './layout/LoginPage';
import { createAppStore } from './store/store';

vi.mock('echarts', () => ({
  init: vi.fn(() => ({ setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() })),
  graphic: { LinearGradient: vi.fn() },
}));

vi.mock('@microsoft/fetch-event-source', () => ({
  fetchEventSource: vi.fn(async () => undefined),
}));

vi.mock('cytoscape', () => ({
  default: vi.fn(() => ({
    on: vi.fn(),
    getElementById: vi.fn(() => ({ select: vi.fn() })),
    style: vi.fn(() => ({ fromJson: vi.fn(() => ({ update: vi.fn() })) })),
    destroy: vi.fn(),
  })),
}));

class MockResizeObserver {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({}), { status: 200 })),
  );
});

describe('Phase 6 Shell, Theme, Admin Menu & Logo', () => {
  it('Local admin menu opens, shows Profile/Settings/Sign out, signs out, and closes', async () => {
    const store = createAppStore();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/metrics']}>
          <AppShell />
        </MemoryRouter>
      </Provider>,
    );

    const trigger = screen.getByRole('button', { name: /Workspace authentication menu/i });
    fireEvent.click(trigger);

    expect(screen.getByRole('menuitem', { name: 'Profile' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Settings' })).toBeInTheDocument();
    const signOutItem = screen.getByRole('menuitem', { name: 'Sign out' });
    expect(signOutItem).toBeInTheDocument();

    fireEvent.click(signOutItem);
    expect(store.getState().auth.token).toBe('');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByTestId('app-shell')).toBeInTheDocument();
    });
  });

  it('Theme toggle inside profile menu switches dark/light and persists choice', async () => {
    const store = createAppStore();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/metrics']}>
          <AppShell />
        </MemoryRouter>
      </Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Workspace authentication menu/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Switch to light theme' }));
    expect(window.localStorage.getItem('zenvora.themeMode')).toBe('light');

    await waitFor(() => {
      expect(screen.getByTestId('app-shell')).toHaveAttribute('data-theme', 'light');
    });

    fireEvent.click(screen.getByRole('button', { name: /Workspace authentication menu/i }));
    expect(screen.getByRole('menuitem', { name: 'Switch to dark theme' })).toBeInTheDocument();
  });

  it('Sidebar omits Demos, highlights active route, and renders ZenvoraLogo in top area', async () => {
    const store = createAppStore();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/metrics']}>
          <AppShell />
        </MemoryRouter>
      </Provider>,
    );

    const nav = screen.getByRole('navigation', { name: 'Primary sections' });
    expect(nav).not.toHaveTextContent('Demos');
    expect(screen.queryByText('TOKEN')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Metrics' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getAllByTestId('zenvora-logo').length).toBeGreaterThanOrEqual(1);

    await waitFor(() => {
      expect(screen.getByTestId('app-shell')).toBeInTheDocument();
    });
  });
});

describe('Phase 6 LoginPage (U3-01, U3-03, U3-04)', () => {
  it('omits LDAP admin setup, renders 3 true promises and offline SVG preview, and signs in via Advanced API token under reduced-motion', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const store = createAppStore();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/login']}>
          <LoginPage />
        </MemoryRouter>
      </Provider>,
    );

    // U3-01: No LDAP admin configuration on unauthenticated /#/login
    expect(screen.queryByTestId('ldap-setup-panel')).not.toBeInTheDocument();
    expect(screen.queryByText('Save LDAP Server')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('LDAP Server Name')).not.toBeInTheDocument();

    // U3-04: 3 true promises and offline SVG product preview
    expect(screen.getByText('One place to see everything')).toBeInTheDocument();
    expect(screen.getByText('Know what is wrong and why')).toBeInTheDocument();
    expect(screen.getByText('Your data stays with you')).toBeInTheDocument();
    expect(
      screen.getByRole('img', {
        name: /Offline preview of Zenvora workspace/i,
      }),
    ).toBeInTheDocument();

    // U3-03: Collapsible Advanced -> Use API token
    const advancedBtn = screen.getByRole('button', { name: /Advanced/i });
    expect(advancedBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(advancedBtn);
    expect(advancedBtn).toHaveAttribute('aria-expanded', 'true');

    const tokenInput = screen.getByLabelText('Bearer Token');
    fireEvent.change(tokenInput, { target: { value: '' } });
    const tokenForm = tokenInput.closest('form');
    expect(tokenForm).not.toBeNull();
    fireEvent.submit(tokenForm!);

    expect(screen.getByRole('alert')).toBeInTheDocument();

    fireEvent.change(tokenInput, { target: { value: 'hb_valid_test_token_123' } });
    fireEvent.submit(tokenForm!);
    expect(store.getState().auth.token).toBe('hb_valid_test_token_123');
    expect(JSON.stringify(window.localStorage)).not.toContain('hb_valid_test_token_123');
  });
});
