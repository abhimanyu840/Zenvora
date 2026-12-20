import { useEffect, useMemo, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Drawer,
  Sparkline,
  StatusPill,
  TechnicalDetails,
  type SparklineTone,
  type StatusPillTone,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import {
  fetchNodeCpuSparkline,
  normalizeTopologyNode,
  severityToHealth,
  type BlastRadiusResponse,
  type CorrelatedIncidentSummary,
  type TopologyEdge,
  type TopologyHealth,
  type TopologyNode,
} from './topologyApi';

export type TopologyDrawerIncident = CorrelatedIncidentSummary & {
  host_id?: string | null;
};

export interface TopologyDrawerProps {
  selectedNode: TopologyNode | null;
  selectedEdge: TopologyEdge | null;
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  incidents: TopologyDrawerIncident[];
  token: string;
  demoMode?: boolean;
  blastRadiusNodeId: string | null;
  blastRadius: BlastRadiusResponse | null;
  blastRadiusLoading?: boolean;
  onClose: () => void;
  onSelectNode: (nodeId: string) => void;
  onToggleBlastRadius: (nodeId: string) => void;
}

const styles = stylex.create({
  content: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceLg,
  },
  badgeRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
  },
  sectionTitle: {
    margin: 0,
    fontSize: '12px',
    fontWeight: 700,
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  metaGrid: {
    display: 'grid',
    gridTemplateColumns: '110px 1fr',
    gap: `${tokens.spaceXs} ${tokens.spaceMd}`,
    margin: 0,
    fontSize: '13px',
  },
  metaTerm: {
    color: tokens.textMuted,
    fontWeight: 500,
  },
  metaValue: {
    margin: 0,
    color: tokens.textPrimary,
    wordBreak: 'break-word',
  },
  tagList: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '6px',
  },
  sparklineBox: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceMd,
    padding: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurface,
  },
  sparklineStat: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
  },
  sparklineValue: {
    fontSize: '16px',
    fontWeight: 700,
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
    color: tokens.textPrimary,
  },
  sparklineCaption: {
    fontSize: '12px',
    color: tokens.textMuted,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  problemLink: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    paddingBlock: '8px',
    paddingInline: '10px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurface,
    color: tokens.textPrimary,
    textDecoration: 'none',
    fontSize: '13px',
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
      borderColor: tokens.borderStrong,
    },
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
    },
  },
  neighborButton: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    width: '100%',
    paddingBlock: '7px',
    paddingInline: '10px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurface,
    color: tokens.textPrimary,
    fontSize: '13px',
    fontFamily: tokens.fontSans,
    textAlign: 'left',
    cursor: 'pointer',
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
      borderColor: tokens.borderStrong,
    },
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
    },
  },
  neighborRel: {
    fontSize: '12px',
    fontFamily: tokens.fontMono,
    color: tokens.textMuted,
    flexShrink: 0,
  },
  emptyText: {
    margin: 0,
    fontSize: '13px',
    color: tokens.textMuted,
  },
  footerActions: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    width: '100%',
  },
  techList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    wordBreak: 'break-all',
  },
});

function healthToStatusPill(health: TopologyHealth): { tone: StatusPillTone; label: string } {
  switch (health) {
    case 'healthy':
      return { tone: 'ok', label: 'Healthy' };
    case 'warning':
      return { tone: 'warn', label: 'Warning' };
    case 'critical':
      return { tone: 'crit', label: 'Critical' };
    case 'unknown':
    default:
      return { tone: 'neutral', label: 'Unknown' };
  }
}

function healthToSparklineTone(health: TopologyHealth): SparklineTone {
  switch (health) {
    case 'healthy':
      return 'ok';
    case 'warning':
      return 'warn';
    case 'critical':
      return 'crit';
    case 'unknown':
    default:
      return 'accent';
  }
}

function severityToBadgeTone(severity: string): 'ok' | 'warn' | 'crit' | 'neutral' {
  const normalized = severity.trim().toLowerCase();
  if (normalized === 'critical') {
    return 'crit';
  }
  if (normalized === 'warning' || normalized === 'warn') {
    return 'warn';
  }
  if (normalized === 'ok' || normalized === 'healthy') {
    return 'ok';
  }
  return 'neutral';
}

function resolveNodeDisplayName(node: TopologyNode | undefined, fallback: string): string {
  if (!node) {
    return fallback;
  }
  return node.name || node.label || node.external_id || fallback;
}

