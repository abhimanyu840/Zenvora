import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  ChartSkeleton,
  EmptyState,
  ErrorPanel,
  FreshnessBadge,
  Input,
  PageHeader,
  Select,
  TableSkeleton,
  TechnicalDetails,
} from '@zenvora/design-system';
import {
  navigateToHost,
  openHelpDrawer,
  resolveTheme,
  serializeApiError,
  setDataMode,
  useAppDispatch,
  useAppSelector,
  useI18n,
} from '@zenvora/shell';
import { CmdbDiffTab } from './CmdbDiffTab';
import { TopologyDrawer } from './TopologyDrawer';
import { TopologyGraph } from './TopologyGraph';
import {
  createCmdbRecord,
  fetchBlastRadius,
  fetchCmdbDiff,
  fetchTopology,
  normalizeTopologyNode,
  type CmdbDiffData,
  type CmdbDiffItem,
  type TopologyGraphData,
  type TopologyNode,
} from './topologyApi';
import { computeBlastRadiusLocal, resolveNodeHealth } from './topologyGraphUtils';
import {
  clearBlastRadius,
  clearSelection,
  resetFilters,
  setActiveTab,
  setBlastRadius,
  setEnvironmentFilter,
  setGroupBy,
  setHealthFilter,
  setLayoutName,
  setProblemPath,
  setSearchQuery,
  setSelectedEdgeId,
  setSelectedNodeId,
  setTagFilter,
  setTopologyData,
  setTopologyError,
  setTopologyLoading,
  setTypeFilter,
  toggleExpandedGroup,
  type TopologyGroupBy,
  type TopologyHealthFilter,
  type TopologyLayoutName,
} from './topologySlice';
import { topologyStyles } from './topology.stylex';

const BabylonTopologyTwin = lazy(() =>
  import('./BabylonTopologyTwin').then((m) => ({ default: m.BabylonTopologyTwin })),
);

const DEMO_TOPOLOGY: TopologyGraphData = {
  nodes: [
    {
      id: 'node-gw-01',
      name: 'edge-gateway-01',
      label: 'edge-gateway-01',
      entity_type: 'gateway',
      external_id: 'prod-core-00001',
      health: 'warning',
      severity: 'warning',
      incident_count: 1,
      active_incident_count: 1,
      environment: 'production',
      site: 'us-east-1a',
      service: 'checkout',
      owner: 'edge-platform',
      tags: { zone: 'us-east-1a', tier: 'edge' },
      attributes: { zone: 'us-east-1a', port: '9443' },
    },
    {
      id: 'node-api-01',
      name: 'checkout-api',
      label: 'checkout-api',
      entity_type: 'service',
      external_id: 'prod-core-00004',
      health: 'critical',
      severity: 'critical',
      incident_count: 2,
      active_incident_count: 2,
      possible_duplicate: true,
      duplicate_count: 1,
      environment: 'production',
      site: 'us-east-1a',
      service: 'checkout',
      owner: 'payments-team',
      tags: { tier: 'critical', app: 'checkout' },
      attributes: { tier: 'critical', p99_ms: '2410' },
    },
    {
      id: 'node-db-01',
      name: 'pg-primary-01',
      label: 'pg-primary-01',
      entity_type: 'database',
      external_id: 'prod-core-00008',
      health: 'critical',
      severity: 'critical',
      incident_count: 1,
      active_incident_count: 1,
      environment: 'production',
      site: 'us-east-1a',
      service: 'checkout',
      owner: 'data-platform',
      tags: { engine: 'postgres', tier: 'data' },
      attributes: { engine: 'PostgreSQL 19', connections: '200/200' },
    },
  ],
  edges: [
    {
      id: 'edge-gw-api',
      source: 'node-gw-01',
      target: 'node-api-01',
      relationship_type: 'routes_to',
      label: 'routes_to',
    },
    {
      id: 'edge-api-db',
      source: 'node-api-01',
      target: 'node-db-01',
      relationship_type: 'depends_on',
      label: 'depends_on',
    },
  ],
  incidents: [
    {
      id: 'inc-demo-101',
      title: 'Payment Gateway Latency Spike',
      severity: 'critical',
      status: 'open',
      root_cause_entity_id: 'node-db-01',
      alert_count: 12,
    },
  ],
};

