import { useMemo } from 'react';
import { useSearchParams } from 'react-router';
import * as stylex from '@stylexjs/stylex';
import { Badge, PageHeader } from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { openHelpDrawer, useAppDispatch, useI18n } from '@zenvora/shell';
import { CapacityTab } from './tabs/CapacityTab';
import { ChangesTab } from './tabs/ChangesTab';
import { ExecutiveTab } from './tabs/ExecutiveTab';
import { ServicesTab } from './tabs/ServicesTab';
import { SlosTab } from './tabs/SlosTab';

export type ServiceHealthTabId =
  | 'services'
  | 'slos'
  | 'capacity'
  | 'changes'
  | 'executive';

const VALID_TABS: readonly ServiceHealthTabId[] = [
  'services',
  'slos',
  'capacity',
  'changes',
  'executive',
];

const TAB_LABELS: Record<ServiceHealthTabId, string> = {
  services: 'Services',
  slos: 'SLOs & Budgets',
  capacity: 'Capacity Forecasts',
  changes: 'Change Events',
  executive: 'Executive Summary',
};

function normalizeTab(raw: string | null): ServiceHealthTabId {
  if (raw && (VALID_TABS as readonly string[]).includes(raw)) {
    return raw as ServiceHealthTabId;
  }
  return 'services';
}

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceLg,
    width: '100%',
  },
  tabList: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: tokens.spaceXs,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
    paddingBottom: tokens.spaceSm,
  },
  tabButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: tokens.spaceXs,
    paddingBlock: '7px',
    paddingInline: '14px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    backgroundColor: 'transparent',
    color: tokens.textSecondary,
    fontSize: '13px',
    fontWeight: 600,
    fontFamily: tokens.fontSans,
    cursor: 'pointer',
    transitionProperty: 'background-color, color, border-color',
    transitionDuration: '130ms',
    transitionTimingFunction: 'ease-out',
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
      color: tokens.textPrimary,
    },
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
    },
  },
  tabButtonActive: {
    backgroundColor: tokens.accentSoft,
    borderColor: tokens.accentPrimary,
    color: tokens.accentPrimary,
  },
  panel: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
});

export function ServiceHealthSlosView() {
  const { t: _t } = useI18n();
  const dispatch = useAppDispatch();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = useMemo(() => normalizeTab(searchParams.get('tab')), [searchParams]);

  const handleSelectTab = (tab: ServiceHealthTabId) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };

  return (
    <div {...stylex.props(styles.root)}>
      <PageHeader
        title="Service Health, SLOs & Capacity"
        description="Monitor business service health, SLO error budgets, capacity forecasts, change correlations, and executive posture."
        secondaryControls={<Badge tone="neutral">Tenant-scoped</Badge>}
        onInContextHelpClick={() => dispatch(openHelpDrawer('slos'))}
      />

      <div role="tablist" aria-label="Service health sections" {...stylex.props(styles.tabList)}>
        {VALID_TABS.map((tabId) => {
          const isSelected = activeTab === tabId;
          return (
            <button
              key={tabId}
              id={`service-health-tab-${tabId}`}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={`service-health-panel-${tabId}`}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => handleSelectTab(tabId)}
              {...stylex.props(styles.tabButton, isSelected && styles.tabButtonActive)}
            >
              {TAB_LABELS[tabId]}
            </button>
          );
        })}
      </div>

      <div
        id={`service-health-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`service-health-tab-${activeTab}`}
        {...stylex.props(styles.panel)}
      >
        {activeTab === 'services' ? <ServicesTab /> : null}
        {activeTab === 'slos' ? <SlosTab /> : null}
        {activeTab === 'capacity' ? <CapacityTab /> : null}
        {activeTab === 'changes' ? <ChangesTab /> : null}
        {activeTab === 'executive' ? <ExecutiveTab /> : null}
      </div>
    </div>
  );
}
