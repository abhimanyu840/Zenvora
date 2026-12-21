import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router';
import * as stylex from '@stylexjs/stylex';
import { incidentsStyles } from './incidents.stylex';
import {
  ActivityFeedPanel,
  type ActivityFeedItem,
  Badge,
  Button,
  Card,
  CardListSkeleton,
  EmptyState,
  ErrorPanel,
  Input,
  Modal,
  PageHeader,
  Select,
  StatusPill,
  TagEditorBar,
  TechnicalDetails,
  formatRelativeTime,
} from '@zenvora/design-system';
import {
  apiFetch,
  openHelpDrawer,
  serializeApiError,
  useAppDispatch,
  useAppSelector,
  useI18n,
  type SerializedApiError,
} from '@zenvora/shell';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import {
  addIncidentComment,
  approveIncidentTicket,
  assignIncident,
  createIncidentTicket,
  fetchIncidentDetail,
  muteIncident,
  updateIncidentStatus,
  type IncidentCommentDto,
  type IncidentDetailDto,
  type IncidentSeverity,
  type IncidentStatus,
  type IncidentTicketDto,
  type TicketProvider,
} from './incidentsApi';
import { submitRcaFeedback, type RcaEvidenceItem, type RcaResultDto } from './rcaApi';
import { patchIncident } from './incidentsSlice';

const detailStyles = stylex.create({
  stack: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceLg,
  },
  headerBar: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceMd,
  },
  pillGroup: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  actionGroup: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  twoColGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
    gap: tokens.spaceLg,
  },
  sectionTitle: {
    marginTop: 0,
    marginRight: 0,
    marginBottom: tokens.spaceSm,
    marginLeft: 0,
    fontSize: '14px',
    fontWeight: 700,
    color: tokens.textPrimary,
  },
  bodyText: {
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    fontSize: '13px',
    lineHeight: 1.6,
    color: tokens.textPrimary,
  },
  mutedText: {
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    fontSize: '12px',
    color: tokens.textSecondary,
  },
  monoText: {
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
    fontSize: '12px',
    color: tokens.textSecondary,
  },
  listStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
  },
  itemBox: {
    paddingTop: tokens.spaceSm,
    paddingRight: tokens.spaceMd,
    paddingBottom: tokens.spaceSm,
    paddingLeft: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurfaceElevated,
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceXs,
  },
  rowBetween: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  plainEnglishBox: {
    paddingTop: tokens.spaceSm,
    paddingRight: tokens.spaceMd,
    paddingBottom: tokens.spaceSm,
    paddingLeft: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.accentPrimary,
    backgroundColor: tokens.accentSoft,
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceXs,
  },
  plainEnglishLabel: {
    fontSize: '12px',
    fontWeight: 700,
    color: tokens.accentPrimary,
  },
  feedbackRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
    marginTop: tokens.spaceXs,
  },
  mention: {
    fontWeight: 700,
    color: tokens.accentPrimary,
  },
  formStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  formRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  checkboxLabel: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: tokens.spaceXs,
    fontSize: '13px',
    color: tokens.textPrimary,
    cursor: 'pointer',
  },
  bannerOk: {
    paddingBlock: tokens.spaceSm,
    paddingInline: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.statusOk,
    backgroundColor: tokens.statusOkSoft,
    color: tokens.statusOk,
    fontSize: '13px',
    fontWeight: 500,
  },
  linkButton: {
    color: tokens.accentPrimary,
    textDecoration: 'none',
    fontWeight: 600,
    ':hover': {
      textDecoration: 'underline',
    },
  },
});

function severityTone(severity: IncidentSeverity | string): 'crit' | 'warn' | 'info' {
  if (severity === 'critical') return 'crit';
  if (severity === 'warning') return 'warn';
  return 'info';
}

function statusTone(status: IncidentStatus | string): 'crit' | 'warn' | 'ok' {
  if (status === 'resolved') return 'ok';
  if (status === 'acknowledged') return 'warn';
  return 'crit';
}

