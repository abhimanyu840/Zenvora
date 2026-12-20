import type {
  AgentFootprintSummary,
  AiEngineConfig,
  ConnectorConfig,
  ConnectorSyncLog,
  DataSourceConnection,
  EnrolledAgent,
  EnrollmentTokenRecord,
  JsonIngestEndpoint,
  MappingProfile,
  NotificationChannel,
  PollTarget,
  RetentionPolicy,
} from './connectionsApi';

export interface DemoConnectionsDataset {
  sources: DataSourceConnection[];
  connectors: ConnectorConfig[];
  connectorLogs: Record<string, ConnectorSyncLog[]>;
  profiles: MappingProfile[];
  pollTargets: PollTarget[];
  jsonEndpoints: JsonIngestEndpoint[];
  enrollmentTokens: EnrollmentTokenRecord[];
  enrolledAgents: EnrolledAgent[];
  aiEngine: AiEngineConfig;
  agentFootprint: AgentFootprintSummary;
  notificationChannels: NotificationChannel[];
  secretRefs: string[];
  retentionPolicy: RetentionPolicy;
}

export const SAMPLE_PAYLOADS_BY_PROFILE: Record<string, unknown> = {
  'dmtf-redfish-volume-metrics': {
    Members: [
      { Id: 'vol-001', Name: 'fin-ledger-nvme-01', ReadIOPS: 18420, WriteIOPS: 9130 },
      { Id: 'vol-002', Name: 'oltp-wal-nvme-02', ReadIOPS: 11250, WriteIOPS: 14800 },
    ],
  },
  'hitachi-ops-center-analyzer': {
    data: [
      {
        storageSerial: 'VSP5500-98412',
        resourceId: 'LDEV-00:1A:04',
        iops: 24310,
        response_time_ms: 0.48,
        timestamp: '2026-12-06T00:55:00Z',
      },
    ],
  },
  'netapp-ontap-rest': {
    records: [
      {
        uuid: '8b2e5e2a-91d4-11ef-9a21-005056b8a111',
        name: 'svm_prod_erp_vol01',
        iops: { total: 16480 },
        latency: { total: 420 },
        timestamp: '2026-12-06T00:55:00Z',
      },
    ],
  },
  'switch-cisco-nxapi-arista-eapi': {
    result: {
      interfaces: [
        { name: 'Ethernet1/1', rxBitRate: 4280000000, txBitRate: 3910000000 },
        { name: 'Ethernet1/2', rxBitRate: 1850000000, txBitRate: 1740000000 },
      ],
    },
  },
  'brocade-fos-rest': {
    Response: {
      'fibrechannel-statistics': [
        { name: 'fc1/0', 'in-frames': 98234112 },
        { name: 'fc1/1', 'in-frames': 74120980 },
      ],
    },
  },
  custom_json: {
    metrics: [
      { name: 'payments-outbound', depth: 42, ts: '2026-12-06T00:55:00Z' },
      { name: 'settlement-dlq', depth: 3, ts: '2026-12-06T00:55:00Z' },
    ],
  },
};

export function getSamplePayloadForProfile(
  profile: Pick<MappingProfile, 'name' | 'vendor_family'> | null | undefined,
): unknown {
  if (!profile) {
    return SAMPLE_PAYLOADS_BY_PROFILE['custom_json'];
  }
  if (Object.prototype.hasOwnProperty.call(SAMPLE_PAYLOADS_BY_PROFILE, profile.name)) {
    return SAMPLE_PAYLOADS_BY_PROFILE[profile.name];
  }
  if (Object.prototype.hasOwnProperty.call(SAMPLE_PAYLOADS_BY_PROFILE, profile.vendor_family)) {
    return SAMPLE_PAYLOADS_BY_PROFILE[profile.vendor_family];
  }
  return SAMPLE_PAYLOADS_BY_PROFILE['custom_json'];
}

