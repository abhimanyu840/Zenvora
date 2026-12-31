import { useEffect, useId, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { formatDateTime, useI18n } from '@zenvora/shell';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Drawer,
  EmptyState,
  Input,
  Modal,
  Select,
  StatusPill,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/styles/tokens.stylex';
import {
  KNOWN_METRIC_CATALOG,
  MetricPicker,
  TargetPicker,
  type MetricTargetOption,
  type TargetFilterState,
} from '@zenvora/metric-kit';
import {
  MAX_QUERIES_PER_WIDGET,
  MAX_SERIES_PER_CHART,
  batchQueryDashboards,
  exportDashboardZnv,
  importDashboardZnv,
  previewImportZnv,
  type AnnotationSource,
  type ChartStyle,
  type CompareOffset,
  type CreateDashboardPayload,
  type DashboardRecord,
  type DashboardTeamOption,
  type DashboardTemplate,
  type DashboardVersion,
  type DashboardVisibility,
  type DashboardWidget,
  type DashboardWidgetConfig,
  type KioskTokenCreated,
  type KioskTokenSummary,
  type KpiKey,
  type SeriesAxis,
  type SeriesOverrideConfig,
  type WidgetQueryConfig,
  type WidgetThresholdConfig,
  type WidgetTopNBy,
  type WidgetType,
  type ZnvConflictMode,
  type ZnvImportPreviewResponse,
  type ZnvOrigin,
  type ZnvSignatureStatus,
} from './dashboardsApi';
import { sanitizeFilename, triggerBlobDownload } from './exportUtils';
import { dashboardsStyles } from './dashboards.stylex';

const modalStyles = stylex.create({
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  textarea: {
    minHeight: '110px',
    width: '100%',
    boxSizing: 'border-box',
    paddingBlock: '8px',
    paddingInline: '10px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgInput,
    color: tokens.textPrimary,
    fontSize: '13px',
    fontFamily: tokens.fontMono,
    lineHeight: 1.5,
    resize: 'vertical',
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '1px',
    },
  },
  helperText: {
    margin: 0,
    fontSize: '12px',
    color: tokens.textMuted,
    lineHeight: 1.4,
    fontFamily: tokens.fontSans,
  },
  errorText: {
    margin: 0,
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.statusCrit,
    fontFamily: tokens.fontSans,
  },
  alertBanner: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
    padding: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.statusWarn,
    backgroundColor: tokens.statusWarnSoft,
    color: tokens.textPrimary,
  },
  alertTitle: {
    margin: 0,
    fontSize: '13px',
    fontWeight: 700,
    color: tokens.textPrimary,
  },
  codeBox: {
    paddingBlock: '8px',
    paddingInline: '10px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgSurface,
    color: tokens.textPrimary,
    fontFamily: tokens.fontMono,
    fontSize: '12px',
    wordBreak: 'break-all',
  },
  inlineRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  versionCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
    padding: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurface,
  },
  versionHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    flexWrap: 'wrap',
  },
  previewBox: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: tokens.spaceSm,
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurfaceElevated,
    fontSize: '12px',
    color: tokens.textSecondary,
  },
  tokenRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    padding: tokens.spaceSm,
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurface,
    flexWrap: 'wrap',
  },
  templateOptionGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
    gap: tokens.spaceSm,
  },
  templateChoice: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: '4px',
    padding: tokens.spaceSm,
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurface,
    color: tokens.textPrimary,
    textAlign: 'left',
    cursor: 'pointer',
    fontFamily: tokens.fontSans,
  },
  templateChoiceActive: {
    borderColor: tokens.accentPrimary,
    backgroundColor: tokens.accentSoft,
  },
  dropZone: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: tokens.spaceSm,
    padding: tokens.spaceLg,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'dashed',
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgSurfaceElevated,
    textAlign: 'center',
  },
  dropZoneActive: {
    borderColor: tokens.accentPrimary,
    backgroundColor: tokens.accentSoft,
  },
  advancedSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
    padding: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurfaceElevated,
  },
  hiddenInput: {
    display: 'none',
  },
});

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) {
    return 'Never';
  }
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    return iso;
  }
  return formatDateTime(ms);
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // clipboard may be blocked in restricted contexts
  }
  return false;
}

// ---------------------------------------------------------------------------
// 1. CreateDashboardModal (U13-01, U13-02)
// ---------------------------------------------------------------------------

export interface CreateDashboardModalProps {
  open: boolean;
  onClose: () => void;
  templates: DashboardTemplate[];
  teams: DashboardTeamOption[];
  initialTemplateKey?: string | null;
  submitting?: boolean;
  error?: string | null;
  onSubmit: (payload: CreateDashboardPayload) => Promise<void> | void;
}

export function CreateDashboardModal({
  open,
  onClose,
  templates,
  teams,
  initialTemplateKey = null,
  submitting = false,
  error = null,
  onSubmit,
}: CreateDashboardModalProps) {
  const nameId = useId();
  const descId = useId();
  const visId = useId();
  const teamIdField = useId();

  const [selectedTemplateKey, setSelectedTemplateKey] = useState<string>(initialTemplateKey ?? '');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<DashboardVisibility>('private');
  const [teamId, setTeamId] = useState<string>('');
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const tplKey = initialTemplateKey ?? '';
    setSelectedTemplateKey(tplKey);
    const matched = templates.find((t) => t.key === tplKey);
    setName(matched ? matched.name : '');
    setDescription(matched ? matched.description : '');
    setVisibility('private');
    setTeamId(teams[0]?.id ?? '');
    setLocalError(null);
  }, [open, initialTemplateKey, templates, teams]);

  const handleSelectTemplate = (key: string) => {
    setSelectedTemplateKey(key);
    const matched = templates.find((t) => t.key === key);
    if (matched) {
      setName(matched.name);
      setDescription(matched.description);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setLocalError('Dashboard name is required.');
      return;
    }
    if (visibility === 'team' && !teamId) {
      setLocalError('Select a team when visibility is set to Team.');
      return;
    }
    setLocalError(null);
    const matched = templates.find((t) => t.key === selectedTemplateKey);
    const payload: CreateDashboardPayload = {
      name: trimmedName,
      description: description.trim(),
      visibility,
      team_id: visibility === 'team' ? teamId || null : null,
      time_range: matched?.time_range ?? '1h',
      variables: matched?.variables ?? { host: 'all', group: 'all' },
      widgets: matched ? matched.widgets : [],
      template_key: matched ? matched.key : null,
    };
    await onSubmit(payload);
  };

  const visibleTemplates = templates.filter(
    (tpl) =>
      tpl.key !== 'telegraf-host-overview' &&
      tpl.key !== 'zenvora.builtin.telegraf-host-overview' &&
      !tpl.requires?.sources?.includes('influx-telegraf'),
  );
  const teamOptions = teams.map((t) => ({ value: t.id, label: t.name }));

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Create dashboard"
      description="Start from a blank canvas or one of the 4 built-in templates."
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="create-dashboard-form"
            variant="primary"
            disabled={submitting}
          >
            {submitting ? 'Creating…' : 'Create dashboard'}
          </Button>
        </>
      }
    >
      <form id="create-dashboard-form" onSubmit={(e) => void handleSubmit(e)} {...stylex.props(modalStyles.form)}>
        <div {...stylex.props(dashboardsStyles.formField)}>
          <span {...stylex.props(dashboardsStyles.fieldLabel)}>Starting template</span>
          <div {...stylex.props(modalStyles.templateOptionGrid)}>
            <button
              type="button"
              onClick={() => handleSelectTemplate('')}
              {...stylex.props(
                modalStyles.templateChoice,
                selectedTemplateKey === '' && modalStyles.templateChoiceActive,
              )}
            >
              <strong>Blank dashboard</strong>
              <span {...stylex.props(modalStyles.helperText)}>Empty 12-column canvas</span>
            </button>
            {visibleTemplates.map((tpl) => (
              <button
                key={tpl.key}
                type="button"
                onClick={() => handleSelectTemplate(tpl.key)}
                {...stylex.props(
                  modalStyles.templateChoice,
                  selectedTemplateKey === tpl.key && modalStyles.templateChoiceActive,
                )}
              >
                <strong>{tpl.name}</strong>
                <span {...stylex.props(modalStyles.helperText)}>
                  {tpl.widgets.length} widgets · {tpl.category}
                </span>
              </button>
            ))}
          </div>
        </div>

        <div {...stylex.props(dashboardsStyles.formField)}>
          <label htmlFor={nameId} {...stylex.props(dashboardsStyles.fieldLabel)}>
            Dashboard name
          </label>
          <Input
            id={nameId}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Production API latency"
            maxLength={120}
            required
          />
        </div>

        <div {...stylex.props(dashboardsStyles.formField)}>
          <label htmlFor={descId} {...stylex.props(dashboardsStyles.fieldLabel)}>
            Description
          </label>
          <Input
            id={descId}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Optional summary of what this dashboard tracks"
            maxLength={300}
          />
        </div>

        <div {...stylex.props(dashboardsStyles.formGrid)}>
          <div {...stylex.props(dashboardsStyles.formField)}>
            <label htmlFor={visId} {...stylex.props(dashboardsStyles.fieldLabel)}>
              Visibility
            </label>
            <Select
              id={visId}
              aria-label="Dashboard visibility"
              value={visibility}
              onValueChange={(val) => setVisibility(val as DashboardVisibility)}
              options={[
                { value: 'private', label: 'Private (only me)' },
                { value: 'team', label: 'Team' },
                { value: 'workspace', label: 'Workspace (all signed-in users)' },
              ]}
            />
          </div>

          {visibility === 'team' && (
            <div {...stylex.props(dashboardsStyles.formField)}>
              <label htmlFor={teamIdField} {...stylex.props(dashboardsStyles.fieldLabel)}>
                Team
              </label>
              {teamOptions.length > 0 ? (
                <Select
                  id={teamIdField}
                  aria-label="Target team"
                  value={teamId}
                  onValueChange={setTeamId}
                  options={teamOptions}
                />
              ) : (
                <p {...stylex.props(modalStyles.helperText)}>
                  No teams are configured in this workspace yet.
                </p>
              )}
            </div>
          )}
        </div>

        {(localError || error) && (
          <p role="alert" {...stylex.props(modalStyles.errorText)}>
            {localError ?? error}
          </p>
        )}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 2. WidgetEditorModal (U13-01)
