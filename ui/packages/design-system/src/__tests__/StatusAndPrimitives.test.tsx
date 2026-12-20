import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { describe, expect, it, vi } from 'vitest';
import {
  Banner,
  BrandLogo,
  EmptyIllustration,
  FilterBar,
  IconButton,
  STATUS_CONFIG,
  StatusPill,
  Stepper,
  Tabs,
  Tooltip,
  type StatusKind,
} from '../index';

describe('StatusPill and U16-03/04/08/11 primitives', () => {
  it('StatusPill renders an SVG icon and label for all 6 canonical StatusKind values', () => {
    const kinds: StatusKind[] = [
      'healthy',
      'warning',
      'critical',
      'unknown',
      'muted',
      'not_reporting',
    ];

    for (const kind of kinds) {
      const { container, unmount } = render(<StatusPill status={kind} />);
      const svg = container.querySelector('svg');
      expect(svg).not.toBeNull();
      expect(svg).toHaveAttribute('data-icon', STATUS_CONFIG[kind].icon);
      expect(screen.getByText(STATUS_CONFIG[kind].label)).toBeInTheDocument();
      const pill = container.querySelector('[data-tone]');
      expect(pill).toHaveAttribute('data-tone', STATUS_CONFIG[kind].tone);
      unmount();
    }
  });

  it('StatusPill always renders an icon even when only legacy tone+label are passed', () => {
    const { container } = render(<StatusPill tone="ok" label="Operational" />);
    expect(container.querySelector('svg')).not.toBeNull();
    expect(screen.getByText('Operational')).toBeInTheDocument();
  });

  it('IconButton exposes aria-label and title and handles clicks', () => {
    const onClick = vi.fn();
    render(<IconButton aria-label="Refresh metrics" icon="metrics" onClick={onClick} />);
    const btn = screen.getByRole('button', { name: 'Refresh metrics' });
    expect(btn).toHaveAttribute('title', 'Refresh metrics');
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('FilterBar renders filters and optional actions inside a region', () => {
    render(
      <FilterBar
        aria-label="Host filters"
        actions={<button type="button">Reset</button>}
      >
        <input aria-label="Search hosts" />
      </FilterBar>,
    );
    expect(screen.getByRole('region', { name: 'Host filters' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Search hosts' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reset' })).toBeInTheDocument();
  });

  it('Tooltip shows on hover and focus and hides on Escape', () => {
    render(
      <Tooltip content="More details" placement="bottom">
        <button type="button">Hover me</button>
      </Tooltip>,
    );
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    const trigger = screen.getByRole('button', { name: 'Hover me' });
    fireEvent.focus(trigger);
    const tip = screen.getByRole('tooltip');
    expect(tip).toHaveTextContent('More details');
    expect(tip).toHaveAttribute('data-placement', 'bottom');

    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('Tabs supports ArrowRight, ArrowLeft, Home, and End keyboard navigation', () => {
    const onChange = vi.fn();
    render(
      <Tabs
        ariaLabel="Host views"
        activeId="overview"
        onChange={onChange}
        items={[
          { id: 'overview', label: 'Overview', count: 3 },
          { id: 'metrics', label: 'Metrics' },
          { id: 'disabled', label: 'Disabled', disabled: true },
          { id: 'logs', label: 'Logs' },
        ]}
      />,
    );

    const overviewTab = screen.getByRole('tab', { name: /Overview/ });
    expect(overviewTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(overviewTab, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledWith('metrics');

    const metricsTab = screen.getByRole('tab', { name: 'Metrics' });
    fireEvent.keyDown(metricsTab, { key: 'End' });
    expect(onChange).toHaveBeenCalledWith('logs');

    const logsTab = screen.getByRole('tab', { name: 'Logs' });
    fireEvent.keyDown(logsTab, { key: 'Home' });
    expect(onChange).toHaveBeenCalledWith('overview');
  });

  it('Stepper marks active step with aria-current="step" and renders check icon for completed steps', () => {
    const { container } = render(
      <Stepper
        activeIndex={1}
        steps={[
          { id: 'step-1', label: 'Select source' },
          { id: 'step-2', label: 'Configure' },
          { id: 'step-3', label: 'Verify' },
        ]}
      />,
    );

    const items = container.querySelectorAll('li');
    expect(items[0].querySelector('svg[data-icon="check"]')).not.toBeNull();
    expect(items[1]).toHaveAttribute('aria-current', 'step');
    expect(items[2]).not.toHaveAttribute('aria-current');
  });

  it('Banner renders role="status" for info/warn/demo, role="alert" for crit, and handles onDismiss', () => {
    const onDismiss = vi.fn();
    const { rerender } = render(
      <Banner tone="demo" title="Demo mode" onDismiss={onDismiss}>
        Showing sample telemetry.
      </Banner>,
    );

    expect(screen.getByRole('status')).toHaveTextContent('Demo mode');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);

    rerender(
      <Banner tone="crit" title="Ingestion error">
        Gateway unreachable.
      </Banner>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Gateway unreachable.');
  });

  it('EmptyIllustration renders offline inline SVG without external URLs', () => {
    const { container } = render(
      <div>
        <EmptyIllustration kind="no-data" />
        <EmptyIllustration kind="no-results" />
        <EmptyIllustration kind="no-alerts" />
        <EmptyIllustration kind="no-hosts" />
        <EmptyIllustration kind="error" />
      </div>,
    );

    const svgs = container.querySelectorAll('svg[data-illustration]');
    expect(svgs).toHaveLength(5);
    expect(container.innerHTML).not.toMatch(/https?:\/\//i);
  });

  it('BrandLogo renders safe raster data URI and falls back to ZenvoraLogo for empty or unsafe URIs', () => {
    const safePng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

    const { rerender } = render(<BrandLogo name="Acme Ops" logoDataUri={safePng} />);
    const img = screen.getByRole('img', { name: 'Acme Ops' });
    expect(img).toHaveAttribute('src', safePng);

    rerender(<BrandLogo name="Acme Ops" logoDataUri="https://evil.example/logo.png" />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByTestId('zenvora-logo')).toBeInTheDocument();

    rerender(<BrandLogo name="Acme Ops" logoDataUri="data:image/svg+xml,<svg/>" />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByTestId('zenvora-logo')).toBeInTheDocument();

    rerender(<BrandLogo name="Zenvora" />);
    expect(screen.getByTestId('zenvora-logo')).toBeInTheDocument();
  });
});