function formatDurationMs(startIso: string, endIso?: string | null): string {
  const start = Date.parse(startIso);
  const end = endIso ? Date.parse(endIso) : Date.now();
  if (Number.isNaN(start) || Number.isNaN(end)) return '—';
  const totalSec = Math.max(0, Math.round((end - start) / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

function renderWithMentions(body: string): ReactNode {
  const parts = body.split(/(@[A-Za-z0-9._-]+)/g);
  return parts.map((part, idx) =>
    part.startsWith('@') && part.length > 1 ? (
      <span key={`${idx}-${part}`} {...stylex.props(detailStyles.mention)}>
        {part}
      </span>
    ) : (
      <span key={`${idx}-${part}`}>{part}</span>
    ),
  );
}

function buildDeterministicSummary(rca: RcaResultDto): string {
  if (rca.llm_summary && rca.llm_summary.trim().length > 0) {
    return rca.llm_summary;
  }
  const top = rca.candidates[0];
  const cited = (rca.cited_evidence_ids ?? []).join(', ');
  if (!top) {
    return `Deterministic correlation identified cited evidence [${cited}].`;
  }
  return `Likely cause is ${top.entity_name} (${top.entity_type}, confidence ${Math.round(top.score * 100)}%) supported by evidence [${cited}].`;
}

function buildDemoDetail(id: string): IncidentDetailDto {
  const isResolved = id === 'inc-demo-103';
  const isAck = id === 'inc-demo-102';
  const status: IncidentStatus = isResolved ? 'resolved' : isAck ? 'acknowledged' : 'open';
  const host = isResolved ? 'prod-core-00014' : isAck ? 'prod-core-00008' : 'prod-core-00001';
  const title = isResolved
    ? 'Core switch SNMP polling recovered'
    : isAck
      ? 'Telemetry queue backlog is growing on partition 4'
      : 'Checkout API is responding slowly';

  return {
    incident: {
      id,
      title,
      severity: isResolved ? 'info' : isAck ? 'warning' : 'critical',
      status,
      host_id: host,
      owner: isResolved ? 'netops' : isAck ? 'platform-sre' : 'oncall-payments',
      summary: `${title} on ${host}. Multiple downstream health checks degraded simultaneously.`,
      affected_count: isResolved ? 1 : 4,
      alerts_grouped: isResolved ? 3 : 14,
      created_at: '2026-12-06T00:08:12Z',
      resolved_at: isResolved ? '2026-12-06T00:22:12Z' : null,
    },
    alerts: [
      {
        id: 'al-demo-1',
        host_id: host,
        metric_name: 'pg.connections.active',
        value: 198,
        threshold: 180,
        severity: 'critical',
        hop_distance: 1,
        correlation_reason: 'Upstream dependency edge',
        fired_at: '2026-12-06T00:08:12Z',
      },
      {
        id: 'al-demo-2',
        host_id: 'checkout-api-01',
        metric_name: 'http.server.latency_p99',
        value: 2450,
        threshold: 800,
        severity: 'warning',
        hop_distance: 0,
        correlation_reason: 'Direct symptom alert',
        fired_at: '2026-12-06T00:08:25Z',
      },
    ],
    affected_entities: [
      { entity_id: 'pg-primary-01', host_id: 'pg-primary-01', metric_name: 'pg.connections.active', severity: 'critical' },
      { entity_id: 'checkout-api-01', host_id: host, metric_name: 'http.server.latency_p99', severity: 'warning' },
    ],
    timeline: [
      {
        timestamp: '2026-12-06T00:05:00Z',
        kind: 'change',
        title: 'Deployment v2.14.8 rolled out to checkout-api',
        detail: { commit: '85e4df2', actor: 'ci-bot' },
      },
      {
        timestamp: '2026-12-06T00:08:12Z',
        kind: 'alert',
        title: 'pg.connections.active crossed 180 (observed 198)',
      },
      {
        timestamp: '2026-12-06T00:09:00Z',
        kind: 'status_change',
        title: `Problem marked ${status}`,
      },
    ],
    similar_problems: [
      {
        id: 'inc-demo-089',
        title: 'Checkout DB pool exhaustion after connection leak',
        severity: 'critical',
        resolved_at: '2026-11-28T14:15:00Z',
        similarity: 0.91,
      },
    ],
    suggested_next_steps: [
      {
        id: 'step-1',
        title: 'Inspect active database connections on pg-primary-01',
        rationale: 'Connection pool saturation correlates with 1-hop upstream latency.',
        auto_executable: false,
      },
      {
        id: 'step-2',
        title: 'Compare checkout-api v2.14.8 pool config against previous release',
        rationale: 'Deployment occurred 3 minutes before alert onset.',
        auto_executable: false,
      },
    ],
    comments: [
      {
        id: 'cmt-demo-1',
        author_name: 'sre-oncall',
        body: 'Investigating pool saturation with @db-team on pg-primary-01.',
        mentions: ['db-team'],
        created_at: '2026-12-06T00:10:00Z',
      },
    ],
    status_history: [
      {
        id: 'hist-demo-1',
        event_type: 'created',
        from_status: null,
        to_status: 'open',
        actor_name: 'correlator',
        created_at: '2026-12-06T00:08:12Z',
      },
    ],
    tickets: [
      {
        id: 'tkt-demo-1',
        provider: 'servicenow',
        external_key: 'INC0041920',
        external_url: 'https://servicenow.example.internal/INC0041920',
        title: `${title} (${host})`,
        status: 'pending_approval',
        requires_approval: true,
        created_at: '2026-12-06T00:11:00Z',
      },
    ],
    rca: {
      incident_id: id,
      root_cause_entity_id: 'pg-primary-01',
      llm_provider: 'deterministic-template (air-gapped)',
      llm_summary: `pg-primary-01 connection pool exhaustion is the likely upstream cause for "${title}" on ${host}. Evidence [ev-topo-1] and [ev-metric-2] show upstream database saturation.`,
      cited_evidence_ids: ['ev-topo-1', 'ev-metric-2'],
      evidence_ids: ['ev-topo-1', 'ev-metric-2', 'ev-change-3'],
      candidates: [
        {
          entity_id: 'pg-primary-01',
          entity_name: 'pg-primary-01',
          entity_type: 'database',
          score: 0.94,
          topology_hop: 1,
          topology_path: [host, 'checkout-api', 'pg-primary-01'],
          z_score: 4.82,
          ewma_score: 0.91,
          change_correlated: true,
          evidence_ids: ['ev-topo-1', 'ev-metric-2', 'ev-change-3'],
        },
      ],
      evidence_items: [
        {
          evidence_id: 'ev-topo-1',
          kind: 'topology',
          entity_id: 'pg-primary-01',
          summary: `Upstream dependency edge ${host} -> checkout-api -> pg-primary-01`,
          score_contribution: 0.52,
          metadata: { path: [host, 'checkout-api', 'pg-primary-01'], hop: 1 },
        },
        {
          evidence_id: 'ev-metric-2',
          kind: 'metric',
          entity_id: 'pg-primary-01',
          summary: 'pg.connections.active z-score=4.82 sustained above 98% pool saturation.',
          score_contribution: 0.42,
          metadata: { metric: 'pg.connections.active', series: [142, 165, 188, 198] },
        },
        {
          evidence_id: 'ev-change-3',
          kind: 'change',
          entity_id: 'checkout-api',
          summary: 'Deployment v2.14.8 rolled out 3m before alert onset.',
          score_contribution: 0.18,
          metadata: { log_lines: ['2026-12-06T00:05:00Z deploy checkout-api:v2.14.8 completed'] },
        },
      ],
    },
  };
}

function downloadPostIncidentReport(
  detail: IncidentDetailDto,
  format: 'markdown' | 'json' | 'text',
): void {
  const { incident, rca, affected_entities, alerts, suggested_next_steps } = detail;
  const duration = formatDurationMs(incident.created_at, incident.resolved_at);
  const topCause = rca?.candidates[0]?.entity_name ?? 'Undetermined';

  let content = '';
  let mime = 'text/plain;charset=utf-8';
  let ext = 'txt';

  if (format === 'json') {
    content = JSON.stringify(
      {
        id: incident.id,
        title: incident.title,
        status: incident.status,
        severity: incident.severity,
        duration,
        primary_likely_cause: topCause,
        affected_count: affected_entities.length,
        alerts_grouped: alerts.length,
        suggested_next_steps,
        generated_at: new Date().toISOString(),
      },
      null,
      2,
    );
    mime = 'application/json;charset=utf-8';
    ext = 'json';
  } else if (format === 'markdown') {
    content = [
      `# Post-Incident Summary: ${incident.title}`,
      '',
      `- **Problem ID:** ${incident.id}`,
      `- **Severity:** ${incident.severity}`,
      `- **Status:** ${incident.status}`,
      `- **Duration:** ${duration}`,
      `- **Primary likely cause:** ${topCause}`,
      `- **Affected items:** ${affected_entities.length}`,
      `- **Alerts grouped:** ${alerts.length}`,
      '',
      '## Suggested Next Steps',
      ...suggested_next_steps.map((s) => `- ${s.title}: ${s.rationale}`),
      '',
    ].join('\n');
    mime = 'text/markdown;charset=utf-8';
    ext = 'md';
  } else {
    content = [
      `POST-INCIDENT SUMMARY: ${incident.title}`,
      `ID: ${incident.id} | Severity: ${incident.severity} | Status: ${incident.status}`,
      `Duration: ${duration} | Likely Cause: ${topCause}`,
      `Affected: ${affected_entities.length} | Alerts Grouped: ${alerts.length}`,
      '',
      'Suggested Next Steps:',
      ...suggested_next_steps.map((s, idx) => `${idx + 1}. ${s.title} - ${s.rationale}`),
    ].join('\n');
  }

  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `problem-${incident.id}-summary.${ext}`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

export function ProblemDetailView() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const { t } = useI18n();

  const token = useAppSelector((s) => s.auth.token) ?? '';
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);

  const [detail, setDetail] = useState<IncidentDetailDto | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<SerializedApiError | null>(null);
  const [actionBanner, setActionBanner] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<boolean>(false);

  // Plain-English summary toggle (T-30-11)
  const [showPlainEnglish, setShowPlainEnglish] = useState<boolean>(false);

  // Expandable evidence details & AI-16 feedback
  const [expandedEvidence, setExpandedEvidence] = useState<Record<string, boolean>>({});
  const [evidenceDetailsData, setEvidenceDetailsData] = useState<Record<string, string>>({});
  const [feedbackOpenId, setFeedbackOpenId] = useState<string | null>(null);
  const [feedbackReason, setFeedbackReason] = useState<string>('');
  const [feedbackSubmitted, setFeedbackSubmitted] = useState<Record<string, boolean>>({});

  // Modals: Assign, Mute, Create Ticket
  const [assignOpen, setAssignOpen] = useState<boolean>(false);
  const [assignOwner, setAssignOwner] = useState<string>('');
  const [muteOpen, setMuteOpen] = useState<boolean>(false);
  const [muteMinutes, setMuteMinutes] = useState<string>('60');
  const [muteReason, setMuteReason] = useState<string>('');
  const [ticketOpen, setTicketOpen] = useState<boolean>(false);
  const [ticketProvider, setTicketProvider] = useState<TicketProvider>('servicenow');
  const [ticketTitle, setTicketTitle] = useState<string>('');
  const [ticketDesc, setTicketDesc] = useState<string>('');
  const [ticketRequiresApproval, setTicketRequiresApproval] = useState<boolean>(true);

  // Comment composer
  const [commentBody, setCommentBody] = useState<string>('');

  const epochRef = useRef(0);

  const loadDetail = useCallback(async () => {
    if (!id) {
      setLoading(false);
      return;
    }
    if (dataMode === 'demo') {
      epochRef.current += 1;
      setDetail(buildDemoDetail(id));
      setLoading(false);
      setError(null);
      return;
    }

    epochRef.current += 1;
    const currentEpoch = epochRef.current;
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    try {
      const data = await fetchIncidentDetail(id, token, controller.signal);
      if (!controller.signal.aborted && currentEpoch === epochRef.current) {
        setDetail(data);
      }
    } catch (err) {
      if (!controller.signal.aborted && currentEpoch === epochRef.current) {
        setError(serializeApiError(err));
      }
    } finally {
      if (!controller.signal.aborted && currentEpoch === epochRef.current) {
        setLoading(false);
      }
    }
  }, [dataMode, id, token]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const rca = detail?.rca ?? null;
  const hasEvidenceForPlainEnglish = useMemo(() => {
    if (!rca) return false;
    return (
      Array.isArray(rca.evidence_items) &&
      rca.evidence_items.length > 0 &&
      Array.isArray(rca.cited_evidence_ids) &&
      rca.cited_evidence_ids.length > 0
    );
  }, [rca]);

  const demoActivityEntries = useMemo<ActivityFeedItem[] | undefined>(() => {
    if (dataMode !== 'demo' || !detail) return undefined;
    return detail.status_history.map((h) => ({
      id: h.id,
      resource_type: 'incident',
      resource_id: detail.incident.id,
      actor: h.actor_name,
      action: h.event_type,
      summary:
        h.from_status == null
          ? `Problem created as ${h.to_status ?? detail.incident.status}`
          : `Status changed from ${h.from_status} to ${h.to_status ?? detail.incident.status}`,
      created_at: h.created_at,
    }));
  }, [dataMode, detail]);

  async function handleStatusChange(nextStatus: IncidentStatus) {
    if (!detail) return;
    setActionBusy(true);
    setError(null);
    try {
      if (dataMode === 'demo') {
        const updated = {
          ...detail.incident,
          status: nextStatus,
          resolved_at: nextStatus === 'resolved' ? new Date().toISOString() : detail.incident.resolved_at,
        };
        setDetail({ ...detail, incident: updated });
        dispatch(patchIncident(updated));
      } else {
        const updated = await updateIncidentStatus(detail.incident.id, nextStatus, token);
        setDetail({ ...detail, incident: updated });
        dispatch(patchIncident(updated));
      }
      setActionBanner(`Problem marked ${nextStatus}.`);
    } catch (err) {
      setError(serializeApiError(err));
    } finally {
      setActionBusy(false);
    }
  }

  async function handleAssignSubmit() {
    if (!detail || !assignOwner.trim()) return;
    setActionBusy(true);
    setError(null);
    try {
      if (dataMode === 'demo') {
        const updated = { ...detail.incident, owner: assignOwner.trim() };
        setDetail({ ...detail, incident: updated });
        dispatch(patchIncident(updated));
      } else {
        const updated = await assignIncident(detail.incident.id, assignOwner.trim(), token);
        setDetail({ ...detail, incident: updated });
        dispatch(patchIncident(updated));
      }
      setAssignOpen(false);
      setAssignOwner('');
      setActionBanner('Owner updated.');
    } catch (err) {
      setError(serializeApiError(err));
    } finally {
      setActionBusy(false);
    }
  }

  async function handleMuteSubmit() {
    if (!detail) return;
    const mins = Math.max(1, Math.min(10080, Number.parseInt(muteMinutes, 10) || 60));
    setActionBusy(true);
    setError(null);
    try {
      if (dataMode === 'demo') {
        const mutedUntil = new Date(Date.now() + mins * 60_000).toISOString();
        const updated = {
          ...detail.incident,
          muted_until: mutedUntil,
          mute_reason: muteReason.trim() || 'Muted by operator',
        };
        setDetail({ ...detail, incident: updated });
        dispatch(patchIncident(updated));
      } else {
        const updated = await muteIncident(
          detail.incident.id,
          mins,
          muteReason.trim() || 'Muted by operator',
          token,
        );
        setDetail({ ...detail, incident: updated });
        dispatch(patchIncident(updated));
      }
      setMuteOpen(false);
      setMuteReason('');
      setActionBanner(`Muted for ${mins} minutes.`);
    } catch (err) {
      setError(serializeApiError(err));
    } finally {
      setActionBusy(false);
    }
  }

  async function handleCreateTicket() {
    if (!detail || !ticketTitle.trim()) return;
    setActionBusy(true);
    setError(null);
    try {
      let created: IncidentTicketDto;
      if (dataMode === 'demo') {
        created = {
          id: `tkt-${Date.now()}`,
          provider: ticketProvider,
          external_key: ticketRequiresApproval ? 'PENDING' : 'INC0099123',
          external_url: '',
          title: ticketTitle.trim(),
          description: ticketDesc.trim(),
          status: ticketRequiresApproval ? 'pending_approval' : 'created',
          requires_approval: ticketRequiresApproval,
          created_at: new Date().toISOString(),
        };
      } else {
        created = await createIncidentTicket(
          detail.incident.id,
          {
            provider: ticketProvider,
            title: ticketTitle.trim(),
            description: ticketDesc.trim(),
            requires_approval: ticketRequiresApproval,
          },
          token,
        );
      }
      setDetail({ ...detail, tickets: [created, ...detail.tickets] });
      setTicketOpen(false);
      setTicketTitle('');
      setTicketDesc('');
      setActionBanner(
        created.status === 'pending_approval'
          ? 'Ticket queued for operator approval.'
          : `Ticket ${created.external_key} created.`,
      );
    } catch (err) {
      setError(serializeApiError(err));
    } finally {
      setActionBusy(false);
    }
  }

  async function handleApproveTicket(ticketId: string) {
    if (!detail) return;
    setActionBusy(true);
    setError(null);
    try {
      let updatedTicket: IncidentTicketDto;
      if (dataMode === 'demo') {
        const existing = detail.tickets.find((tk) => tk.id === ticketId);
        updatedTicket = {
          ...(existing ?? {
            id: ticketId,
            provider: 'servicenow',
            external_key: 'INC0041920',
            external_url: '',
            title: detail.incident.title,
            requires_approval: true,
            created_at: new Date().toISOString(),
          }),
          status: 'created',
          approved_at: new Date().toISOString(),
        };
      } else {
        updatedTicket = await approveIncidentTicket(detail.incident.id, ticketId, token);
      }
      setDetail({
        ...detail,
        tickets: detail.tickets.map((tk) => (tk.id === ticketId ? updatedTicket : tk)),
      });
      setActionBanner(`Ticket ${updatedTicket.external_key} approved.`);
    } catch (err) {
      setError(serializeApiError(err));
    } finally {
      setActionBusy(false);
    }
  }

  async function handleAddComment() {
    if (!detail || !commentBody.trim()) return;
    setActionBusy(true);
    setError(null);
    try {
      let created: IncidentCommentDto;
      if (dataMode === 'demo') {
        const mentions = Array.from(commentBody.matchAll(/@([A-Za-z0-9._-]+)/g)).map((m) => m[1]);
        created = {
          id: `cmt-${Date.now()}`,
          author_name: 'operator',
          body: commentBody.trim(),
          mentions,
          created_at: new Date().toISOString(),
        };
      } else {
        created = await addIncidentComment(detail.incident.id, commentBody.trim(), token);
      }
      setDetail({ ...detail, comments: [...detail.comments, created] });
      setCommentBody('');
    } catch (err) {
      setError(serializeApiError(err));
    } finally {
      setActionBusy(false);
    }
  }

  async function handleToggleEvidence(item: RcaEvidenceItem) {
    const nextOpen = !expandedEvidence[item.evidence_id];
    setExpandedEvidence((prev) => ({ ...prev, [item.evidence_id]: nextOpen }));
    if (!nextOpen || evidenceDetailsData[item.evidence_id]) {
      return;
    }

    if (dataMode === 'demo') {
      if (item.kind === 'topology') {
        const topPath = rca?.candidates[0]?.topology_path?.join(' -> ') || item.summary;
        setEvidenceDetailsData((prev) => ({ ...prev, [item.evidence_id]: `Topology path: ${topPath}` }));
      } else if (item.kind === 'metric') {
        const series = (item.metadata?.series as number[] | undefined) ?? [142, 165, 188, 198];
        setEvidenceDetailsData((prev) => ({
          ...prev,
          [item.evidence_id]: `Recent metric samples: ${series.join(', ')}`,
        }));
      } else {
        const lines = (item.metadata?.log_lines as string[] | undefined) ?? [item.summary];
        setEvidenceDetailsData((prev) => ({ ...prev, [item.evidence_id]: lines.join('\n') }));
      }
      return;
    }

    try {
      if (item.kind === 'metric') {
        const metricName = String(item.metadata?.metric ?? 'cpu.utilization');
        const res = await apiFetch<{ series?: Array<{ value: number }> }>(
          `/api/v1/metrics/query?metric=${encodeURIComponent(metricName)}&host_id=${encodeURIComponent(item.entity_id)}`,
          token,
          { method: 'GET' },
        );
        const pts = (res.series ?? []).slice(-6).map((p) => p.value);
        setEvidenceDetailsData((prev) => ({
          ...prev,
          [item.evidence_id]: pts.length > 0 ? `Series: ${pts.join(', ')}` : item.summary,
        }));
      } else if (item.kind === 'topology') {
        const topPath = rca?.candidates[0]?.topology_path?.join(' -> ') || item.summary;
        setEvidenceDetailsData((prev) => ({ ...prev, [item.evidence_id]: `Topology path: ${topPath}` }));
      } else {
        const res = await apiFetch<{ logs?: Array<{ message?: string }> }>(
          `/api/v1/logs/query?host_id=${encodeURIComponent(item.entity_id)}&limit=5`,
          token,
          { method: 'GET' },
        );
        const lines = (res.logs ?? []).map((l) => l.message ?? '').filter(Boolean);
        setEvidenceDetailsData((prev) => ({
          ...prev,
          [item.evidence_id]: lines.length > 0 ? lines.join('\n') : item.summary,
        }));
      }
    } catch {
      setEvidenceDetailsData((prev) => ({ ...prev, [item.evidence_id]: item.summary }));
    }
  }

  async function handleSubmitFeedback(evidenceId: string) {
    if (!detail) return;
    setActionBusy(true);
    try {
      if (dataMode !== 'demo') {
        await submitRcaFeedback(
          detail.incident.id,
          {
            rca_result_id: rca?.incident_id,
            evidence_id: evidenceId,
            verdict: 'wrong',
            reason: feedbackReason.trim() || 'Operator marked evidence inaccurate',
          },
          token,
        );
      }
      setFeedbackSubmitted((prev) => ({ ...prev, [evidenceId]: true }));
      setFeedbackOpenId(null);
      setFeedbackReason('');
      setActionBanner('RCA feedback recorded.');
    } catch (err) {
      setError(serializeApiError(err));
    } finally {
      setActionBusy(false);
    }
  }

  async function handleCopyLink() {
    if (!detail) return;
    const shareUrl = `#/problems/${encodeURIComponent(detail.incident.id)}`;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
      }
      setActionBanner(`Copied link ${shareUrl}`);
    } catch {
      setActionBanner(`Shareable link: ${shareUrl}`);
    }
  }

  if (loading) {
    return (
      <div {...stylex.props(detailStyles.stack)}>
        <PageHeader title="Problem details" description="Loading problem record..." />
        <CardListSkeleton cards={4} label="Loading problem" />
      </div>
    );
  }

  if (error && !detail) {
    return (
      <div {...stylex.props(detailStyles.stack)}>
        <PageHeader
          title="Problem details"
          description="Unable to load problem"
          primaryAction={
            <Button variant="secondary" onClick={() => navigate('/problems')}>
              Back to problems
            </Button>
          }
        />
        <ErrorPanel error={error} title="Failed to load problem" onRetry={() => void loadDetail()} />
      </div>
    );
  }

  if (!detail) {
    return (
      <EmptyState
        title="Problem not found"
        description="This problem record does not exist or is no longer accessible."
        primaryAction={
          <Button variant="primary" onClick={() => navigate('/problems')}>
            Back to problems
          </Button>
        }
      />
    );
  }

  const { incident } = detail;
  const topCandidate = rca?.candidates[0] ?? null;

  return (
    <div {...stylex.props(detailStyles.stack)}>
      <PageHeader
        title={incident.title}
        description={t('pages.problems.description')}
        inContextHelpLabel={t('help.aboutThisPage')}
        onInContextHelpClick={() => dispatch(openHelpDrawer('problems'))}
        secondaryControls={
          <Button variant="secondary" onClick={() => navigate('/problems')}>
            ← Back to problems
          </Button>
        }
      />

      {error ? <ErrorPanel error={error} title="Action failed" /> : null}
      {actionBanner ? <div {...stylex.props(detailStyles.bannerOk)}>{actionBanner}</div> : null}

      {/* Header status + actions */}
      <Card>
        <div {...stylex.props(detailStyles.headerBar)}>
          <div {...stylex.props(detailStyles.pillGroup)}>
            <StatusPill tone={statusTone(incident.status)} label={incident.status} />
            <StatusPill tone={severityTone(incident.severity)} label={incident.severity} />
            {incident.owner ? <Badge tone="neutral">Owner: {incident.owner}</Badge> : null}
            {incident.muted_until ? <Badge tone="warn">Muted</Badge> : null}
            <span {...stylex.props(detailStyles.monoText)}>
              Started {formatRelativeTime(incident.created_at)} ({formatDurationMs(incident.created_at, incident.resolved_at)})
            </span>
          </div>

          <div {...stylex.props(detailStyles.actionGroup)}>
            <Button
              
              variant="secondary"
              disabled={actionBusy || incident.status !== 'open'}
              onClick={() => void handleStatusChange('acknowledged')}
            >
              Acknowledge
            </Button>
            <Button
              
              variant="secondary"
              disabled={actionBusy}
              onClick={() => {
                setAssignOwner(incident.owner ?? '');
                setAssignOpen(true);
              }}
            >
              Assign
            </Button>
            <Button
              
              variant="secondary"
              disabled={actionBusy}
              onClick={() => setMuteOpen(true)}
            >
              Mute
            </Button>
            <Button
              
              variant="primary"
              disabled={actionBusy || incident.status === 'resolved'}
              onClick={() => void handleStatusChange('resolved')}
            >
              Resolve
            </Button>
            <Button
              
              variant="secondary"
              disabled={actionBusy}
              onClick={() => {
                setTicketTitle(incident.title);
                setTicketDesc(incident.summary ?? '');
                setTicketOpen(true);
              }}
            >
              Create ticket
            </Button>
            <Button variant="secondary" onClick={() => void handleCopyLink()}>
              Copy link
            </Button>
          </div>
        </div>
      </Card>

      {/* U9-10 Post-Incident Summary & Export */}
      {incident.status === 'resolved' ? (
        <Card>
          <div {...stylex.props(detailStyles.rowBetween)}>
            <div>
              <h2 {...stylex.props(detailStyles.sectionTitle)}>Post-incident summary</h2>
              <p {...stylex.props(detailStyles.bodyText)}>
                Resolved in {formatDurationMs(incident.created_at, incident.resolved_at)} · Primary likely cause:{' '}
                <strong>{topCandidate?.entity_name ?? 'Undetermined'}</strong> · Affected items:{' '}
                {detail.affected_entities.length} · Alerts grouped: {detail.alerts.length}
              </p>
            </div>
            <div {...stylex.props(detailStyles.actionGroup)}>
              <Button variant="secondary" onClick={() => downloadPostIncidentReport(detail, 'markdown')}>
                Export Markdown
              </Button>
              <Button variant="secondary" onClick={() => downloadPostIncidentReport(detail, 'json')}>
                Export JSON
              </Button>
              <Button variant="secondary" onClick={() => downloadPostIncidentReport(detail, 'text')}>
                Export Text
              </Button>
            </div>
          </div>
        </Card>
      ) : null}

      {/* Section 1: What happened */}
      <Card>
        <h2 {...stylex.props(detailStyles.sectionTitle)}>What happened</h2>
        <p {...stylex.props(detailStyles.bodyText)}>{incident.summary || incident.title}</p>
      </Card>

      {/* Section 2: Likely cause + Plain-English summary + How we know evidence + AI-16 */}
      <Card>
        <div {...stylex.props(detailStyles.rowBetween)}>
          <h2 {...stylex.props(detailStyles.sectionTitle)}>Likely cause</h2>
          {hasEvidenceForPlainEnglish ? (
            <Button
              
              variant={showPlainEnglish ? 'primary' : 'secondary'}
              onClick={() => setShowPlainEnglish((prev) => !prev)}
            >
              Plain-English summary
            </Button>
          ) : null}
        </div>

        {topCandidate ? (
          <div {...stylex.props(detailStyles.listStack)}>
            <p {...stylex.props(detailStyles.bodyText)}>
              <strong>{topCandidate.entity_name}</strong> ({topCandidate.entity_type}) — confidence{' '}
              <strong>{Math.round(topCandidate.score * 100)}%</strong> (z-score {topCandidate.z_score.toFixed(2)},{' '}
              {topCandidate.topology_hop} hop)
            </p>
          </div>
        ) : (
          <p {...stylex.props(detailStyles.mutedText)}>No deterministic root-cause candidate ranked yet.</p>
        )}

        {hasEvidenceForPlainEnglish && showPlainEnglish && rca ? (
          <div {...stylex.props(detailStyles.plainEnglishBox)}>
            <span {...stylex.props(detailStyles.plainEnglishLabel)}>Generated from the evidence below</span>
            <p {...stylex.props(detailStyles.bodyText)}>{buildDeterministicSummary(rca)}</p>
          </div>
        ) : null}

        <div {...stylex.props(detailStyles.listStack)}>
          <h3 {...stylex.props(detailStyles.sectionTitle)}>How we know</h3>
          {(rca?.evidence_items ?? []).length === 0 ? (
            <p {...stylex.props(detailStyles.mutedText)}>No correlated evidence items recorded.</p>
          ) : (
            (rca?.evidence_items ?? []).map((item) => {
              const isExpanded = Boolean(expandedEvidence[item.evidence_id]);
              const isFeedbackOpen = feedbackOpenId === item.evidence_id;
              const isSubmitted = Boolean(feedbackSubmitted[item.evidence_id]);
              return (
                <div key={item.evidence_id} {...stylex.props(detailStyles.itemBox)}>
                  <div {...stylex.props(detailStyles.rowBetween)}>
                    <div {...stylex.props(detailStyles.pillGroup)}>
                      <Badge tone="neutral">{item.kind}</Badge>
                      <span {...stylex.props(detailStyles.monoText)}>[{item.evidence_id}]</span>
                      <span {...stylex.props(detailStyles.bodyText)}>{item.summary}</span>
                    </div>
                    <div {...stylex.props(detailStyles.actionGroup)}>
                      <Button variant="secondary" onClick={() => void handleToggleEvidence(item)}>
                        {isExpanded ? 'Hide details' : 'Show details'}
                      </Button>
                      <Button
                        
                        variant="secondary"
                        disabled={isSubmitted}
                        onClick={() => setFeedbackOpenId(isFeedbackOpen ? null : item.evidence_id)}
                      >
                        {isSubmitted ? 'Feedback recorded' : 'This was wrong'}
                      </Button>
                    </div>
                  </div>

                  {isExpanded ? (
                    <TechnicalDetails defaultOpen summary="Evidence detail">
                      {evidenceDetailsData[item.evidence_id] ?? JSON.stringify(item.metadata ?? {}, null, 2)}
                    </TechnicalDetails>
                  ) : null}

                  {isFeedbackOpen ? (
                    <div {...stylex.props(detailStyles.feedbackRow)}>
                      <Input
                        aria-label={`Feedback reason for ${item.evidence_id}`}
                        placeholder="Why was this evidence wrong?"
                        value={feedbackReason}
                        onChange={(e) => setFeedbackReason(e.target.value)}
                      />
                      <Button
                        
                        variant="primary"
                        disabled={actionBusy}
                        onClick={() => void handleSubmitFeedback(item.evidence_id)}
                      >
                        Submit feedback
                      </Button>
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
      </Card>

      {/* Sections 3 & 4: Affected + Timeline */}
      <div {...stylex.props(detailStyles.twoColGrid)}>
        <Card>
          <h2 {...stylex.props(detailStyles.sectionTitle)}>Affected</h2>
          {detail.affected_entities.length === 0 ? (
            <p {...stylex.props(detailStyles.mutedText)}>No affected hosts or services listed.</p>
          ) : (
            <div {...stylex.props(detailStyles.listStack)}>
              {detail.affected_entities.map((ent, idx) => (
                <div key={`${ent.host_id}-${idx}`} {...stylex.props(detailStyles.itemBox)}>
                  <div {...stylex.props(detailStyles.rowBetween)}>
                    <span {...stylex.props(detailStyles.bodyText)}>
                      <strong>{ent.host_id}</strong>
                      {ent.metric_name ? ` · ${ent.metric_name}` : ''}
                    </span>
                    <StatusPill tone={severityTone(ent.severity)} label={String(ent.severity)} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card>
          <h2 {...stylex.props(detailStyles.sectionTitle)}>Timeline</h2>
          {detail.timeline.length === 0 ? (
            <p {...stylex.props(detailStyles.mutedText)}>No timeline events recorded.</p>
          ) : (
            <div {...stylex.props(detailStyles.listStack)}>
              {detail.timeline.map((ev, idx) => (
                <div key={`${ev.timestamp}-${idx}`} {...stylex.props(detailStyles.itemBox)}>
                  <div {...stylex.props(detailStyles.rowBetween)}>
                    <Badge tone="neutral">{ev.kind}</Badge>
                    <span {...stylex.props(detailStyles.monoText)}>{formatRelativeTime(ev.timestamp)}</span>
                  </div>
                  <p {...stylex.props(detailStyles.bodyText)}>{ev.title}</p>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <TagEditorBar
        tags={
          Array.isArray((detail as unknown as { tags?: string[] }).tags)
            ? ((detail as unknown as { tags?: string[] }).tags ?? [])
            : []
        }
        ownerTeam={(detail as unknown as { owner_team?: string }).owner_team}
        onChange={() => {
          // Incident tags/team ownership updated
        }}
      />

      <ActivityFeedPanel
        resourceType="incident"
        resourceId={detail.incident.id}
        token={token}
        demoEntries={demoActivityEntries}
      />

      {/* Sections 5 & 6: Related alerts + Similar past problems */}
      <div {...stylex.props(detailStyles.twoColGrid)}>
        <Card>
          <h2 {...stylex.props(detailStyles.sectionTitle)}>Related alerts</h2>
          {detail.alerts.length === 0 ? (
            <p {...stylex.props(detailStyles.mutedText)}>No grouped alerts.</p>
          ) : (
            <div {...stylex.props(detailStyles.listStack)}>
              {detail.alerts.map((al) => (
                <div key={al.id} {...stylex.props(detailStyles.itemBox)}>
                  <div {...stylex.props(detailStyles.rowBetween)}>
                    <span {...stylex.props(detailStyles.bodyText)}>
                      <strong>{al.metric_name ?? al.id}</strong> on {al.host_id ?? 'unknown'}
                    </span>
                    <StatusPill tone={severityTone(al.severity ?? 'info')} label={al.severity ?? 'info'} />
                  </div>
                  <span {...stylex.props(detailStyles.monoText)}>
                    value={al.value ?? '—'} threshold={al.threshold ?? '—'} · hop {al.hop_distance ?? 0}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card>
          <h2 {...stylex.props(detailStyles.sectionTitle)}>Similar past problems</h2>
          {detail.similar_problems.length === 0 ? (
            <p {...stylex.props(detailStyles.mutedText)}>No similar historical problems matched.</p>
          ) : (
            <div {...stylex.props(detailStyles.listStack)}>
              {detail.similar_problems.map((sim) => (
                <div key={sim.id} {...stylex.props(detailStyles.itemBox)}>
                  <div {...stylex.props(detailStyles.rowBetween)}>
                    <a
                      href={`#/problems/${encodeURIComponent(sim.id)}`}
                      {...stylex.props(detailStyles.linkButton)}
                      onClick={(e) => {
                        e.preventDefault();
                        navigate(`/problems/${encodeURIComponent(sim.id)}`);
                      }}
                    >
                      {sim.title}
                    </a>
                    {sim.similarity != null ? (
                      <Badge tone="neutral">{Math.round(sim.similarity * 100)}% match</Badge>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Section 7: Suggested next steps */}
      <Card>
        <div {...stylex.props(detailStyles.rowBetween)}>
          <h2 {...stylex.props(detailStyles.sectionTitle)}>Suggested next steps</h2>
          <Badge tone="neutral">Read-only guidance</Badge>
        </div>
        {detail.suggested_next_steps.length === 0 ? (
          <p {...stylex.props(detailStyles.mutedText)}>No remediation steps suggested.</p>
        ) : (
          <div {...stylex.props(detailStyles.listStack)}>
            {detail.suggested_next_steps.map((step) => (
              <div key={step.id} {...stylex.props(detailStyles.itemBox)}>
                <p {...stylex.props(detailStyles.bodyText)}>
                  <strong>{step.title}</strong>
                </p>
                <p {...stylex.props(detailStyles.mutedText)}>{step.rationale}</p>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Collaboration & Linked Tickets (U9-06, U9-07) */}
      <div {...stylex.props(detailStyles.twoColGrid)}>
        <Card>
          <h2 {...stylex.props(detailStyles.sectionTitle)}>Comments & Status History</h2>
          <div {...stylex.props(detailStyles.listStack)}>
            {detail.comments.map((cmt) => (
              <div key={cmt.id} {...stylex.props(detailStyles.itemBox)}>
                <div {...stylex.props(detailStyles.rowBetween)}>
                  <strong>{cmt.author_name}</strong>
                  <span {...stylex.props(detailStyles.monoText)}>{formatRelativeTime(cmt.created_at)}</span>
                </div>
                <p {...stylex.props(detailStyles.bodyText)}>{renderWithMentions(cmt.body)}</p>
              </div>
            ))}
            <div {...stylex.props(detailStyles.formRow)}>
              <Input
                aria-label="Add a comment"
                placeholder="Add a comment (use @name to mention)..."
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
              />
              <Button variant="primary" disabled={actionBusy || !commentBody.trim()} onClick={() => void handleAddComment()}>
                Post comment
              </Button>
            </div>
            {detail.status_history.length > 0 ? (
              <TechnicalDetails summary={`Status history (${detail.status_history.length})`}>
                {detail.status_history
                  .map((h) => `${h.created_at} ${h.actor_name}: ${h.event_type} ${h.from_status ?? ''} -> ${h.to_status ?? ''}`)
                  .join('\n')}
              </TechnicalDetails>
            ) : null}
          </div>
        </Card>

        <Card>
          <h2 {...stylex.props(detailStyles.sectionTitle)}>Linked tickets</h2>
          {detail.tickets.length === 0 ? (
            <p {...stylex.props(detailStyles.mutedText)}>No ITSM tickets linked yet.</p>
          ) : (
            <div {...stylex.props(detailStyles.listStack)}>
              {detail.tickets.map((tk) => (
                <div key={tk.id} {...stylex.props(detailStyles.itemBox)}>
                  <div {...stylex.props(detailStyles.rowBetween)}>
                    <div {...stylex.props(detailStyles.pillGroup)}>
                      <Badge tone="neutral">{tk.provider}</Badge>
                      <strong>{tk.external_key}</strong>
                      <StatusPill
                        tone={tk.status === 'created' ? 'ok' : 'warn'}
                        label={tk.status}
                      />
                    </div>
                    {tk.status === 'pending_approval' ? (
                      <Button
                        
                        variant="primary"
                        disabled={actionBusy}
                        onClick={() => void handleApproveTicket(tk.id)}
                      >
                        Approve ticket
                      </Button>
                    ) : null}
                  </div>
                  <p {...stylex.props(detailStyles.bodyText)}>{tk.title}</p>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Assign Modal */}
      <Modal
        open={assignOpen}
        onClose={() => setAssignOpen(false)}
        title="Assign problem owner"
        footer={
          <div {...stylex.props(detailStyles.actionGroup)}>
            <Button variant="secondary" onClick={() => setAssignOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={actionBusy || !assignOwner.trim()} onClick={() => void handleAssignSubmit()}>
              Save owner
            </Button>
          </div>
        }
      >
        <div {...stylex.props(detailStyles.formStack)}>
          <Input
            aria-label="Owner name"
            placeholder="e.g. alice@corp.local or oncall-sre"
            value={assignOwner}
            onChange={(e) => setAssignOwner(e.target.value)}
          />
        </div>
      </Modal>

      {/* Mute Modal */}
      <Modal
        open={muteOpen}
        onClose={() => setMuteOpen(false)}
        title="Mute problem notifications"
        footer={
          <div {...stylex.props(detailStyles.actionGroup)}>
            <Button variant="secondary" onClick={() => setMuteOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={actionBusy} onClick={() => void handleMuteSubmit()}>
              Confirm mute
            </Button>
          </div>
        }
      >
        <div {...stylex.props(detailStyles.formStack)}>
          <Input
            aria-label="Duration minutes"
            type="number"
            value={muteMinutes}
            onChange={(e) => setMuteMinutes(e.target.value)}
          />
          <Input
            aria-label="Mute reason"
            placeholder="Maintenance window or known noise"
            value={muteReason}
            onChange={(e) => setMuteReason(e.target.value)}
          />
        </div>
      </Modal>

      {/* Create Ticket Modal (DIFF-02) */}
      <Modal
        open={ticketOpen}
        onClose={() => setTicketOpen(false)}
        title="Create ITSM ticket"
        footer={
          <div {...stylex.props(detailStyles.actionGroup)}>
            <Button variant="secondary" onClick={() => setTicketOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={actionBusy || !ticketTitle.trim()} onClick={() => void handleCreateTicket()}>
              Submit ticket
            </Button>
          </div>
        }
      >
        <div {...stylex.props(detailStyles.formStack)}>
          <Select
            aria-label="ITSM provider"
            value={ticketProvider}
            onChange={(e) => setTicketProvider(e.target.value as TicketProvider)}
          >
            <option value="servicenow">ServiceNow</option>
            <option value="jira">Jira</option>
            <option value="servicedesk_plus">ServiceDesk Plus</option>
          </Select>
          <Input
            aria-label="Ticket title"
            placeholder="Ticket summary"
            value={ticketTitle}
            onChange={(e) => setTicketTitle(e.target.value)}
          />
          <Input
            aria-label="Ticket description"
            placeholder="Additional context for the ticket"
            value={ticketDesc}
            onChange={(e) => setTicketDesc(e.target.value)}
          />
          <label {...stylex.props(detailStyles.checkboxLabel)}>
            <input
              type="checkbox"
              checked={ticketRequiresApproval}
              onChange={(e) => setTicketRequiresApproval(e.target.checked)}
            />
            Requires operator approval before dispatch
          </label>
        </div>
      </Modal>

      <div
        data-testid="mobile-sticky-action-bar"
        {...stylex.props(incidentsStyles.mobileStickyActionBar)}
      >
        <Button
          variant="secondary"
          disabled={actionBusy || incident.status !== 'open'}
          onClick={() => void handleStatusChange('acknowledged')}
          style={{ minHeight: '44px', flex: 1 }}
        >
          Acknowledge
        </Button>
        <Button
          variant="primary"
          disabled={actionBusy || incident.status === 'resolved'}
          onClick={() => void handleStatusChange('resolved')}
          style={{ minHeight: '44px', flex: 1 }}
        >
          Resolve
        </Button>
      </div>
    </div>
  );
}