export function TopologyDrawer({
  selectedNode,
  selectedEdge,
  nodes,
  edges,
  incidents,
  token,
  demoMode = false,
  blastRadiusNodeId,
  blastRadius,
  blastRadiusLoading = false,
  onClose,
  onSelectNode,
  onToggleBlastRadius,
}: TopologyDrawerProps) {
  const normalizedNode = useMemo(
    () => (selectedNode ? normalizeTopologyNode(selectedNode) : null),
    [selectedNode],
  );

  const nodeById = useMemo(() => {
    const map = new Map<string, TopologyNode>();
    for (const node of nodes) {
      map.set(node.id, node);
    }
    return map;
  }, [nodes]);

  const isHostLike = useMemo(() => {
    if (!normalizedNode) {
      return false;
    }
    const t = normalizedNode.entity_type.trim().toLowerCase();
    return t === 'host' || t === 'server';
  }, [normalizedNode]);

  const [cpuSeries, setCpuSeries] = useState<number[]>([]);
  const [cpuLoading, setCpuLoading] = useState(false);

  useEffect(() => {
    if (!normalizedNode || !isHostLike || demoMode || !token) {
      setCpuSeries([]);
      setCpuLoading(false);
      return;
    }

    const hostKey = normalizedNode.external_id || normalizedNode.name;
    if (!hostKey) {
      setCpuSeries([]);
      setCpuLoading(false);
      return;
    }

    const controller = new AbortController();
    setCpuLoading(true);

    fetchNodeCpuSparkline(token, hostKey, controller.signal)
      .then((points) => {
        if (!controller.signal.aborted) {
          setCpuSeries(points);
          setCpuLoading(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setCpuSeries([]);
          setCpuLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [normalizedNode, isHostLike, demoMode, token]);

  const matchingProblems = useMemo(() => {
    if (!normalizedNode) {
      return [];
    }
    return incidents.filter((inc) => {
      const status = (inc.status ?? '').trim().toLowerCase();
      if (status === 'resolved' || status === 'closed') {
        return false;
      }
      if (inc.root_cause_entity_id && inc.root_cause_entity_id === normalizedNode.id) {
        return true;
      }
      if (normalizedNode.external_id && inc.host_id && inc.host_id === normalizedNode.external_id) {
        return true;
      }
      return false;
    });
  }, [incidents, normalizedNode]);

  const upstreamNeighbors = useMemo(() => {
    if (!normalizedNode) {
      return [];
    }
    return edges
      .filter((edge) => edge.target === normalizedNode.id)
      .map((edge) => ({
        edgeId: edge.id,
        nodeId: edge.source,
        name: resolveNodeDisplayName(nodeById.get(edge.source), 'Unknown entity'),
        relationshipType: edge.relationship_type,
      }));
  }, [edges, normalizedNode, nodeById]);

  const downstreamNeighbors = useMemo(() => {
    if (!normalizedNode) {
      return [];
    }
    return edges
      .filter((edge) => edge.source === normalizedNode.id)
      .map((edge) => ({
        edgeId: edge.id,
        nodeId: edge.target,
        name: resolveNodeDisplayName(nodeById.get(edge.target), 'Unknown entity'),
        relationshipType: edge.relationship_type,
      }));
  }, [edges, normalizedNode, nodeById]);

  const isBlastRadiusActive =
    Boolean(normalizedNode) && blastRadiusNodeId === normalizedNode?.id && blastRadius !== null;

  const isOpen = Boolean(normalizedNode || selectedEdge);

  const drawerTitle = normalizedNode
    ? normalizedNode.name
    : selectedEdge
      ? selectedEdge.label || selectedEdge.relationship_type
      : '';

  const drawerDescription = normalizedNode
    ? normalizedNode.entity_type
    : selectedEdge
      ? 'Service relationship'
      : undefined;

  const health = normalizedNode
    ? normalizedNode.health ??
      severityToHealth(
        normalizedNode.max_severity ?? normalizedNode.severity,
        normalizedNode.active_incident_count,
      )
    : 'unknown';
  const statusPill = healthToStatusPill(health);

  const latestCpu = cpuSeries.length > 0 ? cpuSeries[cpuSeries.length - 1] : null;
  const tagEntries = normalizedNode ? Object.entries(normalizedNode.tags) : [];

  const serverTarget = normalizedNode
    ? normalizedNode.external_id || normalizedNode.name
    : '';

  const footer = normalizedNode ? (
    <div {...stylex.props(styles.footerActions)}>
      {normalizedNode.entity_type === 'storage_array' ? (
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            window.location.hash = `#/storage/arrays/${encodeURIComponent(normalizedNode.id)}`;
          }}
        >
          Open Storage Array
        </Button>
      ) : (
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            window.location.hash = `#/servers/${encodeURIComponent(serverTarget)}`;
          }}
        >
          Open server page
        </Button>
      )}
      <Button
        type="button"
        variant={isBlastRadiusActive ? 'primary' : 'secondary'}
        disabled={blastRadiusLoading}
        onClick={() => onToggleBlastRadius(normalizedNode.id)}
      >
        {isBlastRadiusActive ? 'Hide blast radius' : 'Show blast radius'}
      </Button>
    </div>
  ) : undefined;

  return (
    <Drawer
      open={isOpen}
      side="right"
      blocking={false}
      onClose={onClose}
      title={drawerTitle}
      description={drawerDescription}
      footer={footer}
    >
      {normalizedNode ? (
        <div {...stylex.props(styles.content)}>
          <div {...stylex.props(styles.badgeRow)}>
            <Badge tone="neutral">{normalizedNode.entity_type}</Badge>
            <StatusPill tone={statusPill.tone} label={statusPill.label} />
            {normalizedNode.possible_duplicate ? (
              <Badge tone="warn">Possible duplicate</Badge>
            ) : null}
          </div>

          <section {...stylex.props(styles.section)}>
            <h4 {...stylex.props(styles.sectionTitle)}>Open problems</h4>
            {matchingProblems.length > 0 ? (
              <ul {...stylex.props(styles.list)}>
                {matchingProblems.map((inc) => (
                  <li key={inc.id}>
                    <a
                      href={`#/problems/${encodeURIComponent(inc.id)}`}
                      {...stylex.props(styles.problemLink)}
                    >
                      <span>{inc.title}</span>
                      <Badge tone={severityToBadgeTone(inc.severity)}>{inc.severity}</Badge>
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p {...stylex.props(styles.emptyText)}>No open problems</p>
            )}
          </section>

          {isHostLike ? (
            <section {...stylex.props(styles.section)}>
              <h4 {...stylex.props(styles.sectionTitle)}>CPU utilization (15m)</h4>
              {!demoMode && cpuLoading ? (
                <p {...stylex.props(styles.emptyText)}>Loading recent metrics…</p>
              ) : !demoMode && cpuSeries.length > 0 ? (
                <div {...stylex.props(styles.sparklineBox)}>
                  <div {...stylex.props(styles.sparklineStat)}>
                    <span {...stylex.props(styles.sparklineValue)}>
                      {latestCpu !== null ? `${latestCpu.toFixed(1)}%` : '—'}
                    </span>
                    <span {...stylex.props(styles.sparklineCaption)}>Last 15 minutes</span>
                  </div>
                  <Sparkline
                    values={cpuSeries}
                    width={160}
                    height={36}
                    tone={healthToSparklineTone(health)}
                    label="15m CPU utilization"
                  />
                </div>
              ) : (
                <p {...stylex.props(styles.emptyText)}>No recent metrics</p>
              )}
            </section>
          ) : null}

          <section {...stylex.props(styles.section)}>
            <h4 {...stylex.props(styles.sectionTitle)}>Metadata</h4>
            <dl {...stylex.props(styles.metaGrid)}>
              <dt {...stylex.props(styles.metaTerm)}>Owner</dt>
              <dd {...stylex.props(styles.metaValue)}>{normalizedNode.owner || '—'}</dd>
              <dt {...stylex.props(styles.metaTerm)}>Environment</dt>
              <dd {...stylex.props(styles.metaValue)}>{normalizedNode.environment || '—'}</dd>
              <dt {...stylex.props(styles.metaTerm)}>Site</dt>
              <dd {...stylex.props(styles.metaValue)}>{normalizedNode.site || '—'}</dd>
            </dl>
            {tagEntries.length > 0 ? (
              <div {...stylex.props(styles.tagList)}>
                {tagEntries.map(([key, value]) => (
                  <Badge key={key} tone="neutral">
                    {key}: {value}
                  </Badge>
                ))}
              </div>
            ) : (
              <p {...stylex.props(styles.emptyText)}>No tags</p>
            )}
          </section>

          <section {...stylex.props(styles.section)}>
            <h4 {...stylex.props(styles.sectionTitle)}>Upstream dependencies</h4>
            {upstreamNeighbors.length > 0 ? (
              <ul {...stylex.props(styles.list)}>
                {upstreamNeighbors.map((neighbor) => (
                  <li key={neighbor.edgeId}>
                    <button
                      type="button"
                      onClick={() => onSelectNode(neighbor.nodeId)}
                      {...stylex.props(styles.neighborButton)}
                    >
                      <span>{neighbor.name}</span>
                      <span {...stylex.props(styles.neighborRel)}>{neighbor.relationshipType}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p {...stylex.props(styles.emptyText)}>None</p>
            )}
          </section>

          <section {...stylex.props(styles.section)}>
            <h4 {...stylex.props(styles.sectionTitle)}>Downstream dependencies</h4>
            {downstreamNeighbors.length > 0 ? (
              <ul {...stylex.props(styles.list)}>
                {downstreamNeighbors.map((neighbor) => (
                  <li key={neighbor.edgeId}>
                    <button
                      type="button"
                      onClick={() => onSelectNode(neighbor.nodeId)}
                      {...stylex.props(styles.neighborButton)}
                    >
                      <span>{neighbor.name}</span>
                      <span {...stylex.props(styles.neighborRel)}>{neighbor.relationshipType}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p {...stylex.props(styles.emptyText)}>None</p>
            )}
          </section>

          {isBlastRadiusActive && blastRadius ? (
            <section {...stylex.props(styles.section)}>
              <h4 {...stylex.props(styles.sectionTitle)}>Affected business services</h4>
              {blastRadius.affected_services.length > 0 ? (
                <ul {...stylex.props(styles.list)}>
                  {blastRadius.affected_services.map((svc) => (
                    <li key={svc.id}>
                      <button
                        type="button"
                        onClick={() => onSelectNode(svc.id)}
                        {...stylex.props(styles.neighborButton)}
                      >
                        <span>{svc.name}</span>
                        <span {...stylex.props(styles.neighborRel)}>{svc.entity_type}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p {...stylex.props(styles.emptyText)}>No affected business services</p>
              )}
            </section>
          ) : null}

          <TechnicalDetails>
            <div {...stylex.props(styles.techList)}>
              <div>entity_id: {normalizedNode.id}</div>
              {normalizedNode.external_id ? (
                <div>external_id: {normalizedNode.external_id}</div>
              ) : null}
              {normalizedNode.duplicate_count > 0 ? (
                <div>duplicate_candidates: {normalizedNode.duplicate_count}</div>
              ) : null}
            </div>
          </TechnicalDetails>
        </div>
      ) : selectedEdge ? (
        <div {...stylex.props(styles.content)}>
          <div {...stylex.props(styles.badgeRow)}>
            <Badge tone="neutral">{selectedEdge.relationship_type}</Badge>
          </div>

          <section {...stylex.props(styles.section)}>
            <h4 {...stylex.props(styles.sectionTitle)}>Connected entities</h4>
            <dl {...stylex.props(styles.metaGrid)}>
              <dt {...stylex.props(styles.metaTerm)}>Relationship</dt>
              <dd {...stylex.props(styles.metaValue)}>{selectedEdge.relationship_type}</dd>
              <dt {...stylex.props(styles.metaTerm)}>Source</dt>
              <dd {...stylex.props(styles.metaValue)}>
                <button
                  type="button"
                  onClick={() => onSelectNode(selectedEdge.source)}
                  {...stylex.props(styles.neighborButton)}
                >
                  <span>
                    {resolveNodeDisplayName(nodeById.get(selectedEdge.source), 'Unknown entity')}
                  </span>
                </button>
              </dd>
              <dt {...stylex.props(styles.metaTerm)}>Target</dt>
              <dd {...stylex.props(styles.metaValue)}>
                <button
                  type="button"
                  onClick={() => onSelectNode(selectedEdge.target)}
                  {...stylex.props(styles.neighborButton)}
                >
                  <span>
                    {resolveNodeDisplayName(nodeById.get(selectedEdge.target), 'Unknown entity')}
                  </span>
                </button>
              </dd>
            </dl>
          </section>

          <TechnicalDetails>
            <div {...stylex.props(styles.techList)}>
              <div>edge_id: {selectedEdge.id}</div>
              <div>source_id: {selectedEdge.source}</div>
              <div>target_id: {selectedEdge.target}</div>
            </div>
          </TechnicalDetails>
        </div>
      ) : null}
    </Drawer>
  );
}
