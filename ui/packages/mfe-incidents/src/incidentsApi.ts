import { apiFetch } from '@zenvora/shell';
import type { RcaResultDto } from './rcaApi';

export type IncidentStatus = 'open' | 'acknowledged' | 'resolved';
export type IncidentSeverity = 'info' | 'warning' | 'critical';

export interface Incident {
  id: string;
  title: string;
  severity: IncidentSeverity;
  status: IncidentStatus;
  host_id?: string;
  created_at: string;
  summary?: string | null;
  rule_id?: string | null;
  resolved_at?: string | null;
  owner?: string;
  muted_until?: string | null;
  mute_reason?: string;
  is_simulated?: boolean;
  affected_count?: number;
  alerts_grouped?: number;
}

export interface IncidentsSummary {
  open: number;
  critical: number;
  acknowledged: number;
  resolved_24h: number;
  mttr_seconds: number | null;
  alerts_grouped_total: number;
  problems_total: number;
  noise_reduction_pct: number;
  sandbox_mode: boolean;
}

export interface IncidentAlertDto {
  id: string;
  rule_id?: string | null;
  entity_id?: string | null;
  host_id?: string;
  metric_name?: string;
  value?: number | null;
  threshold?: number | null;
  severity?: IncidentSeverity;
  hop_distance?: number;
  correlation_reason?: string;
  fired_at?: string | null;
  created_at?: string | null;
}

export interface AffectedEntityDto {
  entity_id?: string | null;
  host_id: string;
  metric_name?: string;
  severity: IncidentSeverity | string;
}

export interface TimelineEventDto {
  timestamp: string;
  kind: 'alert' | 'status_change' | 'change' | string;
  title: string;
  detail?: Record<string, unknown>;
}

export interface SimilarProblemDto {
  id: string;
  title: string;
  severity: IncidentSeverity | string;
  resolved_at?: string | null;
  created_at?: string | null;
  similarity?: number | null;
}

export interface SuggestedNextStepDto {
  id: string;
  title: string;
  rationale: string;
  auto_executable: boolean;
}

export interface IncidentCommentDto {
  id: string;
  author_id?: string | null;
  author_name: string;
  body: string;
  mentions: string[];
  created_at: string;
}

export interface StatusHistoryDto {
  id: string;
  event_type: string;
  from_status?: string | null;
  to_status?: string | null;
  actor_id?: string | null;
  actor_name: string;
  detail?: Record<string, unknown>;
  created_at: string;
}

export type TicketProvider = 'servicenow' | 'jira' | 'servicedesk_plus';

export interface IncidentTicketDto {
  id: string;
  provider: TicketProvider | string;
  external_key: string;
  external_url: string;
  title: string;
  description?: string;
  status: 'pending_approval' | 'created' | string;
  requires_approval: boolean;
  approved_by?: string | null;
  approved_at?: string | null;
  created_at: string;
}

export interface IncidentDetailDto {
  incident: Incident;
  alerts: IncidentAlertDto[];
  affected_entities: AffectedEntityDto[];
  timeline: TimelineEventDto[];
  similar_problems: SimilarProblemDto[];
  suggested_next_steps: SuggestedNextStepDto[];
  comments: IncidentCommentDto[];
  status_history: StatusHistoryDto[];
  tickets: IncidentTicketDto[];
  rca: RcaResultDto | null;
}

export interface SavedProblemView {
  id: string;
  name: string;
  statusFilter: 'all' | IncidentStatus;
  severityFilter: 'all' | IncidentSeverity;
  ownerFilter: string;
  searchQuery: string;
}

export interface FetchIncidentsResult {
  incidents: Incident[];
  summary?: IncidentsSummary;
}

interface IncidentsResponse {
  incidents?: Incident[];
  summary?: IncidentsSummary;
}

export async function fetchIncidents(
  token: string,
  signal?: AbortSignal,
): Promise<FetchIncidentsResult> {
  const payload = await apiFetch<IncidentsResponse | Incident[]>('/api/v1/incidents', token, {
    method: 'GET',
    signal,
  });
  if (Array.isArray(payload)) {
    return { incidents: payload };
  }
  return {
    incidents: Array.isArray(payload.incidents) ? payload.incidents : [],
    summary: payload.summary,
  };
}

export async function updateIncidentStatus(
  id: string,
  status: IncidentStatus,
  token: string,
): Promise<Incident> {
  return apiFetch<Incident>(`/api/v1/incidents/${encodeURIComponent(id)}`, token, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
}

export async function fetchIncidentDetail(
  id: string,
  token: string,
  signal?: AbortSignal,
): Promise<IncidentDetailDto> {
  return apiFetch<IncidentDetailDto>(`/api/v1/incidents/${encodeURIComponent(id)}`, token, {
    method: 'GET',
    signal,
  });
}

export async function bulkAcknowledgeIncidents(
  incidentIds: string[],
  token: string,
): Promise<{ acknowledged_ids: string[]; count: number }> {
  return apiFetch<{ acknowledged_ids: string[]; count: number }>(
    '/api/v1/incidents/bulk-acknowledge',
    token,
    {
      method: 'POST',
      body: JSON.stringify({ incident_ids: incidentIds }),
    },
  );
}

export async function muteIncident(
  id: string,
  durationMinutes: number,
  reason: string,
  token: string,
): Promise<Incident> {
  return apiFetch<Incident>(`/api/v1/incidents/${encodeURIComponent(id)}/mute`, token, {
    method: 'POST',
    body: JSON.stringify({ duration_minutes: durationMinutes, reason }),
  });
}

export async function assignIncident(
  id: string,
  owner: string,
  token: string,
): Promise<Incident> {
  return apiFetch<Incident>(`/api/v1/incidents/${encodeURIComponent(id)}/assign`, token, {
    method: 'PATCH',
    body: JSON.stringify({ owner }),
  });
}

export async function addIncidentComment(
  id: string,
  body: string,
  token: string,
): Promise<IncidentCommentDto> {
  return apiFetch<IncidentCommentDto>(
    `/api/v1/incidents/${encodeURIComponent(id)}/comments`,
    token,
    {
      method: 'POST',
      body: JSON.stringify({ body }),
    },
  );
}

export async function createIncidentTicket(
  id: string,
  payload: {
    provider: TicketProvider;
    title: string;
    description?: string;
    requires_approval?: boolean;
  },
  token: string,
): Promise<IncidentTicketDto> {
  return apiFetch<IncidentTicketDto>(
    `/api/v1/incidents/${encodeURIComponent(id)}/tickets`,
    token,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function approveIncidentTicket(
  id: string,
  ticketId: string,
  token: string,
): Promise<IncidentTicketDto> {
  return apiFetch<IncidentTicketDto>(
    `/api/v1/incidents/${encodeURIComponent(id)}/tickets/${encodeURIComponent(ticketId)}/approve`,
    token,
    {
      method: 'POST',
    },
  );
}

export async function simulateProblem(
  token: string,
): Promise<{ incident: Incident; alerts_count: number }> {
  return apiFetch<{ incident: Incident; alerts_count: number }>(
    '/api/v1/incidents/simulate',
    token,
    {
      method: 'POST',
    },
  );
}
