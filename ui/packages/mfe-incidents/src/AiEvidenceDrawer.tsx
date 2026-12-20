import { useEffect, useMemo, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Button,
  Card,
  CardListSkeleton,
  Drawer,
  EmptyState,
  StatusPill,
  TechnicalDetails,
} from '@zenvora/design-system';
import { useAppSelector, useI18n } from '@zenvora/shell';
import type { Incident } from './incidentsApi';
import {
  fetchIncidentRca,
  runIncidentRca,
  type RcaResultDto,
} from './rcaApi';
import { incidentsStyles } from './incidents.stylex';

export interface AiEvidenceDrawerProps {
  incident: Incident;
  token: string;
  onClose: () => void;
}

function buildDemoRca(incident: Incident): RcaResultDto {
  const host = incident.host_id ?? 'prod-core-00001';
  return {
    incident_id: incident.id,
    root_cause_entity_id: 'pg-primary-01',
    llm_provider: 'deterministic-template (air-gapped)',
    llm_summary: `pg-primary-01 connection pool exhaustion is the likely upstream cause for "${incident.title}" on ${host}. Evidence [ev-topo-1] and [ev-metric-2] show upstream database saturation.`,
    cited_evidence_ids: ['ev-topo-1', 'ev-metric-2'],
    evidence_ids: ['ev-topo-1', 'ev-metric-2'],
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
        evidence_ids: ['ev-topo-1', 'ev-metric-2'],
      },
    ],
    evidence_items: [
      {
        evidence_id: 'ev-topo-1',
        kind: 'topology',
        entity_id: 'pg-primary-01',
        summary: `Upstream dependency edge ${host} -> checkout-api -> pg-primary-01 (1-hop critical path).`,
        score_contribution: 0.52,
      },
      {
        evidence_id: 'ev-metric-2',
        kind: 'metric',
        entity_id: 'pg-primary-01',
        summary: 'pg.connections.active z-score=4.82 sustained above 98% pool saturation.',
        score_contribution: 0.42,
      },
    ],
  };
}

