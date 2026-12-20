import { useEffect, useMemo, useRef, useState } from 'react';
import cytoscape, { type Core, type StylesheetJson } from 'cytoscape';
import * as stylex from '@stylexjs/stylex';
import type { ResolvedTheme } from '@zenvora/shell';
import type { BlastRadiusResponse, TopologyEdge, TopologyNode } from './topologyApi';
import type { TopologyGroupBy, TopologyLayoutName } from './topologySlice';
import { getEntityIconDataUri, type EntityIconCategory } from './topologyIcons';
import {
  buildGroupedElements,
  computeBlastRadiusLocal,
  computeCauseToImpactPath,
  computeNodeImportanceSize,
  resolveNodeHealth,
} from './topologyGraphUtils';
import { topologyStyles } from './topology.stylex';

const EMPTY_GROUPS: string[] = [];

export interface TopologyGraphProps {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  layoutName: TopologyLayoutName;
  theme: ResolvedTheme;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  onSelectEdge: (edgeId: string) => void;
  groupBy?: TopologyGroupBy;
  expandedGroupIds?: string[];
  onToggleGroup?: (groupId: string) => void;
  blastRadiusNodeId?: string | null;
  blastRadius?: BlastRadiusResponse | null;
  rootCauseNodeId?: string | null;
  impactedNodeIds?: string[];
  showProblemPath?: boolean;
}

const HEALTH_COLORS: Record<
  'healthy' | 'warning' | 'critical' | 'unknown',
  { dark: string; light: string; label: string }
> = {
  healthy: { dark: '#10b981', light: '#059669', label: 'Healthy' },
  warning: { dark: '#f59e0b', light: '#d97706', label: 'Warning' },
  critical: { dark: '#ef4444', light: '#dc2626', label: 'Critical' },
  unknown: { dark: '#64748b', light: '#94a3b8', label: 'Unknown' },
};

const LEGEND_ENTITY_TYPES: Array<{ type: EntityIconCategory; label: string }> = [
  { type: 'server', label: 'Server' },
  { type: 'database', label: 'Database' },
  { type: 'service', label: 'Service' },
  { type: 'switch', label: 'Switch' },
  { type: 'container', label: 'Container' },
];

function buildLayoutOptions(layoutName: TopologyLayoutName): cytoscape.LayoutOptions {
  if (layoutName === 'breadthfirst') {
    return {
      name: 'breadthfirst',
      animate: false,
      fit: true,
      padding: 56,
      directed: true,
      spacingFactor: 1.45,
      nodeDimensionsIncludeLabels: true,
    } as cytoscape.LayoutOptions;
  }
  if (layoutName === 'concentric') {
    return {
      name: 'concentric',
      animate: false,
      fit: true,
      padding: 56,
      avoidOverlap: true,
      minNodeSpacing: 64,
      spacingFactor: 1.25,
      nodeDimensionsIncludeLabels: true,
    } as cytoscape.LayoutOptions;
  }
  return {
    name: 'cose',
    animate: false,
    fit: true,
    padding: 56,
    nodeDimensionsIncludeLabels: true,
    idealEdgeLength: () => 110,
    nodeRepulsion: () => 16000,
    nodeOverlap: 32,
    componentSpacing: 90,
    edgeElasticity: () => 100,
    gravity: 0.25,
    numIter: 600,
  } as cytoscape.LayoutOptions;
}

