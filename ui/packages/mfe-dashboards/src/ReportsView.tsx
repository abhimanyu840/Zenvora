import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  CardListSkeleton,
  EmptyState,
  ErrorPanel,
  FreshnessBadge,
  Input,
  Modal,
  PageHeader,
  Select,
  StatusPill,
  TableRegion,
  TechnicalDetails,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import {
  openHelpDrawer,
  serializeApiError,
  useAppDispatch,
  formatDateTime,
  formatNumber,
  useAppSelector,
  useI18n,
} from '@zenvora/shell';
import {
  createScheduledReport,
  deleteScheduledReport,
  DEMO_LIVE_DATA,
  DEMO_REPORTS,
  downloadReportRun,
  listReportRuns,
  listScheduledReports,
  triggerReportRun,
  updateScheduledReport,
  type CreateScheduledReportPayload,
  type ReportCadence,
  type ReportFormat,
  type ReportRunRecord,
  type ReportType,
  type ScheduledReportRecord,
} from './dashboardsApi';
import {
  prependReportRun,
  removeScheduledReportFromState,
  setDashboardsError,
  setDashboardsLoading,
  setReportRuns,
  setScheduledReports,
  upsertScheduledReport,
} from './dashboardsSlice';
import { exportRowsToCsv, sanitizeFilename } from './exportUtils';
import { dashboardsStyles } from './dashboards.stylex';

const MAX_RECIPIENTS = 50;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const REPORT_TYPE_LABELS: Record<ReportType, string> = {
  weekly_health: 'Weekly health',
  sla_slo: 'SLA / SLO',
  top_problems: 'Top problems',
  capacity: 'Capacity',
};

const CADENCE_DEFAULT_CRON: Record<ReportCadence, string> = {
  daily: '0 7 * * *',
  weekly: '0 7 * * 1',
  monthly: '0 7 1 * *',
};

const reportStyles = stylex.create({
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  textarea: {
    minHeight: '88px',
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
    lineHeight: 1.45,
    resize: 'vertical',
  },
  infoNotice: {
    paddingBlock: '8px',
    paddingInline: '12px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgSurfaceElevated,
    color: tokens.textSecondary,
    fontSize: '12px',
    lineHeight: 1.45,
    fontFamily: tokens.fontSans,
  },
  errorText: {
    margin: 0,
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.statusCrit,
    fontFamily: tokens.fontSans,
  },
  reportCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
    padding: tokens.spaceMd,
    backgroundColor: tokens.bgSurface,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    borderRadius: tokens.radiusMd,
  },
  reportHeader: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: tokens.spaceMd,
  },
  tableHeadCell: {
    paddingBlock: '8px',
    paddingInline: '10px',
    fontSize: '12px',
    fontWeight: 700,
    color: tokens.textMuted,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurfaceElevated,
  },
  tableCell: {
    paddingBlock: '8px',
    paddingInline: '10px',
    fontSize: '12px',
    color: tokens.textPrimary,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
    fontFamily: tokens.fontSans,
  },
});

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTs(iso: string | null | undefined): string {
  if (!iso) {
    return 'Never';
  }
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    return iso;
  }
  return formatDateTime(ms);
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function parseRecipients(raw: string): { recipients: string[]; error: string | null } {
  const entries = raw
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const unique = Array.from(new Set(entries));
  if (unique.length > MAX_RECIPIENTS) {
    return {
      recipients: [],
      error: `A maximum of ${MAX_RECIPIENTS} recipients is allowed per scheduled report.`,
    };
  }
  for (const addr of unique) {
    if (!EMAIL_RE.test(addr)) {
      return {
        recipients: [],
        error: `Invalid email address: "${addr}"`,
      };
    }
  }
  return { recipients: unique, error: null };
}