export function AiEvidenceDrawer({ incident, token, onClose }: AiEvidenceDrawerProps) {
  const { t } = useI18n();
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const [rca, setRca] = useState<RcaResultDto | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [running, setRunning] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedEvidenceId, setSelectedEvidenceId] = useState<string | null>(null);
  const epochRef = useRef(0);

  useEffect(() => {
    if (dataMode === 'demo') {
      epochRef.current += 1;
      setRca(buildDemoRca(incident));
      setLoading(false);
      setError(null);
      setSelectedEvidenceId(null);
      return;
    }

    epochRef.current += 1;
    const currentEpoch = epochRef.current;
    const controller = new AbortController();

    async function load() {
      setLoading(true);
      setError(null);
      setSelectedEvidenceId(null);
      try {
        const result = await fetchIncidentRca(incident.id, token, controller.signal);
        if (!controller.signal.aborted && currentEpoch === epochRef.current) {
          setRca(result);
        }
      } catch (err) {
        if (!controller.signal.aborted && currentEpoch === epochRef.current) {
          setError(err instanceof Error ? err.message : 'Failed to load AI RCA evidence');
        }
      } finally {
        if (!controller.signal.aborted && currentEpoch === epochRef.current) {
          setLoading(false);
        }
      }
    }

    void load();
    return () => {
      controller.abort();
    };
  }, [dataMode, incident, token]);

  const handleRunRca = async () => {
    if (dataMode === 'demo') {
      setRca(buildDemoRca(incident));
      return;
    }

    setRunning(true);
    setError(null);
    try {
      const result = await runIncidentRca(incident.id, token);
      setRca(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to execute RCA analysis');
    } finally {
      setRunning(false);
    }
  };

  const citedIds = useMemo(() => {
    if (!rca) {
      return [];
    }
    if (rca.cited_evidence_ids && rca.cited_evidence_ids.length > 0) {
      return rca.cited_evidence_ids;
    }
    return rca.evidence_ids;
  }, [rca]);

  return (
    <Drawer
      open={Boolean(incident)}
      onClose={onClose}
      title="AI Root Cause Evidence"
      description={`${incident.title} · ${incident.id}`}
      side="right"
      footer={
        <div {...stylex.props(incidentsStyles.actions)}>
          <Button
            type="button"
            variant="primary"
            disabled={running}
            onClick={() => void handleRunRca()}
          >
            {running ? 'Running RCA...' : 'Run RCA'}
          </Button>
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        </div>
      }
    >
      <div {...stylex.props(incidentsStyles.drawerBodyStack)}>
        {error && (
          <div role="alert" {...stylex.props(incidentsStyles.errorBanner)}>
            {error}
          </div>
        )}

        {loading ? (
          <CardListSkeleton cards={3} label="Loading AI root cause evidence" />
        ) : !rca ? (
          <Card>
            <EmptyState message="No RCA evidence recorded yet. Click Run RCA to analyze upstream topology and metrics." />
          </Card>
        ) : (
          <>
            <Card>
              <div {...stylex.props(incidentsStyles.candidateCard)}>
                <div {...stylex.props(incidentsStyles.cardRow)}>
                  <h3 {...stylex.props(incidentsStyles.sectionHeading)}>
                    {t('common.likelyCause')}
                  </h3>
                </div>
                <p {...stylex.props(incidentsStyles.summaryText)}>
                  {rca.llm_summary ?? 'No summary generated; review supporting evidence below.'}
                </p>
                {citedIds.length > 0 && (
                  <div
                    role="group"
                    aria-label="Cited evidence badges"
                    {...stylex.props(incidentsStyles.badgeWrap)}
                  >
                    {citedIds.map((evId) => {
                      const active = selectedEvidenceId === evId;
                      return (
                        <button
                          key={evId}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setSelectedEvidenceId(active ? null : evId)}
                          {...stylex.props(
                            incidentsStyles.evidenceBtn,
                            active && incidentsStyles.evidenceBtnActive,
                          )}
                        >
                          [{evId}]
                        </button>
                      );
                    })}
                  </div>
                )}
                <TechnicalDetails
                  summary={t('common.showTechnicalDetails')}
                  hideSummary={t('common.hideTechnicalDetails')}
                >
                  <div>
                    Engine: Deterministic BFS + z-score correlation · Provider:{' '}
                    {rca.llm_provider ?? 'deterministic'}
                  </div>
                </TechnicalDetails>
              </div>
            </Card>

            <h3 {...stylex.props(incidentsStyles.sectionHeading)}>
              {t('common.howWeKnow')} ({rca.candidates.length})
            </h3>
            {rca.candidates.length === 0 ? (
              <Card>
                <EmptyState message="No upstream root-cause candidates identified." />
              </Card>
            ) : (
              rca.candidates.map((cand, index) => (
                <Card key={cand.entity_id}>
                  <div {...stylex.props(incidentsStyles.candidateCard)}>
                    <div {...stylex.props(incidentsStyles.cardRow)}>
                      <strong {...stylex.props(incidentsStyles.incTitle)}>
                        #{index + 1} {cand.entity_name} ({cand.entity_type})
                      </strong>
                      <div {...stylex.props(incidentsStyles.actions)}>
                        <StatusPill
                          tone={index === 0 ? 'crit' : 'warn'}
                          label={`score ${cand.score.toFixed(2)}`}
                        />
                        {cand.change_correlated && (
                          <StatusPill tone="warn" label="change correlated" />
                        )}
                      </div>
                    </div>
                    <p {...stylex.props(incidentsStyles.topoPath)}>
                      Path ({cand.topology_hop} hop): {cand.topology_path.join(' -> ')}
                    </p>
                    <TechnicalDetails
                      summary={t('common.showTechnicalDetails')}
                      hideSummary={t('common.hideTechnicalDetails')}
                    >
                      <div>
                        z-score: {cand.z_score.toFixed(2)} · EWMA: {cand.ewma_score.toFixed(2)}
                      </div>
                    </TechnicalDetails>
                    <div {...stylex.props(incidentsStyles.badgeWrap)}>
                      {cand.evidence_ids.map((evId) => {
                        const active = selectedEvidenceId === evId;
                        return (
                          <button
                            key={evId}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setSelectedEvidenceId(active ? null : evId)}
                            {...stylex.props(
                              incidentsStyles.evidenceBtn,
                              active && incidentsStyles.evidenceBtnActive,
                            )}
                          >
                            [{evId}]
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </Card>
              ))
            )}

            {rca.evidence_items && rca.evidence_items.length > 0 && (
              <>
                <h3 {...stylex.props(incidentsStyles.sectionHeading)}>
                  Verifiable Evidence Items ({rca.evidence_items.length})
                </h3>
                {rca.evidence_items.map((item) => {
                  const highlighted = selectedEvidenceId === item.evidence_id;
                  return (
                    <div
                      key={item.evidence_id}
                      data-evidence-id={item.evidence_id}
                      data-highlighted={highlighted ? 'true' : 'false'}
                      {...stylex.props(
                        incidentsStyles.evidenceItemBox,
                        highlighted && incidentsStyles.evidenceItemHighlighted,
                      )}
                    >
                      <div {...stylex.props(incidentsStyles.cardRow)}>
                        <StatusPill tone="neutral" label={item.kind} />
                        <span {...stylex.props(incidentsStyles.candidateMeta)}>
                          [{item.evidence_id}] · +{item.score_contribution.toFixed(2)}
                        </span>
                      </div>
                      <p {...stylex.props(incidentsStyles.summaryText)}>{item.summary}</p>
                    </div>
                  );
                })}
              </>
            )}
          </>
        )}
      </div>
    </Drawer>
  );
}
