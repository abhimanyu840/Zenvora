import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { describe, expect, it, vi } from 'vitest';
import {
  Button,
  CommandPalette,
  Drawer,
  EmptyState,
  ErrorPanel,
  getBaseChartTheme,
  ZenvoraLogo,
  Icon,
  KpiSparkCard,
  Modal,
  PageHeader,
  PopoverMenu,
  Sparkline,
  StatusPill,
  TechnicalDetails,
  ToastRegion,
  type CommandItem,
  type ToastItem,
} from '../index';

describe('@zenvora/design-system primitives', () => {
  it('Modal opens via showModal(), closes on button & Esc, and resets returnValue', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <Modal open={false} onClose={onClose} title="Connect Source">
        <p>Modal body</p>
      </Modal>,
    );

    const dialog = document.querySelector('dialog') as HTMLDialogElement;
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute('closedby', 'any');
    expect(dialog).not.toHaveAttribute('open');

    rerender(
      <Modal open={true} onClose={onClose} title="Connect Source">
        <p>Modal body</p>
      </Modal>,
    );

    expect(dialog).toHaveAttribute('open');
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    dialog.returnValue = 'stale-value';
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog.returnValue).toBe('');
    expect(dialog).not.toHaveAttribute('open');

    // Re-open (parent sets open=false on close, then open=true to reopen)
    rerender(
      <Modal open={false} onClose={onClose} title="Connect Source">
        <p>Modal body</p>
      </Modal>,
    );
    rerender(
      <Modal open={true} onClose={onClose} title="Connect Source">
        <p>Modal body</p>
      </Modal>,
    );
    expect(dialog).toHaveAttribute('open');
    dialog.returnValue = 'esc-close';
    dialog.close();
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(dialog.returnValue).toBe('');
  });

  it('Drawer supports blocking modal mode and non-blocking show() mode', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <Drawer open={true} onClose={onClose} title="Inspector" side="left" blocking={false}>
        <div>Inspector content</div>
      </Drawer>,
    );

    const dialog = document.querySelector('dialog') as HTMLDialogElement;
    expect(dialog).toHaveAttribute('open');
    expect(dialog).not.toHaveAttribute('aria-modal');
    expect(dialog).toHaveAttribute('data-side', 'left');

    rerender(
      <Drawer open={true} onClose={onClose} title="Inspector" side="right" blocking={true}>
        <div>Inspector content</div>
      </Drawer>,
    );
    // Close then reopen in blocking mode
    rerender(
      <Drawer open={false} onClose={onClose} title="Inspector" side="right" blocking={true}>
        <div>Inspector content</div>
      </Drawer>,
    );
    rerender(
      <Drawer open={true} onClose={onClose} title="Inspector" side="right" blocking={true}>
        <div>Inspector content</div>
      </Drawer>,
    );
    expect(dialog).toHaveAttribute('open');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('data-side', 'right');
  });

  it('PopoverMenu opens anchored panel on click and closes on select', () => {
    const onSelect = vi.fn();
    render(
      <PopoverMenu
        triggerLabel="Switch Tenant"
        items={[
          { id: 'default', label: 'Default Tenant' },
          { id: 'prod-eu', label: 'Production EU' },
        ]}
        onSelect={onSelect}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Switch Tenant' });
    const targetId = trigger.getAttribute('popovertarget');
    expect(targetId).toBeTruthy();

    expect(document.getElementById(targetId!)).toBeNull();

    fireEvent.click(trigger);
    const panel = document.getElementById(targetId!) as HTMLElement;
    expect(panel).toHaveAttribute('data-popover-open', 'true');

    fireEvent.click(screen.getByRole('menuitem', { name: 'Production EU' }));
    expect(onSelect).toHaveBeenCalledWith({ id: 'prod-eu', label: 'Production EU' });
    expect(document.getElementById(targetId!)).toBeNull();
  });

  it('ToastRegion renders accessible live-region notifications and handles dismiss', () => {
    const onDismiss = vi.fn();
    const toasts: ToastItem[] = [
      { id: 't-1', title: 'Connection verified', description: 'Latency 4.2 ms', tone: 'ok' },
      { id: 't-2', title: 'Rate limit warning', tone: 'warn' },
    ];

    render(<ToastRegion toasts={toasts} onDismiss={onDismiss} />);

    const region = screen.getByRole('status');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByText('Connection verified')).toBeInTheDocument();
    expect(screen.getByText('Latency 4.2 ms')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Connection verified' }));
    expect(onDismiss).toHaveBeenCalledWith('t-1');
  });

  it('StatusPill, Icon, ZenvoraLogo, and KpiSparkCard render cleanly with zero external URLs', () => {
    const { container } = render(
      <div>
        <StatusPill tone="ok" label="All systems operational" pulse />
        <StatusPill tone="info" label="Air-gapped" />
        <Icon name="topology" size={20} />
        <ZenvoraLogo size={32} />
        <Sparkline values={[12, 18, 15, 24, 21]} label="CPU trend" />
        <KpiSparkCard
          label="Monitored Hosts"
          value="1,248"
          delta="99.4% online"
          deltaTone="ok"
          icon="hosts"
          sparkline={[98, 99, 99.1, 99.4]}
        />
      </div>,
    );

    expect(screen.getByText('All systems operational')).toBeInTheDocument();
    expect(screen.getByText('Air-gapped')).toBeInTheDocument();
    expect(screen.getByText('Monitored Hosts')).toBeInTheDocument();
    expect(screen.getByText('1,248')).toBeInTheDocument();
    expect(screen.getByText('99.4% online')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'CPU trend' })).toBeInTheDocument();

    const svgs = container.querySelectorAll('svg');
    expect(svgs.length).toBeGreaterThanOrEqual(4);
    expect(container.innerHTML).not.toMatch(/https?:\/\//i);
  });

  it('CommandPalette filters items, supports ArrowDown/ArrowUp/Enter, and closes on Esc', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const items: CommandItem[] = [
      { id: 'metrics', label: 'Live Metrics', group: 'Observe', keywords: ['cpu', 'charts'], icon: 'metrics' },
      { id: 'hosts', label: 'Host Inventory', group: 'Observe', keywords: ['servers', 'nodes'], icon: 'hosts' },
      { id: 'topology', label: 'Topology', group: 'Command', keywords: ['cmdb', 'graph'], icon: 'topology' },
    ];

    render(<CommandPalette open={true} onClose={onClose} items={items} onSelect={onSelect} />);

    const dialog = document.querySelector('dialog') as HTMLDialogElement;
    expect(dialog).toHaveAttribute('open');
    expect(dialog).toHaveAttribute('closedby', 'any');

    const input = screen.getByRole('combobox', { name: 'Search commands' });
    expect(input).toHaveFocus();

    fireEvent.change(input, { target: { value: 'cmdb' } });
    expect(screen.getByText('Topology')).toBeInTheDocument();
    expect(screen.queryByText('Live Metrics')).not.toBeInTheDocument();

    // Clear filter and test keyboard navigation
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith(items[1]);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Escape closes dialog
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('PageHeader renders h2 title, description, actions, and Help link or button', () => {
    const onHelpClick = vi.fn();
    const { rerender } = render(
      <PageHeader
        title="Servers & Devices"
        description="Check health and status of your monitored machines."
        primaryAction={<button type="button">Add server</button>}
        secondaryControls={<span>Updated 1m ago</span>}
        helpTo="/help/glossary"
      />,
    );

    expect(screen.getByRole('heading', { level: 2, name: 'Servers & Devices' })).toBeInTheDocument();
    expect(screen.getByText('Check health and status of your monitored machines.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add server' })).toBeInTheDocument();
    expect(screen.getByText('Updated 1m ago')).toBeInTheDocument();
    const helpLink = screen.getByRole('link', { name: 'Help' });
    expect(helpLink).toHaveAttribute('href', '#/help/glossary');

    rerender(
      <PageHeader
        title="Home"
        description="Overview of your environment."
        helpLabel="Need help?"
        onHelpClick={onHelpClick}
      />,
    );

    const helpButton = screen.getByRole('button', { name: 'Need help?' });
    fireEvent.click(helpButton);
    expect(onHelpClick).toHaveBeenCalledTimes(1);
  });

  it('TechnicalDetails is collapsed by default and toggles content on click', () => {
    render(
      <TechnicalDetails>
        <span>ClickHouse Gorilla+ZSTD</span>
      </TechnicalDetails>,
    );

    const toggle = screen.getByRole('button', { name: 'Show technical details' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('ClickHouse Gorilla+ZSTD')).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveTextContent('Hide technical details');
    expect(screen.getByRole('region')).toHaveTextContent('ClickHouse Gorilla+ZSTD');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('ClickHouse Gorilla+ZSTD')).not.toBeInTheDocument();
  });

  it('Icon renders inline SVGs for new icon names with no external URLs', () => {
    const { container } = render(
      <div>
        <Icon name="help" size={16} />
        <Icon name="bell" size={16} />
        <Icon name="dashboard" size={16} />
        <Icon name="report" size={16} />
        <Icon name="info" size={16} />
      </div>,
    );

    for (const name of ['help', 'bell', 'dashboard', 'report', 'info']) {
      expect(container.querySelector(`svg[data-icon="${name}"]`)).toBeInTheDocument();
    }
    expect(container.innerHTML).not.toMatch(/https?:\/\//i);
  });

  it('EmptyState preserves simple { message } mode and supports contextual rich mode', () => {
    const { rerender } = render(<EmptyState message="No records yet." />);
    expect(screen.getByText('No records yet.')).toBeInTheDocument();

    rerender(
      <EmptyState
        icon="hosts"
        title="No servers reporting yet"
        description="Add a server monitor to see CPU, memory, and disk."
        primaryAction={<button type="button">Add a server</button>}
        secondaryAction={<button type="button">Learn more</button>}
        sampleAction={<button type="button">Explore with sample data</button>}
      />,
    );
    expect(screen.getByRole('heading', { level: 3, name: 'No servers reporting yet' })).toBeInTheDocument();
    expect(screen.getByText('Add a server monitor to see CPU, memory, and disk.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a server' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Learn more' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Explore with sample data' })).toBeInTheDocument();
  });

  it('PageHeader renders in-context "?" help button when onInContextHelpClick is provided', () => {
    const onInContextHelpClick = vi.fn();
    render(
      <PageHeader
        title="Problems"
        description="Review active incidents."
        inContextHelpLabel="Quick help for Problems"
        onInContextHelpClick={onInContextHelpClick}
      />,
    );
    const btn = screen.getByRole('button', { name: 'Quick help for Problems' });
    fireEvent.click(btn);
    expect(onInContextHelpClick).toHaveBeenCalledTimes(1);
  });

  it('Button renders sm and md sizes cleanly', () => {
    render(
      <div>
        <Button size="sm" variant="secondary">
          Compact
        </Button>
        <Button size="md" variant="primary">
          Default
        </Button>
      </div>,
    );

    expect(screen.getByRole('button', { name: 'Compact' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Default' })).toBeInTheDocument();
  });

  it('EmptyState renders custom illustration when provided and falls back to Icon when omitted', () => {
    const { container, rerender } = render(
      <EmptyState
        icon="hosts"
        illustration={<div data-testid="custom-illustration">Illustration</div>}
        title="No hosts"
        description="Connect an agent."
      />,
    );

    expect(screen.getByTestId('custom-illustration')).toBeInTheDocument();
    expect(container.querySelector('svg[data-icon="hosts"]')).not.toBeInTheDocument();

    rerender(<EmptyState icon="hosts" title="No hosts" description="Connect an agent." />);
    expect(screen.queryByTestId('custom-illustration')).not.toBeInTheDocument();
    expect(container.querySelector('svg[data-icon="hosts"]')).toBeInTheDocument();
  });

  it('KpiSparkCard omits sparkline SVG when sparkline prop is undefined', () => {
    const { container } = render(
      <KpiSparkCard label="CPU Usage" value="42" unit="%" delta="+2%" deltaTone="ok" />,
    );

    expect(screen.getByText('CPU Usage')).toBeInTheDocument();
    expect(screen.getByText('42')).toBeInTheDocument();
    expect(container.querySelector('svg')).not.toBeInTheDocument();
  });

  it('ErrorPanel renders sentence-case causeTag, product-neutral copy, and onRetry callback', () => {
    const onRetry = vi.fn();
    render(
      <ErrorPanel
        error={{ message: 'Failed to fetch', status: 503, requestId: 'req-42' }}
        onRetry={onRetry}
      />,
    );

    expect(screen.getByText('Server')).toBeInTheDocument();
    expect(screen.getByText('Request ID: req-42')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('PopoverMenu navigates items with ArrowDown/ArrowUp and restores focus on Escape', () => {
    const onSelect = vi.fn();
    render(
      <PopoverMenu
        triggerLabel="Actions"
        items={[
          { id: 'edit', label: 'Edit' },
          { id: 'delete', label: 'Delete' },
        ]}
        onSelect={onSelect}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Actions' });
    trigger.focus();
    fireEvent.click(trigger);

    const editItem = screen.getByRole('menuitem', { name: 'Edit' });
    const deleteItem = screen.getByRole('menuitem', { name: 'Delete' });
    expect(editItem).toHaveFocus();

    fireEvent.keyDown(document, { key: 'ArrowDown' });
    expect(deleteItem).toHaveFocus();

    fireEvent.keyDown(document, { key: 'ArrowUp' });
    expect(editItem).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('Drawer captures activeElement before opening and restores focus on close', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <div>
        <button type="button">Open drawer</button>
        <Drawer open={false} onClose={onClose} title="Details">
          <button type="button">Inside</button>
        </Drawer>
      </div>,
    );

    const opener = screen.getByRole('button', { name: 'Open drawer' });
    opener.focus();
    expect(opener).toHaveFocus();

    rerender(
      <div>
        <button type="button">Open drawer</button>
        <Drawer open={true} onClose={onClose} title="Details">
          <button type="button">Inside</button>
        </Drawer>
      </div>,
    );

    const insideBtn = screen.getByRole('button', { name: 'Inside' });
    insideBtn.focus();
    expect(insideBtn).toHaveFocus();

    rerender(
      <div>
        <button type="button">Open drawer</button>
        <Drawer open={false} onClose={onClose} title="Details">
          <button type="button">Inside</button>
        </Drawer>
      </div>,
    );

    expect(opener).toHaveFocus();
  });

  it('getBaseChartTheme respects highContrast, reducedMotion, and colorBlindMode', () => {
    const hcTheme = getBaseChartTheme('dark', {
      highContrast: true,
      reducedMotion: true,
      colorBlindMode: 'high-differentiation',
    });

    expect(hcTheme.animation).toBe(false);
    expect(hcTheme.animationDuration).toBe(0);
    expect(hcTheme.tooltip.backgroundColor).toBe('#000000');
    expect(hcTheme.tooltip.borderWidth).toBe(2);
    expect(hcTheme.tooltip.textStyle.color).toBe('#FFFFFF');
    expect(hcTheme.color[0]).toBe('#E69F00');
  });
});
