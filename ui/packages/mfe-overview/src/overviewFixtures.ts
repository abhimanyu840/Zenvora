import type { OverviewResponse } from '@zenvora/shell';
import type { AttentionItem, RecentChangeItem } from './homeApi';

export interface DemoHostsSummary {
  online: number;
  stale: number;
  offline: number;
  agent: number;
  agentless: number;
  latestSeenAt: string;
}

export const DEMO_OVERVIEW: OverviewResponse = {
  tenant_id: 'default',
  active_hosts: 1248,
  online_hosts: 1239,
  stale_hosts: 6,
  offline_hosts: 3,
  agent_hosts: 892,
  agentless_hosts: 356,
  metrics_per_sec: 48620,
  open_incidents: 3,
  firing_rules: 7,
  alerts_total: 142,
  noise_reduction_ratio: 0.94,
  data_sources: [
    {
      id: 'ds-ch-01',
      kind: 'clickhouse',
      name: 'Metrics Time-Series Store',
      status: 'healthy',
      latency_ms: 4.2,
      last_checked_at: '2026-12-06T07:20:00Z',
    },
    {
      id: 'ds-pg-01',
      kind: 'postgres',
      name: 'PostgreSQL 19 + pgvector',
      status: 'healthy',
      latency_ms: 2.1,
      last_checked_at: '2026-12-06T07:20:00Z',
    },
    {
      id: 'ds-vk-01',
      kind: 'valkey',
      name: 'Valkey Cache & Alert State',
      status: 'healthy',
      latency_ms: 0.8,
      last_checked_at: '2026-12-06T07:20:00Z',
    },
    {
      id: 'ds-kf-01',
      kind: 'kafka',
      name: 'Kafka KRaft Ingestion Bus',
      status: 'degraded',
      latency_ms: 18.7,
      last_checked_at: '2026-12-06T07:20:00Z',
    },
  ],
  connectors: [
    {
      id: 'conn-dt-01',
      kind: 'dynatrace',
      name: 'Dynatrace Enterprise',
      enabled: true,
      status: 'healthy',
      last_sync_at: '2026-12-06T07:19:30Z',
    },
    {
      id: 'conn-sn-01',
      kind: 'servicenow',
      name: 'ServiceNow CMDB',
      enabled: true,
      status: 'healthy',
      last_sync_at: '2026-12-06T07:18:10Z',
    },
    {
      id: 'conn-me-01',
      kind: 'manageengine',
      name: 'ManageEngine OpManager',
      enabled: true,
      status: 'degraded',
      last_sync_at: '2026-12-06T07:12:00Z',
    },
  ],
  ai_engine: {
    provider: 'vllm-airgap',
    model_name: 'llama-3.1-8b-instruct-int4',
    pii_masking_enabled: true,
    rag_enabled: true,
    status: 'healthy',
  },
  agent_footprint: {
    max_binary_mb: 2.75,
    max_rss_mb: 7.36,
    enrolled_agents: 892,
  },
};

export const DEMO_HOSTS_SUMMARY: DemoHostsSummary = {
  online: 1239,
  stale: 6,
  offline: 3,
  agent: 892,
  agentless: 356,
  latestSeenAt: '2026-12-06T07:20:00Z',
};

export const DEMO_ATTENTION_ITEMS: AttentionItem[] = [
  {
    id: 'incident:inc-demo-101',
    kind: 'incident',
    severity: 'critical',
    title: 'Checkout database connection pool exhausted',
    impact: 'payments-api · db-prod-02',
    since: '2026-12-06T07:14:00Z',
    href: '#/problems?id=inc-demo-101',
    incidentId: 'inc-demo-101',
    status: 'open',
  },
  {
    id: 'host:edge-gw-09',
    kind: 'host',
    severity: 'critical',
    title: 'edge-gw-09 is offline',
    impact: 'Source: agent',
    since: '2026-12-06T07:11:00Z',
    href: '#/servers?host=edge-gw-09',
    status: 'offline',
  },
  {
    id: 'incident:inc-demo-102',
    kind: 'incident',
    severity: 'warning',
    title: 'Kafka consumer lag above 5,000 messages',
    impact: 'telemetry-ingest · kafka-01',
    since: '2026-12-06T07:05:00Z',
    href: '#/problems?id=inc-demo-102',
    incidentId: 'inc-demo-102',
    status: 'open',
  },
  {
    id: 'source:ds-kf-01',
    kind: 'source',
    severity: 'warning',
    title: 'Kafka KRaft Ingestion Bus (degraded)',
    impact: 'kafka · 18.7 ms',
    since: '2026-12-06T07:20:00Z',
    href: '#/integrations',
    status: 'degraded',
  },
  {
    id: 'connector:conn-me-01',
    kind: 'connector',
    severity: 'warning',
    title: 'ManageEngine OpManager (degraded)',
    impact: 'manageengine connector',
    since: '2026-12-06T07:12:00Z',
    href: '#/integrations',
    status: 'degraded',
  },
];

export const DEMO_RECENT_CHANGES: RecentChangeItem[] = [
  {
    id: 'demo-chg-1',
    actor: 'ops@example.local',
    action: 'updated alert rule',
    resourceType: 'alert_rule',
    resourceId: 'high-db-connections',
    createdAt: '2026-12-06T07:10:00Z',
  },
  {
    id: 'demo-chg-2',
    actor: 'system',
    action: 'enrolled host',
    resourceType: 'host',
    resourceId: 'app-node-44',
    createdAt: '2026-12-06T06:52:00Z',
  },
  {
    id: 'demo-chg-3',
    actor: 'admin@example.local',
    action: 'synced connector',
    resourceType: 'connector',
    resourceId: 'ServiceNow CMDB',
    createdAt: '2026-12-06T06:30:00Z',
  },
];