function buildDemoPdfBytes(report: ScheduledReportRecord, brandName = 'Zenvora'): Blob {
  // Minimal valid offline PDF artifact generated locally in demo mode (no external dependencies).
  const safeTitle = report.name.replace(/[()\\]/g, ' ');
  const safeBrand = brandName.replace(/[()\\]/g, ' ');
  const contentLine = `BT /F1 14 Tf 50 740 Td (${safeBrand} Offline Report: ${safeTitle} [DEMO]) Tj ET`;
  const lines = [
    '%PDF-1.4',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${contentLine.length} >> stream`,
    contentLine,
    'endstream endobj',
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    'xref',
    '0 6',
    '0000000000 65535 f ',
    'trailer << /Size 6 /Root 1 0 R >>',
    'startxref',
    '0',
    '%%EOF',
  ];
  return new Blob([lines.join('\n')], { type: 'application/pdf' });
}

function DashboardsReportsTabs({ active }: { active: 'dashboards' | 'reports' }) {
  const navigate = useNavigate();
  const { t } = useI18n();

  return (
    <div
      role="tablist"
      aria-label={t('nav.dashboardsAndReports')}
      {...stylex.props(dashboardsStyles.toolbarGroup)}
    >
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

/**
 * Scheduled offline PDF/CSV reports view (U13-05, T-34-17).
 * Generates 100% air-gap-safe offline PDF & CSV reports with zero external services
 * and zero fabricated SLA percentages.
 */
export function ReportsView() {
  const dispatch = useAppDispatch();
  const { t } = useI18n();

  const token = useAppSelector((s) => s.auth.token);
  const role = useAppSelector((s) => s.auth.role);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const brandName = useAppSelector((s) => s.uiShell.brandName || 'Zenvora');

  const dashboardsState = useAppSelector((s) => s.dashboards);
  const reports = dashboardsState?.reports ?? [];
  const runsByReportId = dashboardsState?.runsByReportId ?? {};
  const loading = dashboardsState?.loading ?? false;
  const error = dashboardsState?.error ?? null;
  const lastFetchedAt = dashboardsState?.lastFetchedAt ?? null;

  const canWrite = role === 'operator' || role === 'admin';

  const [expandedReportId, setExpandedReportId] = useState<string | null>(null);
  const [runsLoadingId, setRunsLoadingId] = useState<string | null>(null);
  const [runningReportId, setRunningReportId] = useState<string | null>(null);
  const [downloadingRunId, setDownloadingRunId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [partialNotice, setPartialNotice] = useState<string | null>(null);

  // Create / Edit modal state
  const nameId = useId();
  const cronId = useId();
  const recipientsId = useId();

  const [modalOpen, setModalOpen] = useState(false);
  const [editingReport, setEditingReport] = useState<ScheduledReportRecord | null>(null);
  const [formName, setFormName] = useState('');
  const [formType, setFormType] = useState<ReportType>('weekly_health');
  const [formFormat, setFormFormat] = useState<ReportFormat>('pdf');
  const [formCadence, setFormCadence] = useState<ReportCadence>('weekly');
  const [formCron, setFormCron] = useState(CADENCE_DEFAULT_CRON.weekly);
  const [formRecipients, setFormRecipients] = useState('');
  const [formSaving, setFormSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadReports = useCallback(async () => {
    dispatch(setDashboardsLoading(true));
    dispatch(setDashboardsError(null));
    setPartialNotice(null);

    if (dataMode === 'demo') {
      dispatch(setScheduledReports(reports.length > 0 ? reports : DEMO_REPORTS));
      dispatch(setDashboardsLoading(false));
      return;
    }

    try {
      const list = await listScheduledReports(token);
      dispatch(setScheduledReports(list));
    } catch (err) {
      dispatch(setDashboardsError(serializeApiError(err)));
    } finally {
      dispatch(setDashboardsLoading(false));
    }
  }, [dataMode, dispatch, token]);

  useEffect(() => {
    void loadReports();
  }, [dataMode, token]);

  const openCreateModal = () => {
    setEditingReport(null);
    setFormName('');
    setFormType('weekly_health');
    setFormFormat('pdf');
    setFormCadence('weekly');
    setFormCron(CADENCE_DEFAULT_CRON.weekly);
    setFormRecipients('');
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (report: ScheduledReportRecord) => {
    setEditingReport(report);
    setFormName(report.name);
    setFormType(report.report_type);
    setFormFormat(report.format);
    setFormCadence(report.cadence);
    setFormCron(CADENCE_DEFAULT_CRON[report.cadence]);
    setFormRecipients(report.recipients.join(', '));
    setFormError(null);
    setModalOpen(true);
  };

  const handleSaveReport = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedName = formName.trim();
    if (!trimmedName) {
      setFormError('Report name is required.');
      return;
    }
    const { recipients, error: recipientsError } = parseRecipients(formRecipients);
    if (recipientsError) {
      setFormError(recipientsError);
      return;
    }

    setFormSaving(true);
    setFormError(null);
    try {
      const payload: CreateScheduledReportPayload = {
        name: trimmedName,
        report_type: formType,
        format: formFormat,
        cadence: formCadence,
        recipients,
        enabled: editingReport ? editingReport.enabled : true,
      };

      if (dataMode === 'demo') {
        const now = new Date().toISOString();
        const saved: ScheduledReportRecord = editingReport
          ? { ...editingReport, ...payload, updated_at: now }
          : {
              id: `demo-report-${Date.now().toString(36)}`,
              ...payload,
              enabled: true,
              dashboard_id: null,
              last_run_at: null,
              created_at: now,
              updated_at: now,
            };
        dispatch(upsertScheduledReport(saved));
        setModalOpen(false);
        setStatusMessage(
          editingReport ? `Updated report "${saved.name}".` : `Created report "${saved.name}".`,
        );
        return;
      }

      const saved = editingReport
        ? await updateScheduledReport(token, editingReport.id, payload)
        : await createScheduledReport(token, payload);
      dispatch(upsertScheduledReport(saved));
      setModalOpen(false);
      setStatusMessage(
        editingReport ? `Updated report "${saved.name}".` : `Created report "${saved.name}".`,
      );
    } catch (err) {
      setFormError(serializeApiError(err).message);
    } finally {
      setFormSaving(false);
    }
  };

  const handleToggleEnabled = async (report: ScheduledReportRecord) => {
    if (!canWrite) {
      return;
    }
    try {
      if (dataMode === 'demo') {
        dispatch(
          upsertScheduledReport({
            ...report,
            enabled: !report.enabled,
            updated_at: new Date().toISOString(),
          }),
        );
        return;
      }
      const updated = await updateScheduledReport(token, report.id, {
        enabled: !report.enabled,
      });
      dispatch(upsertScheduledReport(updated));
    } catch (err) {
      dispatch(setDashboardsError(serializeApiError(err)));
    }
  };

  const handleDeleteReport = async (report: ScheduledReportRecord) => {
    if (!canWrite) {
      return;
    }
    try {
      if (dataMode !== 'demo') {
        await deleteScheduledReport(token, report.id);
      }
      dispatch(removeScheduledReportFromState(report.id));
      if (expandedReportId === report.id) {
        setExpandedReportId(null);
      }
      setStatusMessage(`Deleted scheduled report "${report.name}".`);
    } catch (err) {
      dispatch(setDashboardsError(serializeApiError(err)));
    }
  };

  const loadRunsForReport = async (reportId: string) => {
    setRunsLoadingId(reportId);
    setPartialNotice(null);
    try {
      if (dataMode === 'demo') {
        const existing = runsByReportId[reportId] ?? [];
        if (existing.length === 0) {
          dispatch(setReportRuns({ reportId, runs: [] }));
        }
        return;
      }
      const runs = await listReportRuns(token, reportId);
      dispatch(setReportRuns({ reportId, runs }));
    } catch (err) {
      setPartialNotice(
        `Unable to load run history: ${serializeApiError(err).message}`,
      );
    } finally {
      setRunsLoadingId(null);
    }
  };

  const handleToggleHistory = (reportId: string) => {
    if (expandedReportId === reportId) {
      setExpandedReportId(null);
      return;
    }
    setExpandedReportId(reportId);
    void loadRunsForReport(reportId);
  };

  const handleRunNow = async (report: ScheduledReportRecord) => {
    if (!canWrite) {
      return;
    }
    setRunningReportId(report.id);
    setStatusMessage(null);
    try {
      if (dataMode === 'demo') {
        const now = new Date().toISOString();
        const baseName = sanitizeFilename(report.name);
        if (report.format === 'csv') {
          const rows = DEMO_LIVE_DATA.hosts.map((h) => ({
            hostname: h.hostname,
            status: h.status,
            group: h.group,
            cpu_pct: h.cpu_pct ?? '',
            mem_pct: h.mem_pct ?? '',
            disk_pct: h.disk_pct ?? '',
          }));
          exportRowsToCsv(
            report.name,
            ['hostname', 'status', 'group', 'cpu_pct', 'mem_pct', 'disk_pct'],
            rows,
            { demoData: true },
          );
        } else {
          const pdfBlob = buildDemoPdfBytes(report, brandName);
          triggerBlobDownload(pdfBlob, `${baseName}-demo.pdf`);
        }
        const demoRun: ReportRunRecord = {
          id: `demo-run-${Date.now().toString(36)}`,
          report_id: report.id,
          status: 'completed',
          format: report.format,
          filename: `${baseName}-demo.${report.format}`,
          byte_size: report.format === 'csv' ? 420 : 612,
          row_count: DEMO_LIVE_DATA.hosts.length,
          summary: 'Generated locally in demo mode',
          created_at: now,
          completed_at: now,
          error: null,
        };
        dispatch(prependReportRun({ reportId: report.id, run: demoRun }));
        dispatch(upsertScheduledReport({ ...report, last_run_at: now, updated_at: now }));
        setExpandedReportId(report.id);
        setStatusMessage(`Generated offline ${report.format.toUpperCase()} report "${report.name}" (demo).`);
        return;
      }

      const run = await triggerReportRun(token, report.id);
      dispatch(prependReportRun({ reportId: report.id, run }));
      dispatch(
        upsertScheduledReport({
          ...report,
          last_run_at: run.created_at || new Date().toISOString(),
        }),
      );
      setExpandedReportId(report.id);
      setStatusMessage(`Triggered report "${report.name}" (${run.status}).`);
    } catch (err) {
      dispatch(setDashboardsError(serializeApiError(err)));
    } finally {
      setRunningReportId(null);
    }
  };

  const handleDownloadRun = async (report: ScheduledReportRecord, run: ReportRunRecord) => {
    setDownloadingRunId(run.id);
    try {
      if (dataMode === 'demo') {
        const blob =
          run.format === 'pdf'
            ? buildDemoPdfBytes(report, brandName)
            : new Blob(['hostname,status,group\nprod-core-01,online,production\n'], {
                type: 'text/csv;charset=utf-8',
              });
        triggerBlobDownload(blob, run.filename);
        return;
      }
      const artifact = await downloadReportRun(token, run.id);
      triggerBlobDownload(artifact.blob, artifact.filename);
    } catch (err) {
      setPartialNotice(`Download failed: ${serializeApiError(err).message}`);
    } finally {
      setDownloadingRunId(null);
    }
  };

  const reportCountLabel = useMemo(
    () => `${reports.length} scheduled ${reports.length === 1 ? 'report' : 'reports'}`,
    [reports.length],
  );

  return (
    <div data-testid="reports-view" {...stylex.props(dashboardsStyles.page)}>
      <PageHeader
        title={t('pages.reports.title')}
        description={t('pages.reports.description')}
        helpLabel={t('header.helpLabel')}
        helpTo="#/help/guides"
        onInContextHelpClick={() => dispatch(openHelpDrawer('reports'))}
        secondaryControls={
          <div {...stylex.props(dashboardsStyles.offlineBadgeRow)}>
            <DashboardsReportsTabs active="reports" />
            <Badge tone="ok">100% Offline PDF &amp; CSV</Badge>
            <FreshnessBadge updatedAt={lastFetchedAt} hasError={Boolean(error)} />
          </div>
        }
        primaryAction={
          canWrite ? (
            <Button type="button" variant="primary" onClick={openCreateModal}>
              New scheduled report
            </Button>
          ) : undefined
        }
      />

      {error && (
        <ErrorPanel error={error} context="reports:list" onRetry={() => void loadReports()} />
      )}

      {partialNotice && (
        <div role="status" {...stylex.props(dashboardsStyles.exportBanner)}>
          {partialNotice}
        </div>
      )}

      {statusMessage && (
        <div role="status" {...stylex.props(dashboardsStyles.exportBanner)}>
          {statusMessage}
        </div>
      )}

      <div {...stylex.props(dashboardsStyles.sectionHeader)}>
        <span {...stylex.props(dashboardsStyles.mutedText)}>{reportCountLabel}</span>
        <Button type="button" variant="secondary" onClick={() => void loadReports()}>
          Refresh
        </Button>
      </div>

      {loading && reports.length === 0 ? (
        <CardListSkeleton cards={3} label="Loading scheduled reports" />
      ) : reports.length === 0 ? (
        <EmptyState
          title="No scheduled reports configured"
          description="Schedule automated 100% offline PDF or CSV reports for weekly fleet health, host availability, top problems, or capacity planning."
          primaryAction={
            canWrite ? (
              <Button type="button" variant="primary" onClick={openCreateModal}>
                New scheduled report
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div {...stylex.props(dashboardsStyles.stack)}>
          {reports.map((report) => {
            const isExpanded = expandedReportId === report.id;
            const runs = runsByReportId[report.id] ?? [];
            return (
              <article
                key={report.id}
                data-testid={`scheduled-report-${report.id}`}
                {...stylex.props(reportStyles.reportCard)}
              >
                <div {...stylex.props(reportStyles.reportHeader)}>
                  <div {...stylex.props(dashboardsStyles.stack)}>
                    <div {...stylex.props(dashboardsStyles.toolbarGroup)}>
                      <h2 {...stylex.props(dashboardsStyles.templateTitle)}>{report.name}</h2>
                      <Badge tone="neutral">{REPORT_TYPE_LABELS[report.report_type]}</Badge>
                      <Badge tone="neutral">{report.format.toUpperCase()}</Badge>
                      <Badge tone="neutral">{report.cadence}</Badge>
                      <StatusPill
                        tone={report.enabled ? 'ok' : 'neutral'}
                        label={report.enabled ? 'Enabled' : 'Paused'}
                      />
                    </div>
                    <p {...stylex.props(dashboardsStyles.mutedText)}>
                      Recipients:{' '}
                      {report.recipients.length > 0
                        ? report.recipients.join(', ')
                        : 'Download-only (no email recipients)'}{' '}
                      · Last run: {formatTs(report.last_run_at)}
                    </p>
                  </div>

                  <div {...stylex.props(dashboardsStyles.toolbarActions)}>
                    {canWrite && (
                      <Button
                        type="button"
                        variant="primary"
                        disabled={runningReportId === report.id}
                        onClick={() => void handleRunNow(report)}
                      >
                        {runningReportId === report.id ? 'Running…' : 'Run now'}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => handleToggleHistory(report.id)}
                    >
                      {isExpanded ? 'Hide history' : 'Run history'}
                    </Button>
                    {canWrite && (
                      <>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => openEditModal(report)}
                        >
                          Edit
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => void handleToggleEnabled(report)}
                        >
                          {report.enabled ? 'Pause' : 'Enable'}
                        </Button>
                        <Button
                          type="button"
                          variant="danger"
                          onClick={() => void handleDeleteReport(report)}
                        >
                          Delete
                        </Button>
                      </>
                    )}
                  </div>
                </div>

                {isExpanded && (
                  <div {...stylex.props(dashboardsStyles.stack)}>
                    {runsLoadingId === report.id ? (
                      <p {...stylex.props(dashboardsStyles.mutedText)}>Loading run history…</p>
                    ) : runs.length === 0 ? (
                      <EmptyState
                        title="No runs recorded yet"
                        description='Click "Run now" to generate an offline report artifact immediately.'
                      />
                    ) : (
                      <TableRegion label={`Run history for ${report.name}`}>
                        <thead>
                          <tr>
                            <th {...stylex.props(reportStyles.tableHeadCell)}>Timestamp</th>
                            <th {...stylex.props(reportStyles.tableHeadCell)}>Format</th>
                            <th {...stylex.props(reportStyles.tableHeadCell)}>Status</th>
                            <th {...stylex.props(reportStyles.tableHeadCell)}>Rows</th>
                            <th {...stylex.props(reportStyles.tableHeadCell)}>Size</th>
                            <th {...stylex.props(reportStyles.tableHeadCell)}>Artifact</th>
                          </tr>
                        </thead>
                        <tbody>
                          {runs.map((run) => (
                            <tr key={run.id}>
                              <td {...stylex.props(reportStyles.tableCell)}>
                                {formatTs(run.created_at)}
                              </td>
                              <td {...stylex.props(reportStyles.tableCell)}>
                                {run.format.toUpperCase()}
                              </td>
                              <td {...stylex.props(reportStyles.tableCell)}>
                                <StatusPill
                                  tone={
                                    run.status === 'completed'
                                      ? 'ok'
                                      : run.status === 'failed'
                                        ? 'crit'
                                        : 'warn'
                                  }
                                  label={run.status}
                                />
                              </td>
                              <td {...stylex.props(reportStyles.tableCell)}>
                                {run.row_count !== null && run.row_count !== undefined
                                  ? formatNumber(run.row_count)
                                  : '—'}
                              </td>
                              <td {...stylex.props(reportStyles.tableCell)}>
                                {formatBytes(run.byte_size)}
                              </td>
                              <td {...stylex.props(reportStyles.tableCell)}>
                                {run.status === 'completed' ? (
                                  <Button
                                    type="button"
                                    variant="secondary"
                                    disabled={downloadingRunId === run.id}
                                    onClick={() => void handleDownloadRun(report, run)}
                                  >
                                    {downloadingRunId === run.id ? 'Downloading…' : 'Download'}
                                  </Button>
                                ) : (
                                  <span>{run.error ?? 'Unavailable'}</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </TableRegion>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <TechnicalDetails summary="Offline report engine & delivery guarantees">
        <p>
          All scheduled PDF and CSV reports are rendered 100% locally inside the {brandName}
          control plane using pure Python (zero headless browser, zero external CDNs or third-party
          rendering APIs). CSV outputs neutralize spreadsheet formula prefixes, and downloads are
          scoped per tenant via authenticated API requests.
        </p>
      </TechnicalDetails>

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        size="lg"
        title={editingReport ? 'Edit scheduled report' : 'New scheduled report'}
        description="Configure an automated 100% offline PDF or CSV report schedule."
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setModalOpen(false)}
              disabled={formSaving}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="scheduled-report-form"
              variant="primary"
              disabled={formSaving}
            >
              {formSaving
                ? 'Saving…'
                : editingReport
                  ? 'Save changes'
                  : 'Create schedule'}
            </Button>
          </>
        }
      >
        <form
          id="scheduled-report-form"
          onSubmit={(e) => void handleSaveReport(e)}
          {...stylex.props(reportStyles.form)}
        >
          <div {...stylex.props(dashboardsStyles.formField)}>
            <label htmlFor={nameId} {...stylex.props(dashboardsStyles.fieldLabel)}>
              Report name
            </label>
            <Input
              id={nameId}
              value={formName}
              onChange={(e) => setFormName(e.target.value)}
              placeholder="e.g. Weekly Fleet Health PDF"
              maxLength={120}
              required
            />
          </div>

          <div {...stylex.props(dashboardsStyles.formGrid)}>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <span {...stylex.props(dashboardsStyles.fieldLabel)}>Report type</span>
              <Select
                aria-label="Report type"
                value={formType}
                onValueChange={(v) => setFormType(v as ReportType)}
                options={[
                  { value: 'weekly_health', label: 'Weekly health' },
                  { value: 'sla_slo', label: 'SLA / SLO' },
                  { value: 'top_problems', label: 'Top problems' },
                  { value: 'capacity', label: 'Capacity' },
                ]}
              />
            </div>

            <div {...stylex.props(dashboardsStyles.formField)}>
              <span {...stylex.props(dashboardsStyles.fieldLabel)}>Format</span>
              <Select
                aria-label="Report format"
                value={formFormat}
                onValueChange={(v) => setFormFormat(v as ReportFormat)}
                options={[
                  { value: 'pdf', label: 'PDF (Offline)' },
                  { value: 'csv', label: 'CSV (Offline)' },
                ]}
              />
            </div>
          </div>

          {formType === 'sla_slo' && (
            <div role="note" {...stylex.props(reportStyles.infoNotice)}>
              Reports real host reporting availability and incident counts. Custom Service SLO
              targets live in Service Health (Phase U14).
            </div>
          )}

          <div {...stylex.props(dashboardsStyles.formGrid)}>
            <div {...stylex.props(dashboardsStyles.formField)}>
              <span {...stylex.props(dashboardsStyles.fieldLabel)}>Cadence</span>
              <Select
                aria-label="Report cadence"
                value={formCadence}
                onValueChange={(v) => {
                  const next = v as ReportCadence;
                  setFormCadence(next);
                  setFormCron(CADENCE_DEFAULT_CRON[next]);
                }}
                options={[
                  { value: 'daily', label: 'Daily' },
                  { value: 'weekly', label: 'Weekly' },
                  { value: 'monthly', label: 'Monthly' },
                ]}
              />
            </div>

            <div {...stylex.props(dashboardsStyles.formField)}>
              <label htmlFor={cronId} {...stylex.props(dashboardsStyles.fieldLabel)}>
                Schedule cron (UTC)
              </label>
              <Input
                id={cronId}
                value={formCron}
                onChange={(e) => setFormCron(e.target.value)}
                placeholder="0 7 * * 1"
              />
            </div>
          </div>

          <div {...stylex.props(dashboardsStyles.formField)}>
            <label htmlFor={recipientsId} {...stylex.props(dashboardsStyles.fieldLabel)}>
              Email recipients (comma or newline separated, max {MAX_RECIPIENTS})
            </label>
            <textarea
              id={recipientsId}
              value={formRecipients}
              onChange={(e) => setFormRecipients(e.target.value)}
              placeholder="sre@company.local, leadership@company.local"
              {...stylex.props(reportStyles.textarea)}
            />
          </div>

          {formError && (
            <p role="alert" {...stylex.props(reportStyles.errorText)}>
              {formError}
            </p>
          )}
        </form>
      </Modal>
    </div>
  );
}