const DEMO_CMDB_DIFF: CmdbDiffData = {
  monitored_missing_from_cmdb: [
    {
      id: 'host-untracked-demo',
      name: 'prod-ephemeral-042',
      entity_type: 'host',
      external_id: 'prod-ephemeral-042',
      ip_address: '10.24.8.42',
    },
  ],
  cmdb_unmonitored: [
    {
      id: 'ci-unmonitored-demo',
      name: 'legacy-batch-09',
      entity_type: 'cmdb_ci',
      cmdb_sys_id: 'sn-ci-4410',
      cmdb_class: 'cmdb_ci_linux_server',
      fqdn: 'legacy-batch-09.corp.local',
    },
  ],
  matched_count: 9998,
};

function layoutDisplayLabel(layoutName: TopologyLayoutName): string {
  if (layoutName === 'breadthfirst') {
    return 'Tree';
  }
  if (layoutName === 'concentric') {
    return 'Layers';
  }
  return 'Spread';
}

function matchesSearchQuery(node: TopologyNode, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) {
    return true;
  }
  const fields = [
    node.name,
    node.label,
    node.external_id,
    node.entity_type,
    node.owner,
    node.service,
    node.environment,
    node.site,
  ];
  if (fields.some((f) => typeof f === 'string' && f.toLowerCase().includes(q))) {
    return true;
  }
  if (node.tags) {
    for (const [k, v] of Object.entries(node.tags)) {
      if (`${k}:${v}`.toLowerCase().includes(q)) {
        return true;
      }
    }
  }
  return false;
}

function matchesTagFilter(node: TopologyNode, tagFilter: string): boolean {
  const q = tagFilter.trim().toLowerCase();
  if (!q) {
    return true;
  }
  const tags = node.tags ?? {};
  const entries = Object.entries(tags);
  if (entries.length === 0) {
    return false;
  }
  const colonIdx = q.indexOf(':');
  if (colonIdx > 0) {
    const keyQuery = q.slice(0, colonIdx).trim();
    const valQuery = q.slice(colonIdx + 1).trim();
    return entries.some(
      ([k, v]) =>
        k.toLowerCase().includes(keyQuery) &&
        (valQuery === '' || v.toLowerCase().includes(valQuery)),
    );
  }
  return entries.some(
    ([k, v]) => k.toLowerCase().includes(q) || v.toLowerCase().includes(q),
  );
}