export function buildCytoscapeStyle(theme: ResolvedTheme): StylesheetJson {
  const isDark = theme === 'dark';
  const textColor = isDark ? '#F3F5F7' : '#0f172a';
  const textBg = isDark ? '#050505' : '#ffffff';
  const edgeColor = isDark ? '#52525B' : '#94a3b8';
  const edgeLabelColor = isDark ? '#B8C0CC' : '#334155';
  const defaultNodeBg = isDark ? '#14B8A6' : '#0284c7';
  const borderSelected = isDark ? '#F3F5F7' : '#0f172a';
  const borderDefault = isDark ? '#0A0A0A' : '#ffffff';
  const problemColor = isDark ? '#f43f5e' : '#e11d48';
  const upstreamColor = isDark ? '#38bdf8' : '#0284c7';
  const downstreamColor = isDark ? '#fb923c' : '#ea580c';

  return [
    {
      selector: 'node',
      style: {
        color: textColor,
        'background-color': defaultNodeBg,
        'background-image': 'data(icon)',
        'background-fit': 'none',
        'background-width': '58%',
        'background-height': '58%',
        'background-position-x': '50%',
        'background-position-y': '50%',
        'background-clip': 'node',
        'border-color': borderDefault,
        'border-width': 2,
        'font-family': '"Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif',
        'font-size': 11,
        'font-weight': 500,
        'text-valign': 'bottom',
        'text-halign': 'center',
        'text-margin-y': 7,
        'text-max-width': '136px',
        'text-wrap': 'ellipsis',
        'text-background-color': textBg,
        'text-background-opacity': 0.9,
        'text-background-padding': '3px',
        'text-background-shape': 'roundrectangle',
        width: 'data(size)',
        height: 'data(size)',
      },
    },
    {
      selector: 'node[label]',
      style: {
        label: 'data(label)',
      },
    },
    {
      selector: 'node.zoom-compact',
      style: {
        label: '',
      },
    },
    {
      selector: 'node[health = "healthy"]',
      style: {
        'background-color': HEALTH_COLORS.healthy[isDark ? 'dark' : 'light'],
      },
    },
    {
      selector: 'node[health = "warning"]',
      style: {
        'background-color': HEALTH_COLORS.warning[isDark ? 'dark' : 'light'],
      },
    },
    {
      selector: 'node[health = "critical"]',
      style: {
        'background-color': HEALTH_COLORS.critical[isDark ? 'dark' : 'light'],
      },
    },
    {
      selector: 'node[health = "unknown"]',
      style: {
        'background-color': HEALTH_COLORS.unknown[isDark ? 'dark' : 'light'],
      },
    },
    {
      selector: 'node.group-node',
      style: {
        shape: 'round-rectangle',
        'border-style': 'dashed',
        'border-width': 2,
        'background-opacity': 0.9,
      },
    },
    {
      selector: 'node.dimmed',
      style: {
        opacity: 0.18,
      },
    },
    {
      selector: 'node.blast-upstream',
      style: {
        'border-width': 3,
        'border-color': upstreamColor,
        opacity: 1,
      },
    },
    {
      selector: 'node.blast-downstream',
      style: {
        'border-width': 3,
        'border-color': downstreamColor,
        opacity: 1,
      },
    },
    {
      selector: 'node.blast-root',
      style: {
        'border-width': 4,
        'border-color': borderSelected,
        opacity: 1,
      },
    },
    {
      selector: 'node.problem-node',
      style: {
        'border-width': 4,
        'border-color': problemColor,
        opacity: 1,
      },
    },
    {
      selector: 'node:selected',
      style: {
        'border-width': 3,
        'border-color': borderSelected,
        opacity: 1,
      },
    },
    {
      selector:
        'node:selected, node.hovered, node.blast-root, node.blast-upstream, node.blast-downstream, node.problem-node, node.problem-path',
      style: {
        label: 'data(label)',
      },
    },
    {
      selector: 'edge',
      style: {
        width: 1.5,
        'line-color': edgeColor,
        'target-arrow-color': edgeColor,
        'target-arrow-shape': 'triangle',
        'arrow-scale': 0.85,
        'curve-style': 'bezier',
        'font-family': '"Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif',
        'font-size': 9,
        color: edgeLabelColor,
        'text-rotation': 'autorotate',
        'text-background-color': textBg,
        'text-background-opacity': 0.9,
        'text-background-padding': '2px',
        'text-background-shape': 'roundrectangle',
        label: '',
      },
    },
    {
      selector: 'edge.dimmed',
      style: {
        opacity: 0.18,
      },
    },
    {
      selector: 'edge.blast-edge',
      style: {
        width: 3,
        'line-color': upstreamColor,
        'target-arrow-color': upstreamColor,
        opacity: 1,
      },
    },
    {
      selector: 'edge.problem-path',
      style: {
        width: 4,
        'line-color': problemColor,
        'target-arrow-color': problemColor,
        opacity: 1,
      },
    },
    {
      selector: 'edge:selected, edge.hovered',
      style: {
        width: 3,
        'line-color': defaultNodeBg,
        'target-arrow-color': defaultNodeBg,
        label: 'data(label)',
        opacity: 1,
      },
    },
  ];
}