export function createDemoConnectionsDataset(): DemoConnectionsDataset {
  const profiles: MappingProfile[] = [
    {
      id: 'demo-prof-redfish',
      name: 'dmtf-redfish-volume-metrics',
      vendor_family: 'redfish',
      description: 'DMTF Redfish / SNIA Swordfish VolumeMetrics & TelemetryService',
      auth_config: { type: 'basic' },
      pagination_config: { type: 'next_link', next_path: '@odata.nextLink', max_pages: 50 },
      mapping_rules: [
        {
          array_path: 'Members',
          metric_name: 'storage.volume.read_iops',
          unit: 'iops',
          kind: 'gauge',
          value_expr: 'ReadIOPS',
          timestamp_path: '',
          labels: { volume_id: 'Id', volume_name: 'Name' },
        },
        {
          array_path: 'Members',
          metric_name: 'storage.volume.write_iops',
          unit: 'iops',
          kind: 'gauge',
          value_expr: 'WriteIOPS',
          timestamp_path: '',
          labels: { volume_id: 'Id', volume_name: 'Name' },
        },
      ],
      label_budget: { max_labels: 16, max_value_bytes: 128 },
      version: 1,
      is_builtin: true,
    },
    {
      id: 'demo-prof-hitachi',
      name: 'hitachi-ops-center-analyzer',
      vendor_family: 'hitachi_ops_center',
      description: 'Hitachi VSP / Ops Center Common Services session auth & Analyzer metrics',
      auth_config: {
        type: 'session_login',
        login_path: '/Baseurl/security/v1/sessions',
        token_gjson_path: 'token',
        header_name: 'Authorization',
        header_prefix: 'Bearer ',
      },
      pagination_config: {
        type: 'offset',
        limit_param: 'count',
        offset_param: 'start',
        max_pages: 50,
      },
      mapping_rules: [
        {
          array_path: 'data',
          metric_name: 'storage.hitachi.iops',
          unit: 'iops',
          kind: 'gauge',
          value_expr: 'iops',
          timestamp_path: 'timestamp',
          labels: { storage_serial: 'storageSerial', resource_id: 'resourceId' },
        },
        {
          array_path: 'data',
          metric_name: 'storage.hitachi.response_time_ms',
          unit: 'ms',
          kind: 'gauge',
          value_expr: 'response_time_ms',
          timestamp_path: 'timestamp',
          labels: { storage_serial: 'storageSerial', resource_id: 'resourceId' },
        },
      ],
      label_budget: { max_labels: 16, max_value_bytes: 128 },
      version: 1,
      is_builtin: true,
    },
    {
      id: 'demo-prof-netapp',
      name: 'netapp-ontap-rest',
      vendor_family: 'netapp_ontap',
      description: 'NetApp ONTAP 9.8+ REST API volume & node performance metrics',
      auth_config: { type: 'basic' },
      pagination_config: { type: 'next_link', next_path: '_links.next.href', max_pages: 50 },
      mapping_rules: [
        {
          array_path: 'records',
          metric_name: 'storage.ontap.iops.total',
          unit: 'iops',
          kind: 'gauge',
          value_expr: 'iops.total',
          timestamp_path: 'timestamp',
          labels: { volume_uuid: 'uuid', volume_name: 'name' },
        },
        {
          array_path: 'records',
          metric_name: 'storage.ontap.latency.total_us',
          unit: 'us',
          kind: 'gauge',
          value_expr: 'latency.total',
          timestamp_path: 'timestamp',
          labels: { volume_uuid: 'uuid', volume_name: 'name' },
        },
      ],
      label_budget: { max_labels: 16, max_value_bytes: 128 },
      version: 1,
      is_builtin: true,
    },
    {
      id: 'demo-prof-switch',
      name: 'switch-cisco-nxapi-arista-eapi',
      vendor_family: 'switch_rest',
      description: 'Cisco NX-API / Arista eAPI interface counters over HTTPS JSON',
      auth_config: { type: 'basic' },
      pagination_config: { type: 'none' },
      mapping_rules: [
        {
          array_path: 'result.interfaces',
          metric_name: 'switch.interface.rx_bps',
          unit: 'bps',
          kind: 'gauge',
          value_expr: 'rxBitRate',
          timestamp_path: '',
          labels: { interface: 'name' },
        },
        {
          array_path: 'result.interfaces',
          metric_name: 'switch.interface.tx_bps',
          unit: 'bps',
          kind: 'gauge',
          value_expr: 'txBitRate',
          timestamp_path: '',
          labels: { interface: 'name' },
        },
      ],
      label_budget: { max_labels: 16, max_value_bytes: 128 },
      version: 1,
      is_builtin: true,
    },
    {
      id: 'demo-prof-brocade',
      name: 'brocade-fos-rest',
      vendor_family: 'switch_rest',
      description: 'Brocade SAN Fabric OS REST API Fibre Channel port statistics',
      auth_config: {
        type: 'session_login',
        login_path: '/rest/login',
        token_gjson_path: 'Authorization',
        header_name: 'Authorization',
        header_prefix: '',
      },
      pagination_config: { type: 'none' },
      mapping_rules: [
        {
          array_path: 'Response.fibrechannel-statistics',
          metric_name: 'san.fc.rx_frames',
          unit: 'frames',
          kind: 'counter',
          value_expr: 'in-frames',
          timestamp_path: '',
          labels: { port_name: 'name' },
        },
      ],
      label_budget: { max_labels: 16, max_value_bytes: 128 },
      version: 1,
      is_builtin: true,
    },
  ];

  return {
    sources: [
      {
        id: 'demo-src-ch',
        tenant_id: 'default',
        kind: 'clickhouse',
        name: 'ClickHouse Primary TSDB',
        endpoint_url: 'https://clickhouse-prod.internal:8443',
        secret_ref: 'prod/clickhouse',
        has_secret: true,
        tls_mode: 'verify-full',
        allow_private: true,
        last_status: 'healthy',
        last_latency_ms: 4.2,
        last_checked_at: '2026-12-06T00:55:00Z',
      },
      {
        id: 'demo-src-pg',
        tenant_id: 'default',
        kind: 'postgres',
        name: 'PostgreSQL 19 + pgvector',
        endpoint_url: 'postgresql://pg-core.internal:5432/zenvora',
        secret_ref: 'env:ZENVORA_PG_APP_PASSWORD',
        has_secret: true,
        tls_mode: 'require',
        allow_private: true,
        last_status: 'healthy',
        last_latency_ms: 2.8,
        last_checked_at: '2026-12-06T00:55:00Z',
      },
      {
        id: 'demo-src-valkey',
        tenant_id: 'default',
        kind: 'valkey',
        name: 'Valkey 9.2 Hot State',
        endpoint_url: 'rediss://valkey-cluster.internal:6379',
        secret_ref: 'prod/valkey',
        has_secret: true,
        tls_mode: 'require',
        allow_private: true,
        last_status: 'healthy',
        last_latency_ms: 1.1,
        last_checked_at: '2026-12-06T00:55:00Z',
      },
      {
        id: 'demo-src-seaweed',
        tenant_id: 'default',
        kind: 'seaweedfs',
        name: 'SeaweedFS S3 Archive',
        endpoint_url: 'https://seaweedfs-s3.internal:8333',
        secret_ref: 'prod/seaweedfs',
        has_secret: true,
        tls_mode: 'require',
        allow_private: true,
        last_status: 'healthy',
        last_latency_ms: 6.4,
        last_checked_at: '2026-12-06T00:55:00Z',
      },
    ],
    connectors: [
      {
        id: 'demo-conn-snow',
        tenant_id: 'default',
        kind: 'servicenow',
        name: 'ServiceNow CMDB Prod',
        base_url: 'https://cmdb.corp.internal',
        secret_ref: 'prod/servicenow-oauth',
        has_secret: true,
        allow_private: true,
        enabled: true,
        last_sync_at: '2026-12-06T00:50:00Z',
        last_status: 'healthy',
        poll_interval_sec: 300,
        items_synced: 1248,
      },
      {
        id: 'demo-conn-dt',
        tenant_id: 'default',
        kind: 'dynatrace',
        name: 'Dynatrace Managed Cluster',
        base_url: 'https://dynatrace.corp.internal/e/prod',
        secret_ref: 'prod/dynatrace-token',
        has_secret: true,
        allow_private: true,
        enabled: true,
        last_sync_at: '2026-12-06T00:52:00Z',
        last_status: 'healthy',
        poll_interval_sec: 120,
        items_synced: 842,
      },
      {
        id: 'demo-conn-me',
        tenant_id: 'default',
        kind: 'manageengine',
        name: 'ManageEngine OpManager',
        base_url: 'https://opmanager.corp.internal:8061',
        secret_ref: 'env:ZENVORA_ME_API_KEY',
        has_secret: true,
        allow_private: true,
        enabled: true,
        last_sync_at: '2026-12-06T00:49:00Z',
        last_status: 'healthy',
        poll_interval_sec: 300,
        items_synced: 416,
      },
      {
        id: 'demo-conn-snmp',
        tenant_id: 'default',
        kind: 'snmp',
        name: 'Core Spine SNMPv3 Poller',
        base_url: 'https://collector-snmp.internal:9116',
        secret_ref: 'prod/snmpv3-auth',
        has_secret: true,
        allow_private: true,
        enabled: true,
        last_sync_at: '2026-12-06T00:54:00Z',
        last_status: 'healthy',
        poll_interval_sec: 60,
        items_synced: 3120,
      },
      {
        id: 'demo-conn-k8s',
        tenant_id: 'default',
        kind: 'k8s',
        name: 'OpenShift Prod Cluster',
        base_url: 'https://api.ocp-prod.corp.internal:6443',
        secret_ref: 'prod/ocp-sa-token',
        has_secret: true,
        allow_private: true,
        enabled: true,
        last_sync_at: '2026-12-06T00:55:00Z',
        last_status: 'healthy',
        poll_interval_sec: 60,
        items_synced: 964,
      },
    ],
    connectorLogs: {
      'demo-conn-snow': [
        {
          id: 'demo-log-snow-1',
          connector_id: 'demo-conn-snow',
          status: 'healthy',
          items_synced: 1248,
          error_cause: '',
          detail: 'Synced cmdb_ci and cmdb_rel_ci tables (1,248 CIs)',
          created_at: '2026-12-06T00:50:00Z',
        },
      ],
      'demo-conn-dt': [
        {
          id: 'demo-log-dt-1',
          connector_id: 'demo-conn-dt',
          status: 'healthy',
          items_synced: 842,
          error_cause: '',
          detail: 'Synced Smartscape services and problem feed',
          created_at: '2026-12-06T00:52:00Z',
        },
      ],
      'demo-conn-snmp': [
        {
          id: 'demo-log-snmp-1',
          connector_id: 'demo-conn-snmp',
          status: 'healthy',
          items_synced: 3120,
          error_cause: '',
          detail: 'Polled 3,120 IF-MIB interface counters across 48 switches',
          created_at: '2026-12-06T00:54:00Z',
        },
      ],
    },
    profiles,
    pollTargets: [
      {
        id: 'demo-target-1',
        site_id: 'dc-east-01',
        target_id: 'redfish-san-01',
        profile_id: 'demo-prof-redfish',
        base_url: 'https://redfish-san-01.corp.internal',
        endpoint_path: '/redfish/v1/Storage/1/Volumes',
        secret_ref: 'prod/redfish-ro',
        allow_private: true,
        interval_sec: 30,
        enabled: true,
      },
    ],
    jsonEndpoints: [
      {
        id: 'demo-json-1',
        slug: 'payments-queue-depth',
        profile_id: 'demo-prof-redfish',
        enabled: true,
      },
    ],
    enrollmentTokens: [
      {
        id: 'demo-tok-1',
        os_target: 'linux_amd64',
        created_at: '2026-12-06T00:45:00Z',
        expires_at: '2026-12-06T01:00:00Z',
        used_at: null,
        revoked_at: null,
        bound_host_id: null,
      },
    ],
    enrolledAgents: [
      {
        id: 'demo-agent-1',
        host_id: 'prod-app-01.corp.internal',
        hostname: 'prod-app-01',
        os_target: 'linux_amd64',
        agent_version: '2.2.0',
        enrolled_at: '2026-12-05T14:12:00Z',
        last_seen_at: '2026-12-06T00:55:00Z',
        status: 'online',
      },
      {
        id: 'demo-agent-2',
        host_id: 'win-dc-02.corp.internal',
        hostname: 'win-dc-02',
        os_target: 'windows_amd64',
        agent_version: '2.2.0',
        enrolled_at: '2026-12-05T16:30:00Z',
        last_seen_at: '2026-12-06T00:55:00Z',
        status: 'online',
      },
    ],
    aiEngine: {
      provider: 'vllm',
      endpoint_url: 'https://vllm-airgap.corp.internal:8000/v1',
      model_name: 'llama-3.3-70b-instruct-awq',
      secret_ref: 'prod/vllm-api-key',
      has_secret: true,
      allow_private: false,
      pii_masking_enabled: true,
      rag_enabled: true,
    },
    agentFootprint: {
      max_binary_mb: 7.0,
      max_rss_mb: 10.0,
      enrolled_agents: 2,
    },
    notificationChannels: [
      {
        id: 'demo-chan-slack',
        tenant_id: 'default',
        name: 'SRE Critical Alerts (Slack)',
        channel_type: 'slack',
        url: 'https://hooks.slack.com/services/T000/B000/DEMO',
        secret_ref: 'prod/slack-sre-webhook',
        has_secret: true,
        enabled: true,
        last_test_status: 'ok',
        last_tested_at: '2026-12-06T00:40:00Z',
        last_test_detail: 'Delivered test alert card (200 OK)',
      },
      {
        id: 'demo-chan-pd',
        tenant_id: 'default',
        name: 'On-Call PagerDuty',
        channel_type: 'pagerduty',
        url: 'https://events.pagerduty.com/v2/enqueue',
        secret_ref: 'prod/pagerduty-routing-key',
        has_secret: true,
        enabled: true,
        last_test_status: 'ok',
        last_tested_at: '2026-12-06T00:41:00Z',
        last_test_detail: 'Verified Events v2 routing key',
      },
    ],
    secretRefs: [
      'prod/clickhouse',
      'env:ZENVORA_PG_APP_PASSWORD',
      'prod/valkey',
      'prod/seaweedfs',
      'prod/servicenow-oauth',
      'prod/dynatrace-token',
      'env:ZENVORA_ME_API_KEY',
      'prod/snmpv3-auth',
      'prod/ocp-sa-token',
      'prod/redfish-ro',
      'prod/vllm-api-key',
      'prod/slack-sre-webhook',
      'prod/pagerduty-routing-key',
    ],
    retentionPolicy: {
      tenant_id: 'default',
      metrics_raw_days: 30,
      metrics_rollup_days: 365,
      logs_days: 30,
      traces_days: 14,
      audit_days: 365,
      updated_by: 'admin@zenvora.local',
      updated_at: '2026-12-06T00:00:00Z',
    },
  };
}