// ---------------------------------------------------------------------------

export interface WidgetEditorModalProps {
  open: boolean;
  onClose: () => void;
  initialWidget?: DashboardWidget | null;
  onSave: (widget: DashboardWidget) => void;
  token?: string;
  demoMode?: boolean;
  availableTargets?: MetricTargetOption[];
}

const WIDGET_TYPE_OPTIONS: { value: WidgetType; label: string }[] = [
  { value: 'chart', label: 'Chart (time series / Top N)' },
  { value: 'gauge', label: 'Gauge (radial)' },
  { value: 'bar_gauge', label: 'Bar gauge' },
  { value: 'heatmap', label: 'Heatmap (host × time)' },
  { value: 'status_grid', label: 'Status grid (hosts)' },
  { value: 'alerts_list', label: 'Firing alerts list' },
  { value: 'logs_panel', label: 'Logs panel' },
  { value: 'slo_panel', label: 'SLO summary panel' },
  { value: 'table', label: 'Table' },
  { value: 'number', label: 'Number / KPI' },
  { value: 'health_list', label: 'Server health list' },
  { value: 'problem_list', label: 'Active problem list' },
  { value: 'text', label: 'Text / Runbook note (safe Markdown)' },
];

const QUERY_IDS = ['A', 'B', 'C', 'D'] as const;

