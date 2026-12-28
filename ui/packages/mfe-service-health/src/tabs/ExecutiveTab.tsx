import { useCallback, useEffect, useRef, useState } from 'react';
import * as echarts from 'echarts';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  CardListSkeleton,
  EmptyState,
  ErrorPanel,
  StatusPill,
  getBaseChartTheme,
  prefersReducedMotion,
  type StatusPillTone,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { resolveTheme, serializeApiError, useAppSelector } from '@zenvora/shell';
import { DEMO_EXECUTIVE_SUMMARY } from '../demoData';
import {
  downloadExecutiveExport,
  getExecutiveSummary,
  type ExecutiveSummary,
  type ExecutiveTrendPoint,
} from '../serviceHealthApi';

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
    '@media print': {
      gap: '12px',
    },
  },
  toolbar: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    '@media print': {
      display: 'none',
    },
  },
  toolbarLeft: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  kpiGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(156px, 1fr))',
    gap: tokens.spaceMd,
  },
  kpiCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  kpiLabel: {
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  kpiValue: {
    fontSize: '22px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
  },
  kpiSub: {
    fontSize: '12px',
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
  },
  sectionTitle: {
    margin: 0,
    fontSize: '14px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  severityGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))',
    gap: tokens.spaceSm,
    marginTop: tokens.spaceSm,
  },
  severityCell: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    padding: tokens.spaceSm,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.bgCanvas,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
  },
  severityName: {
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  severityCount: {
    fontSize: '18px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
  },
  twoCol: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))',
    gap: tokens.spaceMd,
    alignItems: 'start',
  },
  riskList: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
    marginTop: tokens.spaceSm,
  },
  riskItem: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    padding: tokens.spaceSm,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.bgCanvas,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
  },
  riskHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  riskTitle: {
    fontSize: '13px',
    fontWeight: 600,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  riskDetail: {
    fontSize: '12px',
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
  },
  chartContainer: {
    width: '100%',
    height: '220px',
    marginTop: tokens.spaceSm,
  },
});

const SEVERITY_KEYS = ['critical', 'high', 'warning', 'medium', 'low'] as const;

function riskTone(severity: 'critical' | 'warning'): StatusPillTone {
  return severity === 'critical' ? 'crit' : 'warn';
}

function ExecutiveTrendChart({ trend }: { trend: ExecutiveTrendPoint[] }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const themeMode = useAppSelector((state) => state.uiShell.themeMode);
  const systemTheme = useAppSelector((state) => state.uiShell.systemTheme);
  const resolvedTheme = resolveTheme(themeMode, systemTheme);

  useEffect(() => {
    if (trend.length === 0 || !containerRef.current) {
      return undefined;
    }

    const chart = echarts.init(containerRef.current);
    const baseTheme = getBaseChartTheme(resolvedTheme, {
      reducedMotion: prefersReducedMotion(),
    });

    const dates = trend.map((pt) => pt.date);
    const incidents = trend.map((pt) => pt.incidents_opened);
    const changes = trend.map((pt) => pt.changes_recorded);

    chart.setOption({
      ...baseTheme,
      grid: { ...baseTheme.grid, left: 36, right: 16, top: 20, bottom: 26, containLabel: false },
      tooltip: {
        ...baseTheme.tooltip,
        renderMode: 'richText',
        formatter: (params: unknown) => {
          const items = Array.isArray(params) ? params : [];
          if (items.length === 0) return '';
          const first = items[0] as { dataIndex?: number; axisValue?: string };
          const idx = typeof first.dataIndex === 'number' ? first.dataIndex : 0;
          const pt = trend[idx];
          if (!pt) return '';
          return `${pt.date}\nIncidents opened: ${pt.incidents_opened}\nChanges recorded: ${pt.changes_recorded}`;
        },
      },
      xAxis: {
        ...baseTheme.xAxis,
        type: 'category',
        data: dates,
      },
      yAxis: {
        ...baseTheme.yAxis,
        type: 'value',
        minInterval: 1,
        splitLine: { lineStyle: { ...baseTheme.yAxis.splitLine.lineStyle, type: 'dashed' } },
      },
      series: [
        {
          name: 'Incidents opened',
          type: 'line',
          data: incidents,
          smooth: false,
          lineStyle: { color: '#F87171', width: 2 },
          itemStyle: { color: '#F87171' },
        },
        {
          name: 'Changes recorded',
          type: 'line',
          data: changes,
          smooth: false,
          lineStyle: { color: '#38BDF8', width: 2, type: 'dashed' },
          itemStyle: { color: '#38BDF8' },
        },
      ],
    });

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            chart.resize();
          })
        : null;
    observer?.observe(containerRef.current);

    return () => {
      observer?.disconnect();
      chart.dispose();
    };
  }, [trend, resolvedTheme]);

  if (trend.length === 0) {
    return (
      <EmptyState
        icon="metrics"
        title="No trend history yet"
        description="Daily incident and change counts will plot here once events are recorded."
      />
    );
  }

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label="Incidents and changes daily trend chart"
      {...stylex.props(styles.chartContainer)}
    />
  );
}