export function TopologyView() {
  const { t } = useI18n();
  const dispatch = useAppDispatch();
  const token = useAppSelector((s) => s.auth.token);
  const authRole = useAppSelector((s) => s.auth.role);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const activeTenantId = useAppSelector((s) => s.uiShell.activeTenantId);
  const themeMode = useAppSelector((s) => s.uiShell.themeMode);
  const systemTheme = useAppSelector((s) => s.uiShell.systemTheme);
  const resolvedTheme = resolveTheme(themeMode, systemTheme);

  const topologyState = useAppSelector((s) => s.topology);
  const topology = topologyState?.topology ?? { nodes: [], edges: [], incidents: [] };
  const cmdbDiff = topologyState?.cmdbDiff ?? {
    monitored_missing_from_cmdb: [],
    cmdb_unmonitored: [],
    matched_count: 0,
  };
  const activeTab = topologyState?.activeTab ?? 'map';
  const selectedNodeId = topologyState?.selectedNodeId ?? null;
  const selectedEdgeId = topologyState?.selectedEdgeId ?? null;
  const layoutName = topologyState?.layoutName ?? 'cose';
  const searchQuery = topologyState?.searchQuery ?? '';
  const healthFilter = topologyState?.healthFilter ?? 'all';
  const typeFilter = topologyState?.typeFilter ?? 'all';
  const environmentFilter = topologyState?.environmentFilter ?? 'all';
  const tagFilter = topologyState?.tagFilter ?? '';
  const groupBy = topologyState?.groupBy ?? 'none';
  const expandedGroupIds = topologyState?.expandedGroupIds ?? [];
  const blastRadiusNodeId = topologyState?.blastRadiusNodeId ?? null;
  const blastRadius = topologyState?.blastRadius ?? null;
  const activeProblemId = topologyState?.activeProblemId ?? null;
  const showProblemPath = topologyState?.showProblemPath ?? false;
  const loading = topologyState?.loading ?? true;
  const error = topologyState?.error ?? null;
  const lastFetchedAt = topologyState?.lastFetchedAt ?? null;

  const [rendererMode, setRendererMode] = useState<'2d' | '3d'>('2d');
  const [blastRadiusLoading, setBlastRadiusLoading] = useState(false);
  const prevDataModeRef = useRef(dataMode);
  const epochRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const blastAbortRef = useRef<AbortController | null>(null);

  const loadTopology = useCallback(async () => {
    if (dataMode === 'demo') {
      epochRef.current += 1;
      dispatch(setTopologyData({ topology: DEMO_TOPOLOGY, cmdbDiff: DEMO_CMDB_DIFF }));
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    epochRef.current += 1;
    const currentEpoch = epochRef.current;

    dispatch(setTopologyLoading(true));
    try {
      const [graphData, diffData] = await Promise.all([
        fetchTopology(token, controller.signal),
        fetchCmdbDiff(token, controller.signal),
      ]);
      if (!controller.signal.aborted && currentEpoch === epochRef.current) {
        dispatch(setTopologyData({ topology: graphData, cmdbDiff: diffData }));
      }
    } catch (err) {
      if (!controller.signal.aborted && currentEpoch === epochRef.current) {
        dispatch(setTopologyError(serializeApiError(err)));
      }
    }
  }, [dataMode, dispatch, token]);

  useEffect(() => {
    const prevMode = prevDataModeRef.current;
    prevDataModeRef.current = dataMode;

    if (dataMode !== 'demo' && prevMode === 'demo') {
      dispatch(
        setTopologyData({
          topology: { nodes: [], edges: [], incidents: [] },
          cmdbDiff: {
            monitored_missing_from_cmdb: [],
            cmdb_unmonitored: [],
            matched_count: 0,
          },
        }),
      );
    }

    void loadTopology();
    return () => {
      abortRef.current?.abort();
      blastAbortRef.current?.abort();
    };
  }, [dataMode, activeTenantId, dispatch, loadTopology]);

  const normalizedNodes = useMemo(
    () => topology.nodes.map((node) => normalizeTopologyNode(node)),
    [topology.nodes],
  );

  const entityTypes = useMemo(() => {
    const set = new Set<string>();
    for (const node of normalizedNodes) {
      if (node.entity_type) {
        set.add(node.entity_type);
      }
    }
    return Array.from(set).sort();
  }, [normalizedNodes]);

  const environments = useMemo(() => {
    const set = new Set<string>();
    for (const node of normalizedNodes) {
      if (node.environment) {
        set.add(node.environment);
      }
    }
    return Array.from(set).sort();
  }, [normalizedNodes]);

  const filteredNodes = useMemo(
    () =>
      normalizedNodes.filter((node) => {
        if (typeFilter !== 'all' && node.entity_type !== typeFilter) {
          return false;
        }
        if (healthFilter !== 'all' && resolveNodeHealth(node) !== healthFilter) {
          return false;
        }
        if (environmentFilter !== 'all' && (node.environment ?? '') !== environmentFilter) {
          return false;
        }
        if (!matchesSearchQuery(node, searchQuery)) {
          return false;
        }
        if (!matchesTagFilter(node, tagFilter)) {
          return false;
        }
        return true;
      }),
    [normalizedNodes, typeFilter, healthFilter, environmentFilter, searchQuery, tagFilter],
  );

  const filteredEdges = useMemo(() => {
    const visibleIds = new Set(filteredNodes.map((n) => n.id));
    return topology.edges.filter(
      (edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target),
    );
  }, [filteredNodes, topology.edges]);

  const hasActiveFilters = Boolean(
    searchQuery.trim() ||
      healthFilter !== 'all' ||
      typeFilter !== 'all' ||
      environmentFilter !== 'all' ||
      tagFilter.trim(),
  );

  const selectedNode = useMemo(
    () => normalizedNodes.find((n) => n.id === selectedNodeId) ?? null,
    [normalizedNodes, selectedNodeId],
  );

  const selectedEdge = useMemo(
    () => topology.edges.find((e) => e.id === selectedEdgeId) ?? null,
    [topology.edges, selectedEdgeId],
  );

  const effectiveProblemId = useMemo(() => {
    if (topology.incidents.length === 0) {
      return null;
    }
    if (activeProblemId && topology.incidents.some((inc) => inc.id === activeProblemId)) {
      return activeProblemId;
    }
    return topology.incidents[0]?.id ?? null;
  }, [activeProblemId, topology.incidents]);

  const activeProblem = useMemo(
    () => topology.incidents.find((inc) => inc.id === effectiveProblemId) ?? null,
    [topology.incidents, effectiveProblemId],
  );

  const problemPathProps = useMemo(() => {
    if (!showProblemPath || !activeProblem?.root_cause_entity_id) {
      return { rootCauseNodeId: null, impactedNodeIds: [] as string[] };
    }
    const rootCauseId = activeProblem.root_cause_entity_id;
    const local = computeBlastRadiusLocal(normalizedNodes, topology.edges, rootCauseId);
    return {
      rootCauseNodeId: rootCauseId,
      impactedNodeIds: Array.from(local.downstreamIds),
    };
  }, [showProblemPath, activeProblem, normalizedNodes, topology.edges]);

  const handleViewHostMetrics = (hostId: string) => {
    dispatch(navigateToHost({ hostId, route: 'metrics' }));
    window.location.hash = '#/metrics';
  };

  const handleToggleBlastRadius = useCallback(
    async (nodeId: string) => {
      if (blastRadiusNodeId === nodeId && blastRadius !== null) {
        blastAbortRef.current?.abort();
        dispatch(clearBlastRadius());
        setBlastRadiusLoading(false);
        return;
      }

      if (dataMode === 'demo') {
        const local = computeBlastRadiusLocal(normalizedNodes, topology.edges, nodeId);
        dispatch(
          setBlastRadius({
            nodeId,
            blastRadius: {
              root_entity_id: nodeId,
              upstream_ids: Array.from(local.upstreamIds),
              downstream_ids: Array.from(local.downstreamIds),
              affected_services: local.affectedServices.map((n) => ({
                id: n.id,
                name: n.name ?? n.label,
                entity_type: n.entity_type,
              })),
            },
          }),
        );
        return;
      }

      blastAbortRef.current?.abort();
      const controller = new AbortController();
      blastAbortRef.current = controller;
      setBlastRadiusLoading(true);
      try {
        const response = await fetchBlastRadius(token, nodeId, controller.signal);
        if (!controller.signal.aborted) {
          dispatch(setBlastRadius({ nodeId, blastRadius: response }));
        }
      } catch {
        if (!controller.signal.aborted) {
          const local = computeBlastRadiusLocal(normalizedNodes, topology.edges, nodeId);
          dispatch(
            setBlastRadius({
              nodeId,
              blastRadius: {
                root_entity_id: nodeId,
                upstream_ids: Array.from(local.upstreamIds),
                downstream_ids: Array.from(local.downstreamIds),
                affected_services: local.affectedServices.map((n) => ({
                  id: n.id,
                  name: n.name ?? n.label,
                  entity_type: n.entity_type,
                })),
              },
            }),
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setBlastRadiusLoading(false);
        }
      }
    },
    [blastRadius, blastRadiusNodeId, dataMode, dispatch, normalizedNodes, token, topology.edges],
  );

  const handleCreateCmdbRecord = useCallback(
    async (item: CmdbDiffItem, ciClass: string) => {
      await createCmdbRecord(token, { entity_id: item.id, ci_class: ciClass });
      await loadTopology();
    },
    [loadTopology, token],
  );

  const canWriteCmdb = authRole === 'operator' || authRole === 'admin';

  return (
    <div {...stylex.props(topologyStyles.stack)}>
      <PageHeader
        title={t('nav.serviceMap')}
        description={`${t('pages.serviceMap.description')} · ${topology.nodes.length} ${topology.nodes.length === 1 ? 'entity' : 'entities'} · ${topology.edges.length} ${topology.edges.length === 1 ? 'relationship' : 'relationships'} · ${topology.incidents.length} active ${topology.incidents.length === 1 ? 'incident' : 'incidents'}`}
        secondaryControls={<FreshnessBadge updatedAt={lastFetchedAt} hasError={Boolean(error)} />}
        helpTo="/help/glossary"
        onInContextHelpClick={() => dispatch(openHelpDrawer('topology'))}
      />

      <Card>
        <div {...stylex.props(topologyStyles.toolbar)}>
          <div {...stylex.props(topologyStyles.controls)}>
            <div role="tablist" aria-label="Service Map views" {...stylex.props(topologyStyles.tabBar)}>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'map'}
                onClick={() => dispatch(setActiveTab('map'))}
                {...stylex.props(
                  topologyStyles.tabBtn,
                  activeTab === 'map' && topologyStyles.tabBtnActive,
                )}
              >
                {t('nav.serviceMap')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'cmdb-diff'}
                onClick={() => dispatch(setActiveTab('cmdb-diff'))}
                {...stylex.props(
                  topologyStyles.tabBtn,
                  activeTab === 'cmdb-diff' && topologyStyles.tabBtnActive,
                )}
              >
                {t('common.inventoryCheck')}
              </button>
            </div>

            {activeTab === 'map' && (
              <>
                <div
                  role="group"
                  aria-label="Map renderer"
                  {...stylex.props(topologyStyles.rendererGroup)}
                >
                  <button
                    type="button"
                    aria-pressed={rendererMode === '2d'}
                    onClick={() => setRendererMode('2d')}
                    {...stylex.props(
                      topologyStyles.rendererBtn,
                      rendererMode === '2d' && topologyStyles.rendererBtnActive,
                    )}
                  >
                    2D Map
                  </button>
                  <button
                    type="button"
                    aria-pressed={rendererMode === '3d'}
                    onClick={() => setRendererMode('3d')}
                    {...stylex.props(
                      topologyStyles.rendererBtn,
                      rendererMode === '3d' && topologyStyles.rendererBtnActive,
                    )}
                  >
                    3D Service Twin
                  </button>
                </div>

                {rendererMode === '2d' && (
                  <>
                    <Select
                      aria-label="Graph layout"
                      value={layoutName}
                      onChange={(e) =>
                        dispatch(setLayoutName(e.target.value as TopologyLayoutName))
                      }
                    >
                      <option value="cose">Spread</option>
                      <option value="breadthfirst">Tree</option>
                      <option value="concentric">Layers</option>
                    </Select>

                    <Select
                      aria-label="Group by"
                      value={groupBy}
                      onChange={(e) =>
                        dispatch(setGroupBy(e.target.value as TopologyGroupBy))
                      }
                    >
                      <option value="none">Group by: None</option>
                      <option value="environment">Group by: Environment</option>
                      <option value="site">Group by: Site</option>
                      <option value="service">Group by: Service</option>
                    </Select>
                  </>
                )}
              </>
            )}
          </div>
        </div>

        {activeTab === 'map' && (
          <div {...stylex.props(topologyStyles.filterBar)}>
            <div {...stylex.props(topologyStyles.searchInput)}>
              <Input
                type="search"
                aria-label="Search entities"
                placeholder="Search entities, owners, or tags…"
                value={searchQuery}
                onChange={(e) => dispatch(setSearchQuery(e.target.value))}
              />
            </div>

            <Select
              aria-label="Filter by type"
              value={typeFilter}
              onChange={(e) => dispatch(setTypeFilter(e.target.value))}
            >
              <option value="all">All types</option>
              {entityTypes.map((entityType) => (
                <option key={entityType} value={entityType}>
                  {entityType}
                </option>
              ))}
            </Select>

            <Select
              aria-label="Filter by health"
              value={healthFilter}
              onChange={(e) =>
                dispatch(setHealthFilter(e.target.value as TopologyHealthFilter))
              }
            >
              <option value="all">All health</option>
              <option value="healthy">Healthy</option>
              <option value="warning">Warning</option>
              <option value="critical">Critical</option>
              <option value="unknown">Unknown</option>
            </Select>

            <Select
              aria-label="Filter by environment"
              value={environmentFilter}
              onChange={(e) => dispatch(setEnvironmentFilter(e.target.value))}
            >
              <option value="all">All environments</option>
              {environments.map((env) => (
                <option key={env} value={env}>
                  {env}
                </option>
              ))}
            </Select>

            <div {...stylex.props(topologyStyles.tagInput)}>
              <Input
                type="text"
                aria-label="Filter by tag"
                placeholder="Tag (key:value)"
                value={tagFilter}
                onChange={(e) => dispatch(setTagFilter(e.target.value))}
              />
            </div>

            {hasActiveFilters && (
              <Button type="button" onClick={() => dispatch(resetFilters())}>
                Clear filters
              </Button>
            )}

            <span {...stylex.props(topologyStyles.filterCount)}>
              Showing {filteredNodes.length} of {normalizedNodes.length}
            </span>
          </div>
        )}
      </Card>

      {activeTab === 'map' && topology.incidents.length > 0 && (
        <div role="region" aria-label="Problem overlay" {...stylex.props(topologyStyles.problemBanner)}>
          <div {...stylex.props(topologyStyles.problemBannerGroup)}>
            <span {...stylex.props(topologyStyles.problemLabel)}>Active problem</span>
            <Select
              aria-label="Active problem"
              value={effectiveProblemId ?? ''}
              onChange={(e) =>
                dispatch(
                  setProblemPath({
                    problemId: e.target.value || null,
                    show: showProblemPath,
                  }),
                )
              }
            >
              {topology.incidents.map((inc) => (
                <option key={inc.id} value={inc.id}>
                  {inc.title} ({inc.severity})
                </option>
              ))}
            </Select>
            {activeProblem ? (
              <Badge tone={activeProblem.severity === 'critical' ? 'crit' : 'warn'}>
                {activeProblem.severity}
              </Badge>
            ) : null}
          </div>

          <Button
            type="button"
            variant={showProblemPath ? 'primary' : 'secondary'}
            aria-pressed={showProblemPath}
            onClick={() =>
              dispatch(
                setProblemPath({
                  problemId: effectiveProblemId,
                  show: !showProblemPath,
                }),
              )
            }
          >
            Show path from cause to impact
          </Button>
        </div>
      )}

      {error && (
        <ErrorPanel
          error={error}
          onRetry={() => void loadTopology()}
          context={t('nav.serviceMap')}
        />
      )}

      {loading ? (
        activeTab === 'map' ? (
          <ChartSkeleton />
        ) : (
          <TableSkeleton rows={5} label="Loading inventory check" />
        )
      ) : activeTab === 'cmdb-diff' ? (
        <CmdbDiffTab
          cmdbDiff={cmdbDiff}
          onViewHostMetrics={handleViewHostMetrics}
          canWriteCmdb={canWriteCmdb}
          onCreateCmdbRecord={handleCreateCmdbRecord}
          dataMode={dataMode}
        />
      ) : topology.nodes.length === 0 ? (
        <Card>
          <EmptyState
            icon="topology"
            title={t('emptyStates.topology.title')}
            description={t('emptyStates.topology.description')}
            primaryAction={
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  window.location.hash = '#/integrations';
                }}
              >
                {t('emptyStates.topology.primaryAction')}
              </Button>
            }
            secondaryAction={
              <Button type="button" onClick={() => dispatch(openHelpDrawer('topology'))}>
                {t('emptyStates.topology.secondaryAction')}
              </Button>
            }
            sampleAction={
              dataMode !== 'demo' ? (
                <Button type="button" onClick={() => dispatch(setDataMode('demo'))}>
                  {t('emptyStates.topology.sampleAction')}
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <div {...stylex.props(topologyStyles.workspace)}>
          <Card>
            {filteredNodes.length === 0 ? (
              <div {...stylex.props(topologyStyles.filterEmptyNotice)}>
                <div>No entities match the current search or filters.</div>
                <Button type="button" onClick={() => dispatch(resetFilters())}>
                  Clear filters
                </Button>
              </div>
            ) : rendererMode === '2d' ? (
              <TopologyGraph
                nodes={filteredNodes}
                edges={filteredEdges}
                layoutName={layoutName}
                theme={resolvedTheme}
                selectedNodeId={selectedNodeId}
                onSelectNode={(id) => dispatch(setSelectedNodeId(id))}
                onSelectEdge={(id) => dispatch(setSelectedEdgeId(id))}
                groupBy={groupBy}
                expandedGroupIds={expandedGroupIds}
                onToggleGroup={(groupId) => dispatch(toggleExpandedGroup(groupId))}
                blastRadiusNodeId={blastRadiusNodeId}
                blastRadius={blastRadius}
                rootCauseNodeId={problemPathProps.rootCauseNodeId}
                impactedNodeIds={problemPathProps.impactedNodeIds}
                showProblemPath={showProblemPath}
              />
            ) : (
              <Suspense fallback={<ChartSkeleton />}>
                <BabylonTopologyTwin
                  nodes={filteredNodes}
                  edges={filteredEdges}
                  theme={resolvedTheme}
                  selectedNodeId={selectedNodeId}
                  onSelectNode={(id) => dispatch(setSelectedNodeId(id))}
                  onSelectEdge={(id) => dispatch(setSelectedEdgeId(id))}
                />
              </Suspense>
            )}
          </Card>

          <TopologyDrawer
            selectedNode={selectedNode}
            selectedEdge={selectedEdge}
            nodes={normalizedNodes}
            edges={topology.edges}
            incidents={topology.incidents}
            token={token}
            demoMode={dataMode === 'demo'}
            blastRadiusNodeId={blastRadiusNodeId}
            blastRadius={blastRadius}
            blastRadiusLoading={blastRadiusLoading}
            onClose={() => dispatch(clearSelection())}
            onSelectNode={(id) => dispatch(setSelectedNodeId(id))}
            onToggleBlastRadius={(id) => void handleToggleBlastRadius(id)}
          />
        </div>
      )}

      <TechnicalDetails
        summary={t('common.showTechnicalDetails')}
        hideSummary={t('common.hideTechnicalDetails')}
      >
        <div>
          Graph Engine: Cytoscape.js (2D) · Layout: {layoutDisplayLabel(layoutName)} · 3D Renderer: Babylon.js
        </div>
      </TechnicalDetails>
    </div>
  );
}
