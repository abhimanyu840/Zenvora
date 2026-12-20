import { useNavigate } from 'react-router';
import * as stylex from '@stylexjs/stylex';
import { Button, Card, EmptyState, PageHeader } from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { useI18n } from '../i18n';

const styles = stylex.create({
  page: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceLg,
  },
  tabs: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: tokens.spaceSm,
  },
});

function DashboardsReportsTabs({ active }: { active: 'dashboards' | 'reports' }) {
  const navigate = useNavigate();
  const { t } = useI18n();

  return (
    <div role="tablist" aria-label={t('nav.dashboardsAndReports')} {...stylex.props(styles.tabs)}>
      <Button
        type="button"
        role="tab"
        aria-selected={active === 'dashboards'}
        variant={active === 'dashboards' ? 'primary' : 'secondary'}
        onClick={() => navigate('/dashboards')}
      >
        {t('nav.dashboards')}
      </Button>
      <Button
        type="button"
        role="tab"
        aria-selected={active === 'reports'}
        variant={active === 'reports' ? 'primary' : 'secondary'}
        onClick={() => navigate('/reports')}
      >
        {t('nav.reports')}
      </Button>
    </div>
  );
}

export function DashboardsView() {
  const { t } = useI18n();

  return (
    <div {...stylex.props(styles.page)}>
      <PageHeader
        title={t('pages.dashboards.title')}
        description={t('pages.dashboards.description')}
        helpLabel={t('header.helpLabel')}
        helpTo="#/help/guides"
        secondaryControls={<DashboardsReportsTabs active="dashboards" />}
      />
      <Card>
        <EmptyState message="No custom dashboards are configured yet. Once team dashboards are created, pinned charts and capacity views will appear here." />
      </Card>
    </div>
  );
}

export function ReportsView() {
  const { t } = useI18n();

  return (
    <div {...stylex.props(styles.page)}>
      <PageHeader
        title={t('pages.reports.title')}
        description={t('pages.reports.description')}
        helpLabel={t('header.helpLabel')}
        helpTo="#/help/guides"
        secondaryControls={<DashboardsReportsTabs active="reports" />}
      />
      <Card>
        <EmptyState message="No scheduled reports are configured yet. Availability summaries and SLA export schedules will appear here once enabled." />
      </Card>
    </div>
  );
}