export function WidgetEditorModal({
  open,
  onClose,
  initialWidget = null,
  onSave,
  token = '',
  demoMode = true,
  availableTargets = [],
}: WidgetEditorModalProps) {
  const titleId = useId();
  const typeId = useId();
  const unitId = useId();
  const markdownId = useId();
  const formulaId = useId();
  const { t } = useI18n();

  const [type, setType] = useState<WidgetType>('chart');
  const [title, setTitle] = useState('');
  const [w, setW] = useState('6');
  const [h, setH] = useState('3');
  const [metricName, setMetricName] = useState('system.cpu.utilization');
  const [queries, setQueries] = useState<WidgetQueryConfig[]>([
    { id: 'A', metricName: 'system.cpu.utilization', aggregation: 'avg' },
  ]);
  const [splitByHost, setSplitByHost] = useState(false);
  const [topNEnabled, setTopNEnabled] = useState(false);
  const [topNCount, setTopNCount] = useState('10');
  const [topNBy, setTopNBy] = useState<WidgetTopNBy>('max');
  const [thresholds, setThresholds] = useState<WidgetThresholdConfig[]>([]);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [formula, setFormula] = useState('');
  const [seriesOverrides, setSeriesOverrides] = useState<SeriesOverrideConfig[]>([]);
  const [compareOffset, setCompareOffset] = useState<'off' | CompareOffset>('off');
  const [includeBand, setIncludeBand] = useState(false);
  const [annotations, setAnnotations] = useState<AnnotationSource[]>([]);
  const [previewTargets, setPreviewTargets] = useState<TargetFilterState>({
    hosts: [],
    groups: [],
    tags: [],
  });
  const [previewState, setPreviewState] = useState<{
    status: 'idle' | 'loading' | 'ready' | 'error';
    summary: string;
  }>({ status: 'idle', summary: '' });
  const [aggregation, setAggregation] = useState<'avg' | 'max' | 'min' | 'sum'>('avg');
  const [chartStyle, setChartStyle] = useState<ChartStyle>('area');
  const [unit, setUnit] = useState('%');
  const [dataSource, setDataSource] = useState<'hosts' | 'problems' | 'metrics'>('hosts');
  const [kpiKey, setKpiKey] = useState<KpiKey>('online_hosts');
  const [hostTypeFilter, setHostTypeFilter] = useState('all');
  const [severityFilter, setSeverityFilter] = useState('all');
  const [markdown, setMarkdown] = useState('## Runbook\n- Verify host telemetry before escalating.');
  const [limit, setLimit] = useState('8');
  const [gaugeMin, setGaugeMin] = useState('0');
  const [gaugeMax, setGaugeMax] = useState('100');
  const [heatmapMetric, setHeatmapMetric] = useState('system.cpu.utilization');
  const [statusGridMetric, setStatusGridMetric] = useState<'cpu' | 'mem' | 'disk' | 'status'>('status');
  const [logSearch, setLogSearch] = useState('');
  const [logSeverity, setLogSeverity] = useState('all');
  const [serviceId, setServiceId] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    if (initialWidget) {
      setType(initialWidget.type);
      setTitle(initialWidget.title);
      setW(String(initialWidget.w));
      setH(String(initialWidget.h));
      const primaryMetric =
        initialWidget.config.metricName ??
        initialWidget.config.queries?.[0]?.metricName ??
        'system.cpu.utilization';
      setMetricName(primaryMetric);
      setQueries(
        initialWidget.config.queries && initialWidget.config.queries.length > 0
          ? initialWidget.config.queries.slice(0, MAX_QUERIES_PER_WIDGET)
          : [
              {
                id: 'A',
                metricName: primaryMetric,
                aggregation: initialWidget.config.aggregation ?? 'avg',
                ...(initialWidget.config.splitBy === 'host_id' ? { splitBy: 'host_id' as const } : {}),
              },
            ],
      );
      setSplitByHost(initialWidget.config.splitBy === 'host_id');
      setTopNEnabled(Boolean(initialWidget.config.topN));
      setTopNCount(String(initialWidget.config.topN?.n ?? 10));
      setTopNBy(initialWidget.config.topN?.by ?? 'max');
      setThresholds(initialWidget.config.thresholds ?? []);
      setFormula(initialWidget.config.formula ?? '');
      setSeriesOverrides(initialWidget.config.seriesOverrides ?? []);
      setCompareOffset(
        initialWidget.config.compare?.enabled === false
          ? 'off'
          : initialWidget.config.compare?.enabled
            ? initialWidget.config.compare.offset
            : (initialWidget.config.compareOffset ?? 'off'),
      );
      setIncludeBand(Boolean(initialWidget.config.includeBand));
      setAnnotations(initialWidget.config.annotations ?? []);
      setAdvancedOpen(false);
      setAggregation(initialWidget.config.aggregation ?? 'avg');
      setChartStyle(initialWidget.config.chartStyle ?? 'line');
      setUnit(initialWidget.config.unit ?? '');
      setDataSource(initialWidget.config.dataSource ?? 'hosts');
      setKpiKey(initialWidget.config.kpiKey ?? 'online_hosts');
      setHostTypeFilter(initialWidget.config.hostTypeFilter ?? 'all');
      setSeverityFilter(initialWidget.config.severityFilter ?? 'all');
      setMarkdown(initialWidget.config.markdown ?? '');
      setLimit(String(initialWidget.config.limit ?? 8));
      setGaugeMin(String(initialWidget.config.gaugeMin ?? 0));
      setGaugeMax(String(initialWidget.config.gaugeMax ?? 100));
      setHeatmapMetric(initialWidget.config.heatmapMetric ?? primaryMetric);
      setStatusGridMetric(initialWidget.config.statusGridMetric ?? 'status');
      setLogSearch(initialWidget.config.logSearch ?? '');
      setLogSeverity(initialWidget.config.logSeverity ?? 'all');
      setServiceId(initialWidget.config.serviceId ?? '');
    } else {
      setType('chart');
      setTitle('CPU utilization (%)');
      setW('6');
      setH('3');
      setMetricName('system.cpu.utilization');
      setQueries([{ id: 'A', metricName: 'system.cpu.utilization', aggregation: 'avg' }]);
      setSplitByHost(false);
      setTopNEnabled(false);
      setTopNCount('10');
      setTopNBy('max');
      setThresholds([]);
      setFormula('');
      setSeriesOverrides([]);
      setCompareOffset('off');
      setIncludeBand(false);
      setAnnotations([]);
      setAdvancedOpen(false);
      setAggregation('avg');
      setChartStyle('area');
      setUnit('%');
      setDataSource('hosts');
      setKpiKey('online_hosts');
      setHostTypeFilter('all');
      setSeverityFilter('all');
      setMarkdown('## Runbook\n- Verify host telemetry before escalating.');
      setLimit('8');
      setGaugeMin('0');
      setGaugeMax('100');
      setHeatmapMetric('system.cpu.utilization');
      setStatusGridMetric('status');
      setLogSearch('');
      setLogSeverity('all');
      setServiceId('');
    }
    setPreviewTargets({ hosts: [], groups: [], tags: [] });
    setPreviewState({ status: 'idle', summary: '' });
    setLocalError(null);
  }, [open, initialWidget]);

  // Debounced live preview with AbortController cancellation.
  useEffect(() => {
    if (!open || type !== 'chart') {
      return;
    }
    const activeQueries = queries.filter((q) => q.metricName.trim().length > 0);
    if (activeQueries.length === 0) {
      setPreviewState({ status: 'idle', summary: 'Select at least one metric to preview.' });
      return;
    }
    if (demoMode || !token) {
      const desc = activeQueries
        .map(
          (q) =>
            `${q.id}: ${q.metricName}${q.func ? ` (${q.func}[${q.rangeWindow ?? '5m'}])` : ''}${q.splitBy === 'host_id' || splitByHost ? ' by (host_id)' : ''}`,
        )
        .join(' · ');
      setPreviewState({
        status: 'ready',
        summary: `Preview ready (${activeQueries.length} ${activeQueries.length === 1 ? 'query' : 'queries'}): ${desc}`,
      });
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setPreviewState({ status: 'loading', summary: 'Running live query preview…' });
      const nowSec = Math.floor(Date.now() / 1000);
      const targetMatchers = [
        ...(previewTargets.hosts.length === 1
          ? [{ label: 'host_id', op: '=' as const, value: previewTargets.hosts[0] }]
          : []),
        ...(previewTargets.groups.length === 1
          ? [{ label: 'group', op: '=' as const, value: previewTargets.groups[0] }]
          : []),
      ];
      batchQueryDashboards(
        token,
        {
          widgets: [
            {
              widget_id: 'editor-preview',
              top_n: topNEnabled || chartStyle === 'top_n' ? Math.max(1, Math.min(MAX_SERIES_PER_CHART, Number(topNCount) || 10)) : null,
              queries: activeQueries.slice(0, MAX_QUERIES_PER_WIDGET).map((q) => ({
                id: q.id,
                metric_name: q.metricName.trim(),
                func: q.func ?? null,
                range_window: q.rangeWindow ?? null,
                aggregation: q.aggregation ?? aggregation,
                by_labels: q.splitBy === 'host_id' || splitByHost ? ['host_id'] : [],
                matchers: targetMatchers,
                disabled: q.disabled ?? false,
              })),
            },
          ],
          start: String(nowSec - 3600),
          end: String(nowSec),
          step: '60s',
        },
        controller.signal,
      )
        .then((resp) => {
          if (controller.signal.aborted) return;
          const first = resp.results[0];
          if (!first) {
            setPreviewState({ status: 'ready', summary: 'Preview returned 0 series.' });
            return;
          }
          if (first.status === 'error' || first.status === 'limit_exceeded') {
            setPreviewState({
              status: 'error',
              summary: first.errors[0] ?? 'Preview query failed.',
            });
            return;
          }
          setPreviewState({
            status: 'ready',
            summary: `Live preview: ${first.series.length} series returned (${resp.stats.executed_queries} executed, ${resp.stats.cache_hits} cached).`,
          });
        })
        .catch((err) => {
          if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
            return;
          }
          setPreviewState({
            status: 'error',
            summary: err instanceof Error ? err.message : 'Preview request failed.',
          });
        });
    }, 300);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, type, queries, splitByHost, topNEnabled, topNCount, chartStyle, aggregation, previewTargets, token, demoMode]);

  const handleAddQuery = () => {
    setQueries((prev) => {
      if (prev.length >= MAX_QUERIES_PER_WIDGET) {
        return prev;
      }
      const nextId = QUERY_IDS[prev.length] ?? String.fromCharCode(65 + prev.length);
      return [...prev, { id: nextId, metricName: 'system.memory.utilization', aggregation: 'avg' }];
    });
  };

  const handleRemoveQuery = (index: number) => {
    setQueries((prev) => {
      if (prev.length <= 1) {
        return prev;
      }
      return prev
        .filter((_, idx) => idx !== index)
        .map((q, idx) => ({ ...q, id: QUERY_IDS[idx] ?? String.fromCharCode(65 + idx) }));
    });
  };

  const handleUpdateQuery = (index: number, patch: Partial<WidgetQueryConfig>) => {
    setQueries((prev) => prev.map((q, idx) => (idx === index ? { ...q, ...patch } : q)));
  };

  const handleAddThreshold = () => {
    setThresholds((prev) => [...prev, { value: 80, label: 'Warn', severity: 'warn' }]);
  };

  const handleRemoveThreshold = (index: number) => {
    setThresholds((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleUpdateThreshold = (index: number, patch: Partial<WidgetThresholdConfig>) => {
    setThresholds((prev) => prev.map((t, idx) => (idx === index ? { ...t, ...patch } : t)));
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setLocalError('Widget title is required.');
      return;
    }
    const clampedW = Math.max(3, Math.min(12, Math.round(Number(w) || 6)));
    const clampedH = Math.max(2, Math.min(6, Math.round(Number(h) || 3)));
    const parsedLimit = Math.max(1, Math.min(50, Math.round(Number(limit) || 8)));
    const cleanQueries = queries
      .slice(0, MAX_QUERIES_PER_WIDGET)
      .filter((q) => q.metricName.trim().length > 0)
      .map((q, idx) => ({
        ...q,
        id: QUERY_IDS[idx] ?? String.fromCharCode(65 + idx),
        metricName: q.metricName.trim(),
        ...(splitByHost ? { splitBy: 'host_id' as const } : {}),
      }));

    if (type === 'chart' && cleanQueries.length === 0) {
      setLocalError('Select at least one metric query for a chart widget.');
      return;
    }

    const config: DashboardWidgetConfig = {};
    const applyAdvancedConfig = () => {
      if (formula.trim().length > 0) {
        config.formula = formula.trim();
      }
      if (seriesOverrides.length > 0) {
        config.seriesOverrides = seriesOverrides;
      }
      if (compareOffset !== 'off') {
        config.compare = { enabled: true, offset: compareOffset };
        config.compareOffset = compareOffset;
      } else {
        config.compare = { enabled: false, offset: initialWidget?.config.compare?.offset ?? '1d' };
      }
      if (includeBand) {
        config.includeBand = true;
      }
      if (annotations.length > 0) {
        config.annotations = [...annotations];
      }
    };

    if (type === 'chart') {
      config.metricName = cleanQueries[0].metricName;
      config.queries = cleanQueries;
      config.aggregation = aggregation;
      config.chartStyle = chartStyle;
      config.unit = unit.trim();
      if (splitByHost) {
        config.splitBy = 'host_id';
      }
      if (topNEnabled || chartStyle === 'top_n') {
        config.topN = {
          n: Math.max(1, Math.min(MAX_SERIES_PER_CHART, Math.round(Number(topNCount) || 10))),
          by: topNBy,
        };
      }
      if (thresholds.length > 0) {
        config.thresholds = thresholds.filter((t) => Number.isFinite(t.value));
      }
      applyAdvancedConfig();
    } else if (type === 'gauge' || type === 'bar_gauge') {
      config.metricName = metricName.trim() || 'system.cpu.utilization';
      config.unit = unit.trim();
      const parsedMin = Number(gaugeMin);
      const parsedMax = Number(gaugeMax);
      if (Number.isFinite(parsedMin)) config.gaugeMin = parsedMin;
      if (Number.isFinite(parsedMax)) config.gaugeMax = parsedMax;
      if (thresholds.length > 0) {
        config.thresholds = thresholds.filter((t) => Number.isFinite(t.value));
      }
      applyAdvancedConfig();
    } else if (type === 'heatmap') {
      const hmMetric = heatmapMetric.trim() || metricName.trim() || 'system.cpu.utilization';
      config.metricName = hmMetric;
      config.heatmapMetric = hmMetric;
      config.unit = unit.trim();
      applyAdvancedConfig();
    } else if (type === 'status_grid') {
      config.statusGridMetric = statusGridMetric;
    } else if (type === 'alerts_list') {
      config.severityFilter = severityFilter;
      config.limit = parsedLimit;
    } else if (type === 'logs_panel') {
      if (logSearch.trim()) config.logSearch = logSearch.trim();
      config.logSeverity = logSeverity;
      config.limit = parsedLimit;
    } else if (type === 'slo_panel') {
      if (serviceId.trim()) config.serviceId = serviceId.trim();
      config.limit = parsedLimit;
    } else if (type === 'table') {
      config.dataSource = dataSource;
      if (dataSource === 'metrics') {
        config.metricName = metricName.trim() || 'system.cpu.utilization';
        config.unit = unit.trim();
      }
    } else if (type === 'number') {
      config.kpiKey = kpiKey;
      if (kpiKey === 'metric_latest') {
        config.metricName = metricName.trim() || 'system.cpu.utilization';
        config.unit = unit.trim();
      }
    } else if (type === 'health_list') {
      config.hostTypeFilter = hostTypeFilter;
      config.limit = parsedLimit;
    } else if (type === 'problem_list') {
      config.severityFilter = severityFilter;
      config.limit = parsedLimit;
    } else if (type === 'text') {
      config.markdown = markdown;
    }

    const nextWidget: DashboardWidget = {
      id: initialWidget?.id ?? `widget-${Date.now().toString(36)}`,
      type,
      title: trimmedTitle,
      x: initialWidget ? Math.min(initialWidget.x, 12 - clampedW) : 0,
      y: initialWidget ? initialWidget.y : 0,
      w: clampedW,
      h: clampedH,
      config,
    };
    onSave(nextWidget);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={initialWidget ? 'Edit widget' : 'Add widget'}
      description="Configure widget visualization, up to 4 metric queries, Top N ranking, thresholds, and 12-column grid dimensions."
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="widget-editor-form" variant="primary">
            {initialWidget ? 'Update widget' : 'Add widget'}
          </Button>
        </>
      }
    >
      <form id="widget-editor-form" onSubmit={handleSubmit} {...stylex.props(modalStyles.form)}>
        <div {...stylex.props(dashboardsStyles.formGrid)}>
          <div {...stylex.props(dashboardsStyles.formField)}>
            <label htmlFor={typeId} {...stylex.props(dashboardsStyles.fieldLabel)}>
              Widget type
            </label>
            <Select
              id={typeId}
              aria-label="Widget type"
              value={type}
              onValueChange={(v) => setType(v as WidgetType)}
              options={WIDGET_TYPE_OPTIONS}
            />
          </div>

          <div {...stylex.props(dashboardsStyles.formField)}>
            <label htmlFor={titleId} {...stylex.props(dashboardsStyles.fieldLabel)}>
              Title
            </label>
            <Input
              id={titleId}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Widget title"
              maxLength={100}
              required
            />
          </div>
        </div>

        {((type === 'table' && dataSource === 'metrics') ||
          (type === 'number' && kpiKey === 'metric_latest')) && (
          <div {...stylex.props(dashboardsStyles.formGrid)}>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <MetricPicker
                catalog={KNOWN_METRIC_CATALOG}
                value={metricName}
                onChange={setMetricName}
                label="Metric"
              />
            </div>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <label htmlFor={unitId} {...stylex.props(dashboardsStyles.fieldLabel)}>
                Unit
              </label>
              <Input
                id={unitId}
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                placeholder="%, ms, bytes/s"
              />
            </div>
          </div>
        )}

        {type === 'chart' && (
          <>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <div {...stylex.props(modalStyles.versionHeader)}>
                <span {...stylex.props(dashboardsStyles.fieldLabel)}>
                  {`Queries (${queries.length}/${MAX_QUERIES_PER_WIDGET})`}
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={queries.length >= MAX_QUERIES_PER_WIDGET}
                  onClick={handleAddQuery}
                >
                  + Add query
                </Button>
              </div>
              <p {...stylex.props(modalStyles.helperText)}>
                {`Max ${MAX_QUERIES_PER_WIDGET} queries per widget. Rate queries are capped to a 6h window.`}
              </p>

              {queries.map((q, idx) => (
                <div
                  key={`${q.id}-${idx}`}
                  data-testid={`editor-query-row-${q.id}`}
                  {...stylex.props(modalStyles.versionCard)}
                >
                  <div {...stylex.props(modalStyles.versionHeader)}>
                    <Badge tone="neutral">{`Query ${q.id}`}</Badge>
                    {queries.length > 1 && (
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => handleRemoveQuery(idx)}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                  <div {...stylex.props(dashboardsStyles.formGrid)}>
                    <MetricPicker
                      catalog={KNOWN_METRIC_CATALOG}
                      value={q.metricName}
                      onChange={(nextMetric) => handleUpdateQuery(idx, { metricName: nextMetric })}
                      label={`Metric (${q.id})`}
                    />
                    <div {...stylex.props(dashboardsStyles.formField)}>
                      <span {...stylex.props(dashboardsStyles.fieldLabel)}>Function</span>
                      <Select
                        aria-label={`Query ${q.id} function`}
                        value={q.func ?? 'none'}
                        onValueChange={(v) =>
                          handleUpdateQuery(idx, {
                            func: v === 'none' ? undefined : (v as 'rate' | 'avg_over_time'),
                            rangeWindow: v === 'none' ? undefined : (q.rangeWindow ?? '5m'),
                          })
                        }
                        options={[
                          { value: 'none', label: 'Raw / Gauge' },
                          { value: 'avg_over_time', label: 'avg_over_time()' },
                          { value: 'rate', label: 'rate() (≤ 6h)' },
                        ]}
                      />
                    </div>
                  </div>
                  <div {...stylex.props(dashboardsStyles.formGrid)}>
                    <div {...stylex.props(dashboardsStyles.formField)}>
                      <span {...stylex.props(dashboardsStyles.fieldLabel)}>Aggregation</span>
                      <Select
                        aria-label={`Query ${q.id} aggregation`}
                        value={q.aggregation ?? 'avg'}
                        onValueChange={(v) =>
                          handleUpdateQuery(idx, {
                            aggregation: v as 'sum' | 'avg' | 'min' | 'max' | 'quantile',
                          })
                        }
                        options={[
                          { value: 'avg', label: 'Average' },
                          { value: 'max', label: 'Maximum' },
                          { value: 'min', label: 'Minimum' },
                          { value: 'sum', label: 'Sum' },
                        ]}
                      />
                    </div>
                    {q.func && (
                      <div {...stylex.props(dashboardsStyles.formField)}>
                        <span {...stylex.props(dashboardsStyles.fieldLabel)}>Range window</span>
                        <Input
                          aria-label={`Query ${q.id} range window`}
                          value={q.rangeWindow ?? '5m'}
                          onChange={(e) => handleUpdateQuery(idx, { rangeWindow: e.target.value })}
                          placeholder="5m"
                        />
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {availableTargets.length > 0 && (
              <div {...stylex.props(dashboardsStyles.formField)}>
                <TargetPicker
                  targets={availableTargets}
                  value={previewTargets}
                  onChange={setPreviewTargets}
                  label="Preview target filter"
                />
              </div>
            )}

            <div {...stylex.props(dashboardsStyles.formGrid)}>
              <div {...stylex.props(dashboardsStyles.formField)}>
                <span {...stylex.props(dashboardsStyles.fieldLabel)}>Display mode</span>
                <Select
                  aria-label="Chart style"
                  value={chartStyle}
                  onValueChange={(v) => setChartStyle(v as ChartStyle)}
                  options={[
                    { value: 'line', label: 'Line' },
                    { value: 'area', label: 'Area' },
                    { value: 'bar', label: 'Bar (vertical)' },
                    { value: 'stacked', label: 'Stacked area' },
                    { value: 'top_n', label: 'Top N horizontal bars' },
                  ]}
                />
              </div>
              <div {...stylex.props(dashboardsStyles.formField)}>
                <label htmlFor={unitId} {...stylex.props(dashboardsStyles.fieldLabel)}>
                  Unit
                </label>
                <Input
                  id={unitId}
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                  placeholder="%, ms, bytes/s"
                />
              </div>
            </div>

            <div {...stylex.props(modalStyles.inlineRow)}>
              <label {...stylex.props(modalStyles.inlineRow)}>
                <input
                  type="checkbox"
                  checked={splitByHost}
                  onChange={(e) => setSplitByHost(e.target.checked)}
                />
                <span {...stylex.props(dashboardsStyles.fieldLabel)}>
                  Split by host_id (`by (host_id)`)
                </span>
              </label>
              <label {...stylex.props(modalStyles.inlineRow)}>
                <input
                  type="checkbox"
                  checked={topNEnabled || chartStyle === 'top_n'}
                  disabled={chartStyle === 'top_n'}
                  onChange={(e) => setTopNEnabled(e.target.checked)}
                />
                <span {...stylex.props(dashboardsStyles.fieldLabel)}>Limit to Top N series</span>
              </label>
            </div>

            {(topNEnabled || chartStyle === 'top_n') && (
              <div {...stylex.props(dashboardsStyles.formGrid)}>
                <div {...stylex.props(dashboardsStyles.formField)}>
                  <span {...stylex.props(dashboardsStyles.fieldLabel)}>
                    {`Top N count (1–${MAX_SERIES_PER_CHART})`}
                  </span>
                  <Input
                    type="number"
                    min={1}
                    max={MAX_SERIES_PER_CHART}
                    aria-label="Top N count"
                    value={topNCount}
                    onChange={(e) => setTopNCount(e.target.value)}
                  />
                </div>
                <div {...stylex.props(dashboardsStyles.formField)}>
                  <span {...stylex.props(dashboardsStyles.fieldLabel)}>Rank by</span>
                  <Select
                    aria-label="Top N rank by"
                    value={topNBy}
                    onValueChange={(v) => setTopNBy(v as WidgetTopNBy)}
                    options={[
                      { value: 'max', label: 'Max' },
                      { value: 'avg', label: 'Average' },
                      { value: 'last', label: 'Last' },
                    ]}
                  />
                </div>
              </div>
            )}

            <div {...stylex.props(dashboardsStyles.formField)}>
              <div {...stylex.props(modalStyles.versionHeader)}>
                <span {...stylex.props(dashboardsStyles.fieldLabel)}>Thresholds</span>
                <Button type="button" variant="secondary" onClick={handleAddThreshold}>
                  + Add threshold
                </Button>
              </div>
              {thresholds.map((t, idx) => (
                <div key={idx} {...stylex.props(modalStyles.inlineRow)}>
                  <Input
                    type="number"
                    aria-label={`Threshold ${idx + 1} value`}
                    value={String(t.value)}
                    onChange={(e) =>
                      handleUpdateThreshold(idx, { value: Number(e.target.value) || 0 })
                    }
                  />
                  <Input
                    aria-label={`Threshold ${idx + 1} label`}
                    value={t.label ?? ''}
                    placeholder="Label"
                    onChange={(e) => handleUpdateThreshold(idx, { label: e.target.value })}
                  />
                  <Select
                    aria-label={`Threshold ${idx + 1} severity`}
                    value={t.severity ?? 'warn'}
                    onValueChange={(v) =>
                      handleUpdateThreshold(idx, { severity: v as 'warn' | 'crit' | 'info' })
                    }
                    options={[
                      { value: 'warn', label: 'Warn' },
                      { value: 'crit', label: 'Crit' },
                      { value: 'info', label: 'Info' },
                    ]}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => handleRemoveThreshold(idx)}
                  >
                    Remove
                  </Button>
                </div>
              ))}
            </div>

            {previewState.summary && (
              <div
                role="status"
                data-testid="editor-live-preview"
                {...stylex.props(modalStyles.previewBox)}
              >
                <strong>{previewState.status === 'error' ? 'Preview error' : 'Live preview'}</strong>
                <span>{previewState.summary}</span>
              </div>
            )}

            <div {...stylex.props(modalStyles.advancedSection)}>
              <Button
                type="button"
                variant="secondary"
                aria-expanded={advancedOpen}
                data-testid="widget-editor-advanced-toggle"
                onClick={() => setAdvancedOpen((prev) => !prev)}
              >
                {t('dashboards.advanced.toggle')} {advancedOpen ? '▾' : '▸'}
              </Button>
              {advancedOpen && (
                <div
                  data-testid="widget-editor-advanced-panel"
                  {...stylex.props(dashboardsStyles.stack)}
                >
                  <div {...stylex.props(dashboardsStyles.formField)}>
                    <label htmlFor={formulaId} {...stylex.props(dashboardsStyles.fieldLabel)}>
                      {t('dashboards.advanced.formulaLabel')}
                    </label>
                    <Input
                      id={formulaId}
                      aria-label={t('dashboards.advanced.formulaLabel')}
                      value={formula}
                      onChange={(e) => setFormula(e.target.value)}
                      placeholder={t('dashboards.advanced.formulaPlaceholder')}
                      maxLength={256}
                    />
                    <p {...stylex.props(modalStyles.helperText)}>
                      {t('dashboards.advanced.formulaHint')}
                    </p>
                  </div>

                  <div {...stylex.props(dashboardsStyles.formField)}>
                    <div {...stylex.props(modalStyles.versionHeader)}>
                      <span {...stylex.props(dashboardsStyles.fieldLabel)}>
                        {t('dashboards.advanced.overridesLabel')}
                      </span>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() =>
                          setSeriesOverrides((prev) => [
                            ...prev,
                            { seriesKey: 'B', axis: 'right', style: 'line', unit: '' },
                          ])
                        }
                      >
                        {t('dashboards.advanced.addOverride')}
                      </Button>
                    </div>
                    {seriesOverrides.map((ov, idx) => (
                      <div key={idx} {...stylex.props(modalStyles.inlineRow)}>
                        <Input
                          aria-label={`${t('dashboards.advanced.overrideSeriesKey')} ${idx + 1}`}
                          value={ov.seriesKey ?? ''}
                          placeholder="B"
                          onChange={(e) =>
                            setSeriesOverrides((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, seriesKey: e.target.value } : item,
                              ),
                            )
                          }
                        />
                        <Select
                          aria-label={`${t('dashboards.advanced.overrideAxis')} ${idx + 1}`}
                          value={ov.axis ?? 'left'}
                          onValueChange={(v) =>
                            setSeriesOverrides((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, axis: v as SeriesAxis } : item,
                              ),
                            )
                          }
                          options={[
                            { value: 'left', label: t('dashboards.advanced.overrideAxisLeft') },
                            { value: 'right', label: t('dashboards.advanced.overrideAxisRight') },
                          ]}
                        />
                        <Select
                          aria-label={`${t('dashboards.advanced.overrideStyle')} ${idx + 1}`}
                          value={ov.style ?? 'line'}
                          onValueChange={(v) =>
                            setSeriesOverrides((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, style: v as ChartStyle } : item,
                              ),
                            )
                          }
                          options={[
                            { value: 'line', label: 'Line' },
                            { value: 'area', label: 'Area' },
                            { value: 'bar', label: 'Bar' },
                          ]}
                        />
                        <Input
                          aria-label={`${t('dashboards.advanced.overrideUnit')} ${idx + 1}`}
                          value={ov.unit ?? ''}
                          placeholder="Unit"
                          onChange={(e) =>
                            setSeriesOverrides((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, unit: e.target.value } : item,
                              ),
                            )
                          }
                        />
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() =>
                            setSeriesOverrides((prev) => prev.filter((_, i) => i !== idx))
                          }
                        >
                          Remove
                        </Button>
                      </div>
                    ))}
                  </div>

                  <div {...stylex.props(dashboardsStyles.formGrid)}>
                    <div {...stylex.props(dashboardsStyles.formField)}>
                      <span {...stylex.props(dashboardsStyles.fieldLabel)}>
                        {t('dashboards.advanced.compareLabel')}
                      </span>
                      <Select
                        aria-label={t('dashboards.advanced.compareLabel')}
                        value={compareOffset}
                        onValueChange={(v) => setCompareOffset(v as 'off' | CompareOffset)}
                        options={[
                          { value: 'off', label: t('dashboards.advanced.compareOff') },
                          { value: '1h', label: t('dashboards.advanced.compare1h') },
                          { value: '1d', label: t('dashboards.advanced.compare1d') },
                          { value: '7d', label: t('dashboards.advanced.compare7d') },
                        ]}
                      />
                    </div>
                    <label {...stylex.props(modalStyles.inlineRow)}>
                      <input
                        type="checkbox"
                        checked={includeBand}
                        onChange={(e) => setIncludeBand(e.target.checked)}
                      />
                      <span {...stylex.props(dashboardsStyles.fieldLabel)}>
                        {t('dashboards.advanced.includeBand')}
                      </span>
                    </label>
                  </div>

                  <div {...stylex.props(dashboardsStyles.formField)}>
                    <span {...stylex.props(dashboardsStyles.fieldLabel)}>
                      {t('dashboards.advanced.annotationsLabel')}
                    </span>
                    <div {...stylex.props(modalStyles.inlineRow)}>
                      {(['problems', 'alerts', 'changes'] as const).map((layer) => {
                        const checked = annotations.includes(layer);
                        const labelKey =
                          layer === 'problems'
                            ? 'dashboards.advanced.annotationProblems'
                            : layer === 'alerts'
                              ? 'dashboards.advanced.annotationAlerts'
                              : 'dashboards.advanced.annotationChanges';
                        return (
                          <label key={layer} {...stylex.props(modalStyles.inlineRow)}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setAnnotations((prev) =>
                                  e.target.checked
                                    ? Array.from(new Set([...prev, layer]))
                                    : prev.filter((item) => item !== layer),
                                )
                              }
                            />
                            <span {...stylex.props(dashboardsStyles.fieldLabel)}>
                              {t(labelKey)}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </>
        )}

        {(type === 'gauge' || type === 'bar_gauge') && (
          <div {...stylex.props(dashboardsStyles.formGrid)}>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <MetricPicker
                catalog={KNOWN_METRIC_CATALOG}
                value={metricName}
                onChange={setMetricName}
                label="Metric"
              />
            </div>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <label htmlFor={unitId} {...stylex.props(dashboardsStyles.fieldLabel)}>
                Unit
              </label>
              <Input
                id={unitId}
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                placeholder="%, ms, bytes/s"
              />
            </div>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <span {...stylex.props(dashboardsStyles.fieldLabel)}>Min</span>
              <Input
                type="number"
                aria-label="Gauge min"
                value={gaugeMin}
                onChange={(e) => setGaugeMin(e.target.value)}
              />
            </div>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <span {...stylex.props(dashboardsStyles.fieldLabel)}>Max</span>
              <Input
                type="number"
                aria-label="Gauge max"
                value={gaugeMax}
                onChange={(e) => setGaugeMax(e.target.value)}
              />
            </div>
          </div>
        )}

        {type === 'heatmap' && (
          <div {...stylex.props(dashboardsStyles.formGrid)}>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <MetricPicker
                catalog={KNOWN_METRIC_CATALOG}
                value={heatmapMetric}
                onChange={setHeatmapMetric}
                label="Heatmap metric"
              />
            </div>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <label htmlFor={unitId} {...stylex.props(dashboardsStyles.fieldLabel)}>
                Unit
              </label>
              <Input
                id={unitId}
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                placeholder="%, ms"
              />
            </div>
          </div>
        )}

        {type === 'status_grid' && (
          <div {...stylex.props(dashboardsStyles.formField)}>
            <span {...stylex.props(dashboardsStyles.fieldLabel)}>Tile metric</span>
            <Select
              aria-label="Status grid metric"
              value={statusGridMetric}
              onValueChange={(v) => setStatusGridMetric(v as 'cpu' | 'mem' | 'disk' | 'status')}
              options={[
                { value: 'status', label: 'Host status' },
                { value: 'cpu', label: 'CPU %' },
                { value: 'mem', label: 'Memory %' },
                { value: 'disk', label: 'Disk %' },
              ]}
            />
          </div>
        )}

        {type === 'alerts_list' && (
          <div {...stylex.props(dashboardsStyles.formGrid)}>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <span {...stylex.props(dashboardsStyles.fieldLabel)}>Severity filter</span>
              <Select
                aria-label="Alerts severity filter"
                value={severityFilter}
                onValueChange={setSeverityFilter}
                options={[
                  { value: 'all', label: 'All severities' },
                  { value: 'critical', label: 'Critical' },
                  { value: 'warning', label: 'Warning' },
                  { value: 'info', label: 'Info' },
                ]}
              />
            </div>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <span {...stylex.props(dashboardsStyles.fieldLabel)}>Max rows</span>
              <Input
                type="number"
                min={1}
                max={50}
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
              />
            </div>
          </div>
        )}

        {type === 'logs_panel' && (
          <div {...stylex.props(dashboardsStyles.formGrid)}>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <span {...stylex.props(dashboardsStyles.fieldLabel)}>Search filter</span>
              <Input
                aria-label="Log search filter"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="error, timeout, ..."
              />
            </div>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <span {...stylex.props(dashboardsStyles.fieldLabel)}>Severity</span>
              <Select
                aria-label="Log severity filter"
                value={logSeverity}
                onValueChange={setLogSeverity}
                options={[
                  { value: 'all', label: 'All severities' },
                  { value: 'critical', label: 'Critical' },
                  { value: 'warning', label: 'Warning' },
                  { value: 'info', label: 'Info' },
                ]}
              />
            </div>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <span {...stylex.props(dashboardsStyles.fieldLabel)}>Max rows</span>
              <Input
                type="number"
                min={1}
                max={50}
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
              />
            </div>
          </div>
        )}

        {type === 'slo_panel' && (
          <div {...stylex.props(dashboardsStyles.formGrid)}>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <span {...stylex.props(dashboardsStyles.fieldLabel)}>Service ID</span>
              <Input
                aria-label="SLO service ID"
                value={serviceId}
                onChange={(e) => setServiceId(e.target.value)}
                placeholder="Optional service filter"
              />
            </div>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <span {...stylex.props(dashboardsStyles.fieldLabel)}>Max rows</span>
              <Input
                type="number"
                min={1}
                max={50}
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
              />
            </div>
          </div>
        )}

        {type === 'table' && (
          <div {...stylex.props(dashboardsStyles.formField)}>
            <span {...stylex.props(dashboardsStyles.fieldLabel)}>Data source</span>
            <Select
              aria-label="Table data source"
              value={dataSource}
              onValueChange={(v) => setDataSource(v as 'hosts' | 'problems' | 'metrics')}
              options={[
                { value: 'hosts', label: 'Monitored hosts' },
                { value: 'problems', label: 'Active problems' },
                { value: 'metrics', label: 'Metric samples' },
              ]}
            />
          </div>
        )}

        {type === 'number' && (
          <div {...stylex.props(dashboardsStyles.formField)}>
            <span {...stylex.props(dashboardsStyles.fieldLabel)}>KPI source</span>
            <Select
              aria-label="KPI source"
              value={kpiKey}
              onValueChange={(v) => setKpiKey(v as KpiKey)}
              options={[
                { value: 'online_hosts', label: 'Online hosts' },
                { value: 'active_hosts', label: 'Active monitored hosts' },
                { value: 'open_incidents', label: 'Open problems' },
                { value: 'firing_rules', label: 'Firing alert rules' },
                { value: 'metrics_per_sec', label: 'Ingestion throughput (metrics/sec)' },
                { value: 'metric_latest', label: 'Latest metric value' },
              ]}
            />
          </div>
        )}

        {type === 'health_list' && (
          <div {...stylex.props(dashboardsStyles.formGrid)}>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <span {...stylex.props(dashboardsStyles.fieldLabel)}>Host type filter</span>
              <Select
                aria-label="Host type filter"
                value={hostTypeFilter}
                onValueChange={setHostTypeFilter}
                options={[
                  { value: 'all', label: 'All host types' },
                  { value: 'agent', label: 'Host agent' },
                  { value: 'snmp', label: 'SNMP network device' },
                  { value: 'ssh', label: 'SSH agentless' },
                  { value: 'winrm', label: 'WinRM agentless' },
                  { value: 'k8s', label: 'Kubernetes node' },
                ]}
              />
            </div>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <span {...stylex.props(dashboardsStyles.fieldLabel)}>Max rows</span>
              <Input
                type="number"
                min={1}
                max={50}
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
              />
            </div>
          </div>
        )}

        {type === 'problem_list' && (
          <div {...stylex.props(dashboardsStyles.formGrid)}>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <span {...stylex.props(dashboardsStyles.fieldLabel)}>Severity filter</span>
              <Select
                aria-label="Severity filter"
                value={severityFilter}
                onValueChange={setSeverityFilter}
                options={[
                  { value: 'all', label: 'All severities' },
                  { value: 'critical', label: 'Critical' },
                  { value: 'warning', label: 'Warning' },
                  { value: 'info', label: 'Info' },
                ]}
              />
            </div>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <span {...stylex.props(dashboardsStyles.fieldLabel)}>Max rows</span>
              <Input
                type="number"
                min={1}
                max={50}
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
              />
            </div>
          </div>
        )}

        {type === 'text' && (
          <div {...stylex.props(dashboardsStyles.formField)}>
            <label htmlFor={markdownId} {...stylex.props(dashboardsStyles.fieldLabel)}>
              Markdown content
            </label>
            <textarea
              id={markdownId}
              value={markdown}
              onChange={(e) => setMarkdown(e.target.value)}
              {...stylex.props(modalStyles.textarea)}
            />
            <p {...stylex.props(modalStyles.helperText)}>
              Safe Markdown only: supports #/##/### headings, bullet lists, **bold**, `code`, and
              links starting with #/ or https://. Raw HTML is never rendered.
            </p>
          </div>
        )}

        <div {...stylex.props(dashboardsStyles.formGrid)}>
          <div {...stylex.props(dashboardsStyles.formField)}>
            <span {...stylex.props(dashboardsStyles.fieldLabel)}>Width (3–12 columns)</span>
            <Input
              type="number"
              min={3}
              max={12}
              aria-label="Widget width columns"
              value={w}
              onChange={(e) => setW(e.target.value)}
            />
          </div>
          <div {...stylex.props(dashboardsStyles.formField)}>
            <span {...stylex.props(dashboardsStyles.fieldLabel)}>Height (2–6 rows)</span>
            <Input
              type="number"
              min={2}
              max={6}
              aria-label="Widget height rows"
              value={h}
              onChange={(e) => setH(e.target.value)}
            />
          </div>
        </div>

        {localError && (
          <p role="alert" {...stylex.props(modalStyles.errorText)}>
            {localError}
          </p>
        )}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 3. ShareDashboardModal (U13-03) [HUMAN REVIEW]
// ---------------------------------------------------------------------------

export interface ShareDashboardModalProps {
  open: boolean;
  onClose: () => void;
  dashboard: DashboardRecord | null;
  teams: DashboardTeamOption[];
  saving?: boolean;
  error?: string | null;
  onSave: (visibility: DashboardVisibility, teamId: string | null) => Promise<void> | void;
}

export function ShareDashboardModal({
  open,
  onClose,
  dashboard,
  teams,
  saving = false,
  error = null,
  onSave,
}: ShareDashboardModalProps) {
  const [visibility, setVisibility] = useState<DashboardVisibility>('private');
  const [teamId, setTeamId] = useState<string>('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !dashboard) {
      return;
    }
    setVisibility(dashboard.visibility);
    setTeamId(dashboard.team_id ?? teams[0]?.id ?? '');
    setCopiedLink(false);
    setLocalError(null);
  }, [open, dashboard, teams]);

  const sharePath = dashboard ? `#/dashboards/${encodeURIComponent(dashboard.id)}` : '';
  const shareUrl =
    typeof window !== 'undefined' && sharePath
      ? `${window.location.origin}${window.location.pathname}${sharePath}`
      : sharePath;

  const handleCopyLink = async () => {
    const ok = await copyTextToClipboard(shareUrl);
    if (ok) {
      setCopiedLink(true);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (visibility === 'team' && !teamId) {
      setLocalError('Select a team to share this dashboard with.');
      return;
    }
    setLocalError(null);
    await onSave(visibility, visibility === 'team' ? teamId : null);
  };

  const teamOptions = teams.map((t) => ({ value: t.id, label: t.name }));

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      title="Share & visibility"
      description="Control who in this workspace can view this dashboard. Changes are recorded in the audit log."
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form="share-dashboard-form" variant="primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save visibility'}
          </Button>
        </>
      }
    >
      <form id="share-dashboard-form" onSubmit={(e) => void handleSubmit(e)} {...stylex.props(modalStyles.form)}>
        <div {...stylex.props(dashboardsStyles.formField)}>
          <span {...stylex.props(dashboardsStyles.fieldLabel)}>Visibility</span>
          <Select
            aria-label="Share visibility"
            value={visibility}
            onValueChange={(val) => setVisibility(val as DashboardVisibility)}
            options={[
              { value: 'private', label: 'Private (only me)' },
              { value: 'team', label: 'Team' },
              { value: 'workspace', label: 'Workspace' },
            ]}
          />
        </div>

        {visibility === 'team' && (
          <div {...stylex.props(dashboardsStyles.formField)}>
            <span {...stylex.props(dashboardsStyles.fieldLabel)}>Team</span>
            {teamOptions.length > 0 ? (
              <Select
                aria-label="Share with team"
                value={teamId}
                onValueChange={setTeamId}
                options={teamOptions}
              />
            ) : (
              <p {...stylex.props(modalStyles.helperText)}>
                No teams are available in this workspace.
              </p>
            )}
          </div>
        )}

        <div {...stylex.props(dashboardsStyles.formField)}>
          <span {...stylex.props(dashboardsStyles.fieldLabel)}>Shareable link</span>
          <div {...stylex.props(modalStyles.codeBox)}>{sharePath || '#/dashboards'}</div>
          <div {...stylex.props(modalStyles.inlineRow)}>
            <Button type="button" variant="secondary" onClick={() => void handleCopyLink()}>
              {copiedLink ? 'Link copied' : 'Copy shareable link'}
            </Button>
          </div>
          <p {...stylex.props(modalStyles.helperText)}>
            Recipients must have permission to view this dashboard.
          </p>
        </div>

        {(localError || error) && (
          <p role="alert" {...stylex.props(modalStyles.errorText)}>
            {localError ?? error}
          </p>
        )}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 4. VersionHistoryDrawer (U13-03)
// ---------------------------------------------------------------------------

export interface VersionHistoryDrawerProps {
  open: boolean;
  onClose: () => void;
  versions: DashboardVersion[];
  currentVersion: number;
  loading?: boolean;
  restoringVersion?: number | null;
  canEdit: boolean;
  onRestore: (versionNumber: number) => Promise<void> | void;
}

export function VersionHistoryDrawer({
  open,
  onClose,
  versions,
  currentVersion,
  loading = false,
  restoringVersion = null,
  canEdit,
  onRestore,
}: VersionHistoryDrawerProps) {
  const [previewVersion, setPreviewVersion] = useState<number | null>(null);

  useEffect(() => {
    if (!open) {
      setPreviewVersion(null);
    }
  }, [open]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      side="right"
      title="Version history"
      description="Immutable snapshots captured on every save. Preview before restoring."
      footer={
        <Button type="button" variant="secondary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div {...stylex.props(dashboardsStyles.stack)}>
        {loading ? (
          <p {...stylex.props(dashboardsStyles.mutedText)}>Loading version snapshots…</p>
        ) : versions.length === 0 ? (
          <EmptyState
            title="No saved versions yet"
            description="Version snapshots are created automatically whenever this dashboard is saved."
          />
        ) : (
          versions.map((ver) => {
            const isCurrent = ver.version_number === currentVersion;
            const isPreviewOpen = previewVersion === ver.version_number;
            const varEntries = Object.entries(ver.variables).filter(
              ([, v]) => typeof v === 'string' && v.length > 0,
            );
            return (
              <div key={ver.version_number} {...stylex.props(modalStyles.versionCard)}>
                <div {...stylex.props(modalStyles.versionHeader)}>
                  <div {...stylex.props(modalStyles.inlineRow)}>
                    <strong>v{ver.version_number}</strong>
                    {isCurrent && <Badge tone="ok">Current</Badge>}
                    <Badge tone="neutral">{ver.widgets.length} widgets</Badge>
                  </div>
                  <span {...stylex.props(dashboardsStyles.monoText)}>
                    {formatTimestamp(ver.created_at)}
                  </span>
                </div>
                <p {...stylex.props(dashboardsStyles.mutedText)}>
                  {ver.change_summary} · by {ver.created_by_label}
                </p>
                <div {...stylex.props(modalStyles.inlineRow)}>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() =>
                      setPreviewVersion(isPreviewOpen ? null : ver.version_number)
                    }
                  >
                    {isPreviewOpen ? 'Hide preview' : 'Preview'}
                  </Button>
                  {canEdit && !isCurrent && (
                    <Button
                      type="button"
                      variant="primary"
                      disabled={restoringVersion !== null}
                      onClick={() => void onRestore(ver.version_number)}
                    >
                      {restoringVersion === ver.version_number ? 'Restoring…' : 'Restore'}
                    </Button>
                  )}
                </div>

                {isPreviewOpen && (
                  <div {...stylex.props(modalStyles.previewBox)}>
                    <div>
                      <strong>Time range:</strong> {ver.time_range}
                    </div>
                    <div>
                      <strong>Variables:</strong>{' '}
                      {varEntries.length > 0
                        ? varEntries.map(([k, v]) => `${k}=${v}`).join(', ')
                        : 'Default (all)'}
                    </div>
                    <div>
                      <strong>Widgets ({ver.widgets.length}):</strong>
                      {ver.widgets.length === 0 ? (
                        <span> None</span>
                      ) : (
                        <ul>
                          {ver.widgets.map((w) => (
                            <li key={w.id}>
                              {w.title} ({w.type}, {w.w}x{w.h} at {w.x},{w.y})
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </Drawer>
  );
}

// ---------------------------------------------------------------------------
// 5. KioskTokensModal (U13-07) [HUMAN REVIEW]
// Security (T-34-16): Newly minted raw token is held ONLY in ephemeral React
// component state, cleared on close, and NEVER persisted to localStorage or
// sessionStorage. Token hashes are never rendered.
// ---------------------------------------------------------------------------

export interface KioskTokensModalProps {
  open: boolean;
  onClose: () => void;
  dashboardId: string;
  dashboardName: string;
  tokensList: KioskTokenSummary[];
  loading?: boolean;
  minting?: boolean;
  revokingId?: string | null;
  error?: string | null;
  onMintToken: (name: string, ttlDays: number) => Promise<KioskTokenCreated | null>;
  onRevokeToken: (tokenId: string) => Promise<void>;
}

export function KioskTokensModal({
  open,
  onClose,
  dashboardId,
  dashboardName,
  tokensList,
  loading = false,
  minting = false,
  revokingId = null,
  error = null,
  onMintToken,
  onRevokeToken,
}: KioskTokensModalProps) {
  const nameId = useId();
  const ttlId = useId();

  const [tokenName, setTokenName] = useState('NOC Wall Display');
  const [ttlDays, setTtlDays] = useState('30');
  // [HUMAN REVIEW] Ephemeral copy-once state only; cleared immediately when modal closes.
  const [newlyMinted, setNewlyMinted] = useState<KioskTokenCreated | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setNewlyMinted(null);
      setCopiedUrl(false);
      setLocalError(null);
    }
  }, [open]);

  const handleMint = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = tokenName.trim();
    const parsedTtl = Math.round(Number(ttlDays));
    if (!trimmed) {
      setLocalError('Display name is required.');
      return;
    }
    if (!Number.isFinite(parsedTtl) || parsedTtl < 1 || parsedTtl > 365) {
      setLocalError('Expiration must be between 1 and 365 days.');
      return;
    }
    setLocalError(null);
    const created = await onMintToken(trimmed, parsedTtl);
    if (created) {
      setNewlyMinted(created);
      setCopiedUrl(false);
      setTokenName('');
    }
  };

  const generatedHashUrl = newlyMinted
    ? `#/dashboards/${encodeURIComponent(dashboardId)}?kiosk=1&token=${encodeURIComponent(newlyMinted.token)}`
    : '';
  const fullKioskUrl =
    newlyMinted && typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}${generatedHashUrl}`
      : generatedHashUrl;

  const handleCopyKioskUrl = async () => {
    if (!fullKioskUrl) {
      return;
    }
    const ok = await copyTextToClipboard(fullKioskUrl);
    if (ok) {
      setCopiedUrl(true);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={`Kiosk / NOC tokens — ${dashboardName}`}
      description="Mint scoped read-only kiosk URLs for wallboard TVs. Tokens cannot access any other dashboard or API."
      footer={
        <Button type="button" variant="secondary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div {...stylex.props(dashboardsStyles.stack)}>
        {newlyMinted && (
          <div role="alert" {...stylex.props(modalStyles.alertBanner)}>
            <p {...stylex.props(modalStyles.alertTitle)}>
              Copy this kiosk URL now — This token will not be shown again
            </p>
            <div data-testid="kiosk-copy-once-url" {...stylex.props(modalStyles.codeBox)}>
              {generatedHashUrl}
            </div>
            <div {...stylex.props(modalStyles.inlineRow)}>
              <Button type="button" variant="primary" onClick={() => void handleCopyKioskUrl()}>
                {copiedUrl ? 'Kiosk URL copied' : 'Copy kiosk URL'}
              </Button>
              <span {...stylex.props(modalStyles.helperText)}>
                Prefix: {newlyMinted.token_prefix} · Expires {formatTimestamp(newlyMinted.expires_at)}
              </span>
            </div>
          </div>
        )}

        <form onSubmit={(e) => void handleMint(e)} {...stylex.props(modalStyles.form)}>
          <div {...stylex.props(dashboardsStyles.formGrid)}>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <label htmlFor={nameId} {...stylex.props(dashboardsStyles.fieldLabel)}>
                Display label
              </label>
              <Input
                id={nameId}
                value={tokenName}
                onChange={(e) => setTokenName(e.target.value)}
                placeholder="e.g. Floor 3 NOC Wall TV"
                maxLength={80}
                required
              />
            </div>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <label htmlFor={ttlId} {...stylex.props(dashboardsStyles.fieldLabel)}>
                TTL (days, 1–365)
              </label>
              <Input
                id={ttlId}
                type="number"
                min={1}
                max={365}
                value={ttlDays}
                onChange={(e) => setTtlDays(e.target.value)}
                required
              />
            </div>
          </div>
          <div>
            <Button type="submit" variant="primary" disabled={minting}>
              {minting ? 'Minting token…' : 'Mint read-only kiosk token'}
            </Button>
          </div>
        </form>

        {(localError || error) && (
          <p role="alert" {...stylex.props(modalStyles.errorText)}>
            {localError ?? error}
          </p>
        )}

        <div {...stylex.props(dashboardsStyles.stack)}>
          <h3 {...stylex.props(dashboardsStyles.sectionTitle)}>Issued tokens</h3>
          {loading ? (
            <p {...stylex.props(dashboardsStyles.mutedText)}>Loading kiosk tokens…</p>
          ) : tokensList.length === 0 ? (
            <EmptyState
              title="No kiosk tokens issued"
              description="Mint a scoped read-only token above to display this dashboard on a NOC wall screen."
            />
          ) : (
            tokensList.map((tok) => {
              const isRevoked = Boolean(tok.revoked_at);
              return (
                <div key={tok.id} {...stylex.props(modalStyles.tokenRow)}>
                  <div>
                    <div {...stylex.props(modalStyles.inlineRow)}>
                      <strong>{tok.name}</strong>
                      <Badge tone="neutral">{tok.token_prefix}…</Badge>
                      <StatusPill
                        tone={isRevoked ? 'crit' : 'ok'}
                        label={isRevoked ? 'Revoked' : 'Active'}
                      />
                    </div>
                    <p {...stylex.props(modalStyles.helperText)}>
                      Expires: {formatTimestamp(tok.expires_at)} · Last used:{' '}
                      {formatTimestamp(tok.last_used_at)}
                    </p>
                  </div>
                  {!isRevoked && (
                    <Button
                      type="button"
                      variant="danger"
                      disabled={revokingId === tok.id}
                      onClick={() => void onRevokeToken(tok.id)}
                    >
                      {revokingId === tok.id ? 'Revoking…' : 'Revoke'}
                    </Button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 6. ExportZnvModal (Phase 61-05)
// ---------------------------------------------------------------------------

export interface ExportZnvModalProps {
  open: boolean;
  onClose: () => void;
  dashboardId: string;
  dashboardName: string;
  token: string;
  onExported?: (filename: string) => void;
}

export function ExportZnvModal({
  open,
  onClose,
  dashboardId,
  dashboardName,
  token,
  onExported,
}: ExportZnvModalProps) {
  const { t } = useI18n();
  const [portable, setPortable] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setPortable(true);
      setError(null);
    }
  }, [open]);

  const handleExport = async () => {
    setExporting(true);
    setError(null);
    try {
      const result = await exportDashboardZnv(token, dashboardId, portable);
      const rawBase = result.filename.replace(/\.znv$/i, '') || dashboardName;
      const safeName = `${sanitizeFilename(rawBase)}.znv`;
      triggerBlobDownload(safeName, result.content, 'application/json;charset=utf-8');
      onExported?.(safeName);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export dashboard.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      title={t('dashboards.export.znvTitle')}
      description={t('dashboards.export.znvDescription')}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose} disabled={exporting}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={exporting}
            data-testid="export-znv-confirm"
            onClick={() => void handleExport()}
          >
            {exporting ? 'Exporting…' : t('dashboards.export.znvConfirm')}
          </Button>
        </>
      }
    >
      <div {...stylex.props(modalStyles.form)}>
        <label {...stylex.props(modalStyles.inlineRow)}>
          <input
            type="checkbox"
            checked={portable}
            data-testid="export-znv-portable-checkbox"
            onChange={(e) => setPortable(e.target.checked)}
          />
          <span {...stylex.props(dashboardsStyles.fieldLabel)}>
            {t('dashboards.export.znvPortable')}
          </span>
        </label>
        {error && (
          <p role="alert" {...stylex.props(modalStyles.errorText)}>
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 7. ImportZnvModal (Phase 61-05)
// ---------------------------------------------------------------------------

export interface ImportZnvModalProps {
  open: boolean;
  onClose: () => void;
  token: string;
  onImported: (dashboard: DashboardRecord) => void;
}

export function formatZnvOriginSignatureBadge(
  origin: ZnvOrigin,
  signatureStatus: ZnvSignatureStatus,
  t: (key: string) => string,
): { label: string; tone: 'ok' | 'warn' | 'crit' } {
  if (origin === 'builtin') {
    if (signatureStatus === 'verified') {
      return { label: t('dashboards.import.originBuiltinVerified'), tone: 'ok' };
    }
    if (signatureStatus === 'invalid') {
      return { label: t('dashboards.import.originBuiltinInvalid'), tone: 'crit' };
    }
    return { label: t('dashboards.import.originBuiltinUnsigned'), tone: 'warn' };
  }
  if (signatureStatus === 'verified') {
    return { label: t('dashboards.import.originImportedVerified'), tone: 'ok' };
  }
  if (signatureStatus === 'invalid') {
    return { label: t('dashboards.import.originImportedInvalid'), tone: 'crit' };
  }
  return { label: t('dashboards.import.originImportedUnsigned'), tone: 'warn' };
}

export function ImportZnvModal({
  open,
  onClose,
  token,
  onImported,
}: ImportZnvModalProps) {
  const { t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [rawJson, setRawJson] = useState<string | null>(null);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [preview, setPreview] = useState<ZnvImportPreviewResponse | null>(null);
  const [conflictMode, setConflictMode] = useState<ZnvConflictMode>('copy');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setRawJson(null);
      setSelectedFileName(null);
      setDragActive(false);
      setPreviewing(false);
      setImporting(false);
      setPreview(null);
      setConflictMode('copy');
      setError(null);
    }
  }, [open]);

  const MAX_ZNV_FILE_BYTES = 1_048_576;
  const isAllowedZnvFile = (file: File): boolean => {
    const lower = file.name.toLowerCase();
    return (
      lower.endsWith('.znv') ||
      lower.endsWith('.json') ||
      file.type === 'application/json'
    );
  };

  const handleReadFile = async (file: File) => {
    setError(null);
    setPreview(null);
    setRawJson(null);
    setSelectedFileName(file.name);
    if (file.size > MAX_ZNV_FILE_BYTES) {
      setError('File exceeds the 1 MiB maximum size limit.');
      return;
    }
    setPreviewing(true);
    try {
      const text = await file.text();
      setRawJson(text);
      const res = await previewImportZnv(token, text);
      setPreview(res);
      setConflictMode((prev) =>
        prev === 'replace' && (!res.conflict.exists || !res.conflict.can_replace) ? 'copy' : 'copy',
      );
    } catch (err) {
      setRawJson(null);
      setError(err instanceof Error ? err.message : 'Failed to preview .znv file.');
    } finally {
      setPreviewing(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    const file = event.dataTransfer.files?.[0];
    if (!file) {
      return;
    }
    if (!isAllowedZnvFile(file)) {
      setRawJson(null);
      setPreview(null);
      setSelectedFileName(file.name);
      setError('Only .znv or .json files are supported.');
      return;
    }
    void handleReadFile(file);
  };

  const handleConfirmImport = async () => {
    if (!rawJson || !preview) {
      return;
    }
    if (conflictMode === 'cancel') {
      onClose();
      return;
    }
    setImporting(true);
    setError(null);
    try {
      const result = await importDashboardZnv(token, rawJson, conflictMode);
      onImported(result.dashboard);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import dashboard.');
    } finally {
      setImporting(false);
    }
  };

  const originBadge = preview
    ? formatZnvOriginSignatureBadge(preview.origin, preview.signature_status, t)
    : null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={t('dashboards.import.title')}
      description={t('dashboards.import.description')}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose} disabled={importing}>
            Cancel
          </Button>
          {preview && (
            <Button
              type="button"
              variant="primary"
              disabled={importing}
              data-testid="import-znv-confirm"
              onClick={() => void handleConfirmImport()}
            >
              {importing ? t('dashboards.import.importing') : t('dashboards.import.confirmSave')}
            </Button>
          )}
        </>
      }
    >
      <div {...stylex.props(modalStyles.form)}>
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
          {...stylex.props(modalStyles.dropZone, dragActive && modalStyles.dropZoneActive)}
        >
          <p {...stylex.props(modalStyles.helperText)}>
            {selectedFileName ?? t('dashboards.import.dropHint')}
          </p>
          <input
            ref={fileInputRef}
            type="file"
            accept=".znv,application/json"
            data-testid="import-znv-file-input"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                void handleReadFile(file);
              }
            }}
            {...stylex.props(modalStyles.hiddenInput)}
          />
          <Button
            type="button"
            variant="secondary"
            disabled={previewing}
            onClick={() => fileInputRef.current?.click()}
          >
            {previewing ? t('dashboards.import.previewing') : t('dashboards.import.chooseFile')}
          </Button>
        </div>

        {preview && (
          <div data-testid="import-znv-preview" {...stylex.props(modalStyles.previewBox)}>
            <div {...stylex.props(modalStyles.versionHeader)}>
              <strong>{preview.title}</strong>
              {originBadge && (
                <span data-testid="import-znv-origin-badge">
                  <Badge tone={originBadge.tone}>{originBadge.label}</Badge>
                </span>
              )}
            </div>
            <div {...stylex.props(modalStyles.inlineRow)}>
              <Badge tone="neutral">
                {t('dashboards.import.widgetCount', { count: preview.widget_count })}
              </Badge>
              <Badge tone="neutral">
                {t('dashboards.import.versionLabel', { version: preview.version })}
              </Badge>
            </div>
            {preview.missing_metrics.length > 0 && (
              <div data-testid="import-znv-missing-metrics" {...stylex.props(modalStyles.alertBanner)}>
                <p {...stylex.props(modalStyles.alertTitle)}>
                  {t('dashboards.import.missingMetricsTitle')}
                </p>
                <p {...stylex.props(modalStyles.helperText)}>
                  {t('dashboards.import.missingMetricsHint')}
                </p>
                <div {...stylex.props(modalStyles.inlineRow)}>
                  {preview.missing_metrics.map((metric) => (
                    <Badge key={metric} tone="warn">
                      {metric}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
            {preview.warnings.length > 0 && (
              <div {...stylex.props(modalStyles.inlineRow)}>
                {preview.warnings.map((warning, idx) => (
                  <Badge key={idx} tone="warn">
                    {warning}
                  </Badge>
                ))}
              </div>
            )}
            <div {...stylex.props(dashboardsStyles.formField)}>
              <span {...stylex.props(dashboardsStyles.fieldLabel)}>
                {t('dashboards.import.conflictLabel')}
              </span>
              {preview.conflict.exists && (
                <p {...stylex.props(modalStyles.helperText)}>
                  {t('dashboards.import.conflictDetected', {
                    name: preview.conflict.name ?? preview.id,
                  })}
                </p>
              )}
              <Select
                aria-label={t('dashboards.import.conflictLabel')}
                value={conflictMode}
                onValueChange={(v) => setConflictMode(v as ZnvConflictMode)}
                options={[
                  { value: 'copy', label: t('dashboards.import.conflictCopy') },
                  ...(preview.conflict.exists && preview.conflict.can_replace
                    ? [{ value: 'replace', label: t('dashboards.import.conflictReplace') }]
                    : []),
                  { value: 'cancel', label: t('dashboards.import.conflictCancel') },
                ]}
              />
            </div>
            <p {...stylex.props(modalStyles.helperText)}>
              {t('dashboards.import.privateNote')}
            </p>
          </div>
        )}

        {error && (
          <p role="alert" {...stylex.props(modalStyles.errorText)}>
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
