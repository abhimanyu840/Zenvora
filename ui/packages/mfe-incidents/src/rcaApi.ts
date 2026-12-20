import { ApiError, apiFetch } from '@zenvora/shell';

export interface RcaEvidenceItem {
  evidence_id: string;
  kind: 'topology' | 'metric' | 'change' | 'alert';
  entity_id: string;
  summary: string;
  score_contribution: number;
  metadata?: Record<string, unknown>;
}

export interface RcaCandidate {
  entity_id: string;
  entity_name: string;
  entity_type: string;
  score: number;
  topology_hop: number;
  topology_path: string[];
  z_score: number;
  ewma_score: number;
  change_correlated: boolean;
  evidence_ids: string[];
}

export interface RcaResultDto {
  incident_id: string;
  tenant_id?: string;
  root_cause_entity_id?: string | null;
  candidates: RcaCandidate[];
  evidence_items?: RcaEvidenceItem[];
  evidence_ids: string[];
  llm_summary?: string | null;
  llm_provider?: string | null;
  cited_evidence_ids?: string[];
  created_at?: string;
}

export interface RcaFeedbackPayload {
  rca_result_id?: string;
  evidence_id?: string;
  verdict: 'wrong' | 'helpful';
  reason?: string;
}

export interface RcaFeedbackResponse {
  id: string;
  incident_id: string;
  rca_result_id?: string | null;
  evidence_id?: string;
  verdict: 'wrong' | 'helpful';
  reason?: string;
  created_at: string;
}

export async function fetchIncidentRca(
  incidentId: string,
  token: string,
  signal?: AbortSignal,
): Promise<RcaResultDto | null> {
  try {
    return await apiFetch<RcaResultDto>(
      `/api/v1/incidents/${encodeURIComponent(incidentId)}/rca`,
      token,
      {
        method: 'GET',
        signal,
      },
    );
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      return null;
    }
    throw err;
  }
}

export async function runIncidentRca(
  incidentId: string,
  token: string,
): Promise<RcaResultDto> {
  return apiFetch<RcaResultDto>(
    `/api/v1/incidents/${encodeURIComponent(incidentId)}/rca`,
    token,
    {
      method: 'POST',
    },
  );
}

export async function submitRcaFeedback(
  incidentId: string,
  payload: RcaFeedbackPayload,
  token: string,
): Promise<RcaFeedbackResponse> {
  return apiFetch<RcaFeedbackResponse>(
    `/api/v1/incidents/${encodeURIComponent(incidentId)}/rca/feedback`,
    token,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}