export function TopologyGraph({
  nodes,
  edges,
  layoutName,
  theme,
  selectedNodeId,
  onSelectNode,
  onSelectEdge,
  groupBy = 'none',
  expandedGroupIds = EMPTY_GROUPS,
  onToggleGroup,
  blastRadiusNodeId = null,
  blastRadius = null,
  rootCauseNodeId = null,
  impactedNodeIds = EMPTY_GROUPS,
  showProblemPath = false,
}: TopologyGraphProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cyRef = useRef<Core | null>(null);
  const onSelectNodeRef = useRef(onSelectNode);
  const onSelectEdgeRef = useRef(onSelectEdge);
  const onToggleGroupRef = useRef(onToggleGroup);
  const [zoomPercent, setZoomPercent] = useState(100);

  onSelectNodeRef.current = onSelectNode;
  onSelectEdgeRef.current = onSelectEdge;
  onToggleGroupRef.current = onToggleGroup;

  const grouped = useMemo(
    () => buildGroupedElements(nodes, edges, groupBy, expandedGroupIds),
    [nodes, edges, groupBy, expandedGroupIds],
  );

  const degrees = useMemo(() => {
    const counts = new Map<string, number>();
    for (const edge of grouped.edges) {
      counts.set(edge.source, (counts.get(edge.source) ?? 0) + 1);
      counts.set(edge.target, (counts.get(edge.target) ?? 0) + 1);
    }
    return counts;
  }, [grouped.edges]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }

    const elements = [
      ...grouped.nodes.map((node) => {
        const health = resolveNodeHealth(node);
        const degree = degrees.get(node.id) ?? 0;
        const size = node.isGroup ? 44 : computeNodeImportanceSize(node, degree);
        return {
          data: {
            id: node.id,
            label: node.name || node.label || node.id,
            entity_type: node.entity_type,
            health,
            severity: node.severity ?? health,
            size,
            icon: getEntityIconDataUri(node.entity_type, theme),
            isGroup: Boolean(node.isGroup),
          },
          classes: node.isGroup ? 'group-node' : undefined,
        };
      }),
      ...grouped.edges.map((edge) => ({
        data: {
          id: edge.id,
          source: edge.source,
          target: edge.target,
          label: edge.label ?? edge.relationship_type,
        },
      })),
    ];

    const cy = cytoscape({
      container: el,
      elements,
      style: buildCytoscapeStyle(theme),
      minZoom: 0.2,
      maxZoom: 2.0,
      layout: buildLayoutOptions(layoutName),
    });

    if (typeof cy.zoom === 'function' && cy.zoom() > 1.25) {
      cy.zoom(1.1);
      if (typeof cy.center === 'function') {
        cy.center();
      }
    }

    cyRef.current = cy;

    const syncZoomState = () => {
      if (typeof cy.zoom !== 'function') {
        return;
      }
      const zoom = cy.zoom();
      setZoomPercent(Math.round(zoom * 100));
      if (typeof cy.nodes === 'function') {
        const allNodes = cy.nodes();
        if (zoom < 0.65) {
          allNodes.addClass('zoom-compact');
        } else {
          allNodes.removeClass('zoom-compact');
        }
      }
    };

    syncZoomState();
    cy.on('zoom', '*', syncZoomState);

    cy.on('tap', 'node', (evt) => {
      const target = evt.target as { id: () => string; hasClass?: (cls: string) => boolean };
      const id = target.id();
      if (typeof target.hasClass === 'function' && target.hasClass('group-node')) {
        onToggleGroupRef.current?.(id);
        return;
      }
      onSelectNodeRef.current(id);
    });

    cy.on('tap', 'edge', (evt) => {
      onSelectEdgeRef.current(evt.target.id());
    });

    cy.on('mouseover', 'node, edge', (evt) => {
      const target = evt.target as { addClass?: (cls: string) => void };
      target.addClass?.('hovered');
    });

    cy.on('mouseout', 'node, edge', (evt) => {
      const target = evt.target as { removeClass?: (cls: string) => void };
      target.removeClass?.('hovered');
    });

    if (selectedNodeId) {
      cy.getElementById(selectedNodeId).select();
    }

    return () => {
      cy.destroy();
      cyRef.current = null;
    };
  }, [grouped, degrees, layoutName, selectedNodeId]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) {
      return;
    }
    cy.style().fromJson(buildCytoscapeStyle(theme)).update();
    if (typeof cy.nodes === 'function') {
      cy.nodes().forEach((n) => {
        const entityType = String(n.data('entity_type') ?? 'server');
        n.data('icon', getEntityIconDataUri(entityType, theme));
      });
    }
  }, [theme]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy || typeof cy.elements !== 'function' || typeof cy.batch !== 'function') {
      return;
    }

    const activeBlastRoot = blastRadiusNodeId;
    const localBlast = activeBlastRoot
      ? computeBlastRadiusLocal(grouped.nodes, grouped.edges, activeBlastRoot)
      : null;

    const upstreamSet = new Set<string>(
      blastRadius ? blastRadius.upstream_ids : localBlast ? Array.from(localBlast.upstreamIds) : [],
    );
    const downstreamSet = new Set<string>(
      blastRadius
        ? blastRadius.downstream_ids
        : localBlast
          ? Array.from(localBlast.downstreamIds)
          : [],
    );
    const blastEdgeSet = localBlast ? localBlast.edgeIds : new Set<string>();

    const problemResult =
      showProblemPath && rootCauseNodeId
        ? computeCauseToImpactPath(grouped.edges, rootCauseNodeId, impactedNodeIds)
        : { nodeIds: new Set<string>(), edgeIds: new Set<string>() };

    const hasHighlight =
      Boolean(activeBlastRoot) || (showProblemPath && problemResult.nodeIds.size > 0);

    cy.batch(() => {
      cy.elements().removeClass(
        'dimmed blast-root blast-upstream blast-downstream blast-edge problem-node problem-path',
      );

      if (!hasHighlight) {
        return;
      }

      cy.nodes().forEach((n) => {
        const id = n.id();
        const isBlastRoot = activeBlastRoot === id;
        const isUpstream = upstreamSet.has(id);
        const isDownstream = downstreamSet.has(id);
        const isProblem = problemResult.nodeIds.has(id);

        if (isBlastRoot) {
          n.addClass('blast-root');
        } else if (isUpstream) {
          n.addClass('blast-upstream');
        } else if (isDownstream) {
          n.addClass('blast-downstream');
        }

        if (isProblem) {
          n.addClass('problem-node');
        }

        if (!isBlastRoot && !isUpstream && !isDownstream && !isProblem) {
          n.addClass('dimmed');
        }
      });

      cy.edges().forEach((e) => {
        const id = e.id();
        const src = e.data('source') as string;
        const tgt = e.data('target') as string;
        const inBlast =
          blastEdgeSet.has(id) ||
          ((src === activeBlastRoot || upstreamSet.has(src) || downstreamSet.has(src)) &&
            (tgt === activeBlastRoot || upstreamSet.has(tgt) || downstreamSet.has(tgt)));
        const inProblem = problemResult.edgeIds.has(id);

        if (inProblem) {
          e.addClass('problem-path');
        } else if (inBlast) {
          e.addClass('blast-edge');
        } else {
          e.addClass('dimmed');
        }
      });
    });
  }, [grouped, blastRadiusNodeId, blastRadius, showProblemPath, rootCauseNodeId, impactedNodeIds]);

  const handleZoomBy = (factor: number) => {
    const cy = cyRef.current;
    if (!cy || typeof cy.zoom !== 'function') {
      return;
    }
    const nextZoom = Math.max(0.2, Math.min(2.5, cy.zoom() * factor));
    cy.zoom(nextZoom);
  };

  const handleFit = () => {
    const cy = cyRef.current;
    if (!cy || typeof cy.fit !== 'function') {
      return;
    }
    cy.fit(undefined, 56);
    if (typeof cy.zoom === 'function') {
      if (cy.zoom() > 1.25) {
        cy.zoom(1.1);
        if (typeof cy.center === 'function') {
          cy.center();
        }
      }
      setZoomPercent(Math.round(cy.zoom() * 100));
    }
  };

  const isDark = theme === 'dark';
  const overlayBg = isDark ? 'rgba(17, 17, 17, 0.90)' : 'rgba(255, 255, 255, 0.92)';
  const overlayBorder = isDark ? 'rgba(255, 255, 255, 0.12)' : '#cbd5e1';
  const overlayText = isDark ? '#F3F5F7' : '#0f172a';
  const mutedText = isDark ? '#8B94A3' : '#475569';

  return (
    <div style={{ position: 'relative', width: '100%' }}>
      <div
        ref={containerRef}
        data-testid="topology-graph"
        aria-label="Unified topology graph"
        {...stylex.props(topologyStyles.graphCanvas)}
      />

      <div
        role="toolbar"
        aria-label="Graph zoom and fit controls"
        style={{
          position: 'absolute',
          top: 12,
          right: 12,
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          padding: 4,
          borderRadius: 8,
          backgroundColor: overlayBg,
          backdropFilter: 'blur(8px)',
          border: `1px solid ${overlayBorder}`,
          color: overlayText,
          zIndex: 2,
        }}
      >
        <button
          type="button"
          aria-label="Zoom out"
          onClick={() => handleZoomBy(0.8)}
          style={{
            border: 'none',
            background: 'transparent',
            color: overlayText,
            cursor: 'pointer',
            padding: '4px 8px',
            fontWeight: 700,
          }}
        >
          -
        </button>
        <span style={{ fontSize: 11, minWidth: 36, textAlign: 'center', color: mutedText }}>
          {zoomPercent}%
        </span>
        <button
          type="button"
          aria-label="Zoom in"
          onClick={() => handleZoomBy(1.25)}
          style={{
            border: 'none',
            background: 'transparent',
            color: overlayText,
            cursor: 'pointer',
            padding: '4px 8px',
            fontWeight: 700,
          }}
        >
          +
        </button>
        <button
          type="button"
          aria-label="Fit graph to view"
          onClick={handleFit}
          style={{
            border: `1px solid ${overlayBorder}`,
            borderRadius: 6,
            background: 'transparent',
            color: overlayText,
            cursor: 'pointer',
            padding: '3px 8px',
            fontSize: 11,
            fontWeight: 600,
          }}
        >
          Fit
        </button>
      </div>

      <div
        aria-label="Service map legend"
        style={{
          position: 'absolute',
          bottom: 12,
          left: 12,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 10,
          padding: '6px 10px',
          borderRadius: 8,
          backgroundColor: overlayBg,
          backdropFilter: 'blur(8px)',
          border: `1px solid ${overlayBorder}`,
          color: overlayText,
          fontSize: 11,
          zIndex: 2,
        }}
      >
        {(['healthy', 'warning', 'critical', 'unknown'] as const).map((status) => (
          <span key={status} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span
              aria-hidden="true"
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                backgroundColor: HEALTH_COLORS[status][isDark ? 'dark' : 'light'],
                display: 'inline-block',
              }}
            />
            <span>{HEALTH_COLORS[status].label}</span>
          </span>
        ))}
        <span style={{ color: mutedText }} aria-hidden="true">
          |
        </span>
        {LEGEND_ENTITY_TYPES.map((item) => (
          <span key={item.type} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <img
              src={getEntityIconDataUri(item.type, theme)}
              alt=""
              width={12}
              height={12}
              style={{
                display: 'block',
                backgroundColor: isDark ? '#27272A' : '#475569',
                borderRadius: 3,
                padding: 2,
              }}
            />
            <span>{item.label}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