export function ExecutiveTab() {
  const token = useAppSelector((state) => state.auth.token);
  const dataMode = useAppSelector((state) => state.uiShell.dataMode);
  const isDemo = dataMode === 'demo';

  const [summary, setSummary] = useState<ExecutiveSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ReturnType<typeof serializeApiError> | null>(null);
  const [exporting, setExporting] = useState<'pdf' | 'csv' | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    if (isDemo) {
      setSummary(DEMO_EXECUTIVE_SUMMARY);
      setLoading(false);
      return;
    }
    try {
      const res = await getExecutiveSummary(token);
      setSummary(res);
    } catch (err) {
      setError(serializeApiError(err));
    } finally {
      setLoading(false);
    }
  }, [token, isDemo]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const handleExport = async (format: 'pdf' | 'csv') => {
    setExporting(format);
    setExportError(null);
    try {
      await downloadExecutiveExport(token, format);
    } catch (err) {
      setExportError(serializeApiError(err).message);
    } finally {
      setExporting(null);
    }
  };

  return (
    <div {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.toolbar)}>
        <div {...stylex.props(styles.toolbarLeft)}>
          {summary ? (
            <>
              <Badge tone="neutral">Workspace: {summary.workspace_name}</Badge>
              <Badge tone="neutral">
                Generated:{' '}
                {Number.isNaN(Date.parse(summary.generated_at))
                  ? summary.generated_at
                  : new Date(summary.generated_at).toLocaleString()}
              </Badge>
            </>
          ) : null}
        </div>

        <div {...stylex.props(styles.toolbarLeft)}>
          <Button type="button" variant="secondary" onClick={() => void loadSummary()}>
            Refresh
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={exporting !== null}
            onClick={() => void handleExport('csv')}
          >
            {exporting === 'csv' ? 'Exporting CSV…' : 'Export CSV'}
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={exporting !== null}
            onClick={() => void handleExport('pdf')}
          >
            {exporting === 'pdf' ? 'Exporting PDF…' : 'Export PDF'}
          </Button>
        </div>
      </div>

      {exportError ? (
        <ErrorPanel error={{ message: exportError }} title="Executive export failed" />
      ) : null}

      {error ? (
        <ErrorPanel
          error={error}
          title="Unable to load executive summary"
          onRetry={() => void loadSummary()}
        />
      ) : null}

      {loading ? <CardListSkeleton cards={3} /> : null}

      {!loading && !error && summary ? (
        <>
          <div {...stylex.props(styles.kpiGrid)}>
            <Card>
              <div {...stylex.props(styles.kpiCard)}>
                <span {...stylex.props(styles.kpiLabel)}>Availability vs Target</span>
                <span {...stylex.props(styles.kpiValue)}>
                  {summary.availability_avg_pct !== null
                    ? `${summary.availability_avg_pct.toFixed(2)}%`
                    : 'n/a — no SLOs reporting'}
                </span>
                <span {...stylex.props(styles.kpiSub)}>
                  {summary.target_avg_pct !== null
                    ? `Target avg: ${summary.target_avg_pct.toFixed(2)}% (${summary.slos_evaluated}/${summary.slos_total} SLOs reporting)`
                    : `${summary.slos_evaluated}/${summary.slos_total} SLOs reporting`}
                </span>
              </div>
            </Card>

            <Card>
              <div {...stylex.props(styles.kpiCard)}>
                <span {...stylex.props(styles.kpiLabel)}>Services Posture</span>
                <span {...stylex.props(styles.kpiValue)}>
                  {summary.services_healthy}/{summary.services_total} Healthy
                </span>
                <span {...stylex.props(styles.kpiSub)}>
                  {summary.services_degraded} degraded • {summary.services_critical} critical •{' '}
                  {summary.services_no_data} no data
                </span>
              </div>
            </Card>

            <Card>
              <div {...stylex.props(styles.kpiCard)}>
                <span {...stylex.props(styles.kpiLabel)}>SLO Budgets</span>
                <span {...stylex.props(styles.kpiValue)}>
                  {summary.slos_breached} Breached
                </span>
                <span {...stylex.props(styles.kpiSub)}>
                  {summary.slos_warning} warning • {summary.slos_healthy} healthy
                </span>
              </div>
            </Card>

            <Card>
              <div {...stylex.props(styles.kpiCard)}>
                <span {...stylex.props(styles.kpiLabel)}>Open Problems</span>
                <span {...stylex.props(styles.kpiValue)}>{summary.open_problems_total}</span>
                <span {...stylex.props(styles.kpiSub)}>Across active services &amp; hosts</span>
              </div>
            </Card>
          </div>

          <Card>
            <h3 {...stylex.props(styles.sectionTitle)}>Problems by Severity</h3>
            <div {...stylex.props(styles.severityGrid)}>
              {SEVERITY_KEYS.map((sev) => (
                <div key={sev} {...stylex.props(styles.severityCell)}>
                  <span {...stylex.props(styles.severityName)}>{sev}</span>
                  <span {...stylex.props(styles.severityCount)}>
                    {summary.problems_by_severity[sev] ?? 0}
                  </span>
                </div>
              ))}
            </div>
          </Card>

          <div {...stylex.props(styles.twoCol)}>
            <Card>
              <h3 {...stylex.props(styles.sectionTitle)}>Top Risks</h3>
              {summary.top_risks.length === 0 ? (
                <EmptyState
                  icon="report"
                  title="No active risks"
                  description="No breached SLOs or critical capacity saturation forecasts detected."
                />
              ) : (
                <div {...stylex.props(styles.riskList)}>
                  {summary.top_risks.map((risk, idx) => (
                    <div key={`${risk.kind}-${risk.title}-${idx}`} {...stylex.props(styles.riskItem)}>
                      <div {...stylex.props(styles.riskHeader)}>
                        <span {...stylex.props(styles.riskTitle)}>{risk.title}</span>
                        <div {...stylex.props(styles.toolbarLeft)}>
                          <Badge tone="neutral">{risk.kind}</Badge>
                          <StatusPill tone={riskTone(risk.severity)} label={risk.severity} />
                        </div>
                      </div>
                      <span {...stylex.props(styles.riskDetail)}>{risk.detail}</span>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card>
              <h3 {...stylex.props(styles.sectionTitle)}>Incidents &amp; Changes Trend</h3>
              <ExecutiveTrendChart trend={summary.trend} />
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}
