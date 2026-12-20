import type { ConnectorKind } from '../connectionsApi';

export type IntegrationCatalogCategory =
  | 'servers'
  | 'network'
  | 'cloud'
  | 'tools'
  | 'custom'
  | 'notifications';

export type IntegrationIconId =
  | 'server'
  | 'snmp'
  | 'winrm'
  | 'ssh'
  | 'k8s'
  | 'redfish'
  | 'cloud'
  | 'servicenow'
  | 'dynatrace'
  | 'manageengine'
  | 'json'
  | 'otlp'
  | 'prometheus'
  | 'slack'
  | 'pagerduty'
  | 'teams'
  | 'webhook'
  | 'email';

export type NotificationChannelKind =
  | 'slack'
  | 'pagerduty'
  | 'teams'
  | 'webhook'
  | 'email';

export interface IntegrationCatalogItem {
  id: string;
  category: IntegrationCatalogCategory;
  connectorKind?: ConnectorKind;
  channelType?: NotificationChannelKind;
  name: string;
  valueProp: string;
  setupTime: string;
  iconId: IntegrationIconId;
  readOnlyAccessSummary: string;
  defaultUrlPlaceholder: string;
}

export const INTEGRATION_CATALOG: ReadonlyArray<IntegrationCatalogItem> = [
  // Servers (Agents)
  {
    id: 'linux-agent',
    category: 'servers',
    name: 'Linux Host Agent',
    valueProp:
      'Sub-10 MB static Rust binary collecting CPU, memory, disk, network, and systemd health.',
    setupTime: '~2 min',
    iconId: 'server',
    readOnlyAccessSummary:
      'Reads /proc, /sys, and cgroup counters; outbound mTLS :9443 only; zero inbound ports.',
    defaultUrlPlaceholder: 'https://gateway.zenvora.internal:9443',
  },
  {
    id: 'windows-agent',
    category: 'servers',
    name: 'Windows Host Agent',
    valueProp:
      'Lightweight Win32 service collecting performance counters, services, and Event Log signals.',
    setupTime: '~2 min',
    iconId: 'server',
    readOnlyAccessSummary:
      'Reads Win32 PDH counters and Event Log read-only; outbound mTLS :9443 only; zero inbound ports.',
    defaultUrlPlaceholder: 'https://gateway.zenvora.internal:9443',
  },

  // Network & Devices
  {
    id: 'snmp-v3',
    category: 'network',
    connectorKind: 'snmp',
    name: 'SNMPv3 Network Poller',
    valueProp:
      'Agentless interface counters, BGP/OSPF state, and hardware sensors for switches and routers.',
    setupTime: '~3 min',
    iconId: 'snmp',
    readOnlyAccessSummary:
      'SNMPv3 authPriv/authNoPriv GET/GETBULK on UDP :161; read-only MIB-II/IF-MIB OIDs; zero SNMP SET.',
    defaultUrlPlaceholder: 'https://collector-snmp.internal:9116',
  },
  {
    id: 'winrm-collector',
    category: 'network',
    connectorKind: 'winrm',
    name: 'WinRM Agentless Collector',
    valueProp:
      'Remote Windows Server metrics and service inventory without installing an endpoint agent.',
    setupTime: '~4 min',
    iconId: 'winrm',
    readOnlyAccessSummary:
      'HTTPS WinRM :5986 (TLS) read-only WMI/CIM queries under least-privilege monitoring account.',
    defaultUrlPlaceholder: 'https://winrm-host.corp.internal:5986/wsman',
  },
  {
    id: 'ssh-collector',
    category: 'network',
    connectorKind: 'ssh',
    name: 'SSH Agentless Collector',
    valueProp:
      'Collect Linux/appliance telemetry over SSH when agent installation is restricted.',
    setupTime: '~3 min',
    iconId: 'ssh',
    readOnlyAccessSummary:
      'SSH :22 key-based auth via secret_ref; runs read-only /proc and df/uptime inspection only.',
    defaultUrlPlaceholder: 'https://ssh-bastion.corp.internal:22',
  },
  {
    id: 'kubernetes-cluster',
    category: 'network',
    connectorKind: 'k8s',
    name: 'Kubernetes / OpenShift',
    valueProp:
      'Cluster node, pod, deployment, and namespace topology plus kube-state resource metrics.',
    setupTime: '~3 min',
    iconId: 'k8s',
    readOnlyAccessSummary:
      'Kubernetes API :6443 with ClusterRole get/list/watch on nodes, pods, services, and events only.',
    defaultUrlPlaceholder: 'https://api.cluster.corp.internal:6443',
  },
  {
    id: 'redfish-storage',
    category: 'network',
    connectorKind: 'snmp',
    name: 'Redfish / Storage Arrays',
    valueProp:
      'DMTF Redfish, Hitachi Ops Center, and NetApp ONTAP volume IOPS, latency, and hardware health.',
    setupTime: '~4 min',
    iconId: 'redfish',
    readOnlyAccessSummary:
      'HTTPS :443 GET requests to /redfish/v1/* or vendor REST telemetry endpoints; zero write calls.',
    defaultUrlPlaceholder: 'https://redfish-san-01.corp.internal/redfish/v1',
  },

  // Cloud
  {
    id: 'cloud-aws',
    category: 'cloud',
    connectorKind: 'cloud',
    name: 'AWS CloudWatch & EC2',
    valueProp:
      'Ingest EC2, RDS, ALB, and CloudWatch metrics plus VPC/account topology metadata.',
    setupTime: '~4 min',
    iconId: 'cloud',
    readOnlyAccessSummary:
      'Read-only IAM role/credentials via secret_ref (cloudwatch:GetMetricData, ec2:Describe*); no mutating scopes.',
    defaultUrlPlaceholder: 'https://monitoring.us-east-1.amazonaws.com',
  },
  {
    id: 'cloud-azure',
    category: 'cloud',
    connectorKind: 'cloud',
    name: 'Azure Monitor',
    valueProp:
      'Collect Azure VM, AKS, and App Service metrics with Resource Graph dependency tags.',
    setupTime: '~4 min',
    iconId: 'cloud',
    readOnlyAccessSummary:
      'Azure Monitor Reader role via secret_ref over HTTPS :443; read-only metrics and resource metadata.',
    defaultUrlPlaceholder: 'https://management.azure.com',
  },
  {
    id: 'cloud-gcp',
    category: 'cloud',
    connectorKind: 'cloud',
    name: 'Google Cloud Monitoring',
    valueProp:
      'Pull Compute Engine, GKE, and Cloud SQL time-series and asset inventory labels.',
    setupTime: '~4 min',
    iconId: 'cloud',
    readOnlyAccessSummary:
      'roles/monitoring.viewer & roles/cloudasset.viewer via secret_ref over HTTPS :443; zero write access.',
    defaultUrlPlaceholder: 'https://monitoring.googleapis.com',
  },

  // Existing Tools
  {
    id: 'tool-servicenow',
    category: 'tools',
    connectorKind: 'servicenow',
    name: 'ServiceNow CMDB',
    valueProp:
      'Sync business services, CI relationships, and change windows to enrich RCA blast radius.',
    setupTime: '~5 min',
    iconId: 'servicenow',
    readOnlyAccessSummary:
      'HTTPS :443 Table API GET on cmdb_ci, cmdb_rel_ci, and change_request; read-only OAuth/token via secret_ref.',
    defaultUrlPlaceholder: 'https://instance.service-now.com',
  },
  {
    id: 'tool-dynatrace',
    category: 'tools',
    connectorKind: 'dynatrace',
    name: 'Dynatrace',
    valueProp:
      'Correlate Smartscape topology, services, and problems alongside Zenvora host & network signals.',
    setupTime: '~3 min',
    iconId: 'dynatrace',
    readOnlyAccessSummary:
      'HTTPS :443 API v2 GET (entities.read, metrics.read, problems.read) via secret_ref; zero config writes.',
    defaultUrlPlaceholder: 'https://dynatrace.corp.internal/e/prod',
  },
  {
    id: 'tool-manageengine',
    category: 'tools',
    connectorKind: 'manageengine',
    name: 'ManageEngine OpManager',
    valueProp:
      'Import managed devices, interface monitors, and alarm state into unified topology.',
    setupTime: '~3 min',
    iconId: 'manageengine',
    readOnlyAccessSummary:
      'HTTPS :8061 REST GET calls for devices, interfaces, and alarms using read-only API key in secret_ref.',
    defaultUrlPlaceholder: 'https://opmanager.corp.internal:8061',
  },

  // Custom Data
  {
    id: 'custom-json',
    category: 'custom',
    name: 'Custom JSON API / Push',
    valueProp:
      'Point-and-click field mapping from any REST JSON payload or webhook push into time-series metrics.',
    setupTime: '~3 min',
    iconId: 'json',
    readOnlyAccessSummary:
      'Outbound HTTPS GET polling or inbound :4318 JSON push capped at 16 MiB and 16 labels/metric.',
    defaultUrlPlaceholder: 'https://api.internal.corp/v1/metrics',
  },
  {
    id: 'custom-otlp',
    category: 'custom',
    connectorKind: 'otlp',
    name: 'OpenTelemetry (OTLP)',
    valueProp:
      'Receive OTLP gRPC (:4317) and OTLP HTTP (:4318) metrics, logs, and traces directly.',
    setupTime: '~2 min',
    iconId: 'otlp',
    readOnlyAccessSummary:
      'Inbound OTLP gRPC :4317 / HTTP :4318 with tenant header & TLS; bounded batch sizes enforced.',
    defaultUrlPlaceholder: 'https://gateway.zenvora.internal:4318/v1/metrics',
  },
  {
    id: 'custom-prometheus',
    category: 'custom',
    name: 'Prometheus Remote-Write',
    valueProp:
      'Accept Prometheus remote_write streams or scrape /metrics exporters with tenant isolation.',
    setupTime: '~2 min',
    iconId: 'prometheus',
    readOnlyAccessSummary:
      'Inbound remote_write POST on :4318 or read-only HTTP GET /metrics scrape; zero target mutation.',
    defaultUrlPlaceholder: 'https://gateway.zenvora.internal:4318/api/v1/write',
  },

  // Notifications
  {
    id: 'notify-slack',
    category: 'notifications',
    channelType: 'slack',
    name: 'Slack',
    valueProp:
      'Deliver firing and resolved incident summaries to team Slack channels via incoming webhooks.',
    setupTime: '~1 min',
    iconId: 'slack',
    readOnlyAccessSummary:
      'Outbound HTTPS POST to Slack webhook URL stored in secret_ref; SSRF-pinned; no workspace read scopes.',
    defaultUrlPlaceholder: 'https://hooks.slack.com/services/T000/B000/XXX',
  },
  {
    id: 'notify-pagerduty',
    category: 'notifications',
    channelType: 'pagerduty',
    name: 'PagerDuty',
    valueProp:
      'Trigger and auto-resolve PagerDuty Events v2 incidents with RCA root-cause context.',
    setupTime: '~2 min',
    iconId: 'pagerduty',
    readOnlyAccessSummary:
      'Outbound HTTPS POST to events.pagerduty.com with routing key in secret_ref; no incident read access.',
    defaultUrlPlaceholder: 'https://events.pagerduty.com/v2/enqueue',
  },
  {
    id: 'notify-teams',
    category: 'notifications',
    channelType: 'teams',
    name: 'Microsoft Teams',
    valueProp:
      'Post adaptive alert cards with severity badges and deep links into Microsoft Teams channels.',
    setupTime: '~2 min',
    iconId: 'teams',
    readOnlyAccessSummary:
      'Outbound HTTPS POST to Teams webhook URL; SSRF-checked; zero Graph API directory permissions.',
    defaultUrlPlaceholder: 'https://outlook.office.com/webhook/xxx',
  },
  {
    id: 'notify-webhook',
    category: 'notifications',
    channelType: 'webhook',
    name: 'Generic Webhook',
    valueProp:
      'Send signed JSON alert payloads to internal automation runners, ITSM, or SOAR endpoints.',
    setupTime: '~2 min',
    iconId: 'webhook',
    readOnlyAccessSummary:
      'Outbound HTTPS POST with optional HMAC secret_ref; connect-time SSRF pinning blocks metadata IPs.',
    defaultUrlPlaceholder: 'https://automation.corp.internal/hooks/zenvora',
  },
  {
    id: 'notify-email',
    category: 'notifications',
    channelType: 'email',
    name: 'Email (SMTP Relay)',
    valueProp:
      'Dispatch formatted alert digests and incident notifications over your on-prem SMTP relay.',
    setupTime: '~2 min',
    iconId: 'email',
    readOnlyAccessSummary:
      'Outbound TLS SMTP submission using credentials in secret_ref; send-only, zero mailbox read access.',
    defaultUrlPlaceholder: 'https://smtp-relay.corp.internal',
  },
];

export function getCatalogByCategory(
  category: IntegrationCatalogCategory,
): ReadonlyArray<IntegrationCatalogItem> {
  return INTEGRATION_CATALOG.filter((item) => item.category === category);
}
