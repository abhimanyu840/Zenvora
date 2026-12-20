export const APP_VERSION = '0.2.0';

export type HelpGuideSectionId =
  | 'getting-started'
  | 'add-servers'
  | 'alerts'
  | 'problems'
  | 'integrations'
  | 'admin'
  | 'security-and-data'
  | 'glossary'
  | 'faq'
  | 'scope';

export interface HelpGuideSection {
  readonly id: HelpGuideSectionId;
  readonly title: string;
  readonly summary: string;
  readonly keywords: readonly string[];
  readonly paragraphs: readonly string[];
  readonly steps: readonly string[];
  readonly relatedRoute: string;
  readonly relatedLabel: string;
}

export interface HelpFaqItem {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
  readonly keywords: readonly string[];
}

export interface ChangelogRelease {
  readonly version: string;
  readonly codename: string;
  readonly date: string;
  readonly summary: string;
  readonly categories: readonly {
    readonly label: string;
    readonly items: readonly string[];
  }[];
}

export function getHelpGuideSections(brandName = 'Zenvora'): readonly HelpGuideSection[] {
  return [
  {
    id: 'getting-started',
    title: 'Getting started',
    summary:
      'Orient yourself on Home, switch between Live and Sample Data modes, and navigate core observability workflows.',
    keywords: ['home', 'overview', 'tour', 'onboarding', 'checklist', 'quick start', 'metrics', 'dashboards', 'reports', 'slos'],
    paragraphs: [
      'Home brings together fleet health, open problems, data freshness, and your workspace setup checklist in one view.',
      'Use the left navigation rail or press Ctrl/Cmd+K at any time to jump directly to servers, metrics, logs, problems, dashboards, or SLOs.',
    ],
    steps: [
      'Check the Health Strip on Home to confirm servers are reporting and data is flowing.',
      'Open Servers & Devices to inspect CPU, memory, disk, and process telemetry for individual hosts.',
      'Use Metrics, Dashboards, Reports, and Service Health (SLOs) to track trends and uptime targets.',
    ],
    relatedRoute: '#/home',
    relatedLabel: 'Open Home',
  },
  {
    id: 'add-servers',
    title: 'Add servers',
    summary:
      'Install the sub-10 MB Rust host agent or configure agentless remote monitoring over SNMP, WinRM, SSH, Kubernetes, or Cloud APIs.',
    keywords: ['agent', 'install', 'host', 'server', 'snmp', 'winrm', 'ssh', 'k8s', 'remote monitoring', 'local-json'],
    paragraphs: [
      `${brandName} supports both lightweight host agents (static Rust binary under 10 MB RSS) and sharded Go agentless collectors for devices where software cannot be installed.`,
      'Host agents communicate exclusively with the ingestion gateway over mutual TLS (:9443) and buffer locally in SQLite WAL if the network drops.',
    ],
    steps: [
      'Navigate to Add Data / Integrations and choose Host Agent or Remote Monitoring.',
      'Generate or select an enrollment token scoped to your workspace.',
      'Run the platform install command or register the target IP/credentials in Vault-backed remote polling.',
      'Verify the host transitions to Healthy in Servers & Devices within 30 seconds.',
    ],
    relatedRoute: '#/integrations',
    relatedLabel: 'Set up host or remote monitoring',
  },
  {
    id: 'alerts',
    title: 'Alerts',
    summary:
      'Define PromQL or threshold alert rules, configure sustained evaluation windows, and route notifications to teams.',
    keywords: ['alert', 'rule', 'promql', 'threshold', 'webhook', 'notification', 'severity', 'silencing', 'maintenance'],
    paragraphs: [
      'Alert Rules continuously evaluate incoming metrics using PromQL expressions compiled server-side to ClickHouse SQL with strict tenant isolation.',
      'Sustained evaluation windows (for example, 5 minutes) prevent transient spikes from paging on-call teams.',
    ],
    steps: [
      'Open Alert Rules and select Create alert rule.',
      'Pick a metric expression, threshold, and sustained duration window.',
      'Attach one or more SSRF-safe webhook or email notification channels.',
      'Use Maintenance Windows on Servers & Devices to mute expected reboots or patching.',
    ],
    relatedRoute: '#/alert-rules',
    relatedLabel: 'Open Alert Rules',
  },
  {
    id: 'problems',
    title: 'Problems',
    summary:
      'Investigate correlated incidents, deterministic root-cause analysis (RCA), blast radius, and log/metric evidence.',
    keywords: ['problem', 'incident', 'rca', 'root cause', 'likely cause', 'bfs', 'z-score', 'topology', 'logs'],
    paragraphs: [
      'Related alerts within a 5-minute window and 2-hop topology neighborhood are grouped into a single Problem to reduce alert noise.',
      'Deterministic topology BFS and z-score anomaly detection identify the Likely Cause first, with optional air-gapped LLM summaries citing verified evidence.',
    ],
    steps: [
      'Open Problems to see active incidents sorted by severity and impact.',
      'Click any problem to inspect the Likely Cause, How We Know evidence, and affected service path.',
      'Pivot directly to correlated Logs or Service Map blast radius from the problem detail view.',
    ],
    relatedRoute: '#/problems',
    relatedLabel: 'Open Problems',
  },
  {
    id: 'integrations',
    title: 'Integrations',
    summary:
      'Connect ServiceNow CMDB, Dynatrace, ManageEngine, OTLP, Prometheus remote-write, and custom Universal JSON sources.',
    keywords: ['servicenow', 'cmdb', 'dynatrace', 'manageengine', 'otlp', 'prometheus', 'json', 'collector', 'merge', 'duplicate'],
    paragraphs: [
      `${brandName} sits on top of your existing observability and ITSM tools without requiring a rip-and-replace migration.`,
      'Weighted entity resolution reconciles hosts discovered across agents, CMDB, and external monitoring tools and flags possible duplicate servers for review.',
    ],
    steps: [
      'Open Add Data / Integrations to configure read-only ServiceNow, Dynatrace, or ManageEngine connectors.',
      'Use OTLP (:4317/:4318), Prometheus /api/v1/write, or Universal JSON mapping rules for custom telemetry.',
      'Check Service Map Inventory Check to review monitored servers missing from CMDB or duplicate merge candidates.',
    ],
    relatedRoute: '#/integrations',
    relatedLabel: 'Set up host or remote monitoring',
  },
  {
    id: 'admin',
    title: 'Admin',
    summary:
      'Manage workspace users, RBAC roles, SSO/SAML providers, data retention, immutable audit logs, and diagnostics bundles.',
    keywords: ['admin', 'rbac', 'role', 'viewer', 'operator', 'auditor', 'sso', 'oidc', 'saml', 'audit', 'diagnostics', 'license'],
    paragraphs: [
      'Workspaces enforce four-role RBAC: Viewer (read-only), Operator (integrations, rules, incident actions), Auditor (read-only + audit log), and Admin (full configuration).',
      'Every administrative action, token issuance, and diagnostics bundle export is recorded in the immutable PostgreSQL audit log.',
    ],
    steps: [
      'Manage team invitations and role assignments under Users & Access.',
      'Configure OIDC or SAML 2.0 single sign-on and review PII masking rules under Data & Privacy.',
      'Inspect compliance history under Audit Log or generate a redacted support bundle under Settings & License.',
    ],
    relatedRoute: '#/admin/users',
    relatedLabel: 'Open Users & Access',
  },
  {
    id: 'security-and-data',
    title: 'Security and data',
    summary:
      'Air-gapped operation, zero external telemetry, PostgreSQL Row-Level Security, mTLS agent isolation, and signed checks.',
    keywords: ['security', 'air-gap', 'rls', 'tenant', 'mtls', 'spiffe', 'ed25519', 'pii', 'redaction', 'privacy', 'vault'],
    paragraphs: [
      'Every table, Kafka topic, Valkey key, and ClickHouse query is scoped by tenant_id with PostgreSQL FORCE ROW LEVEL SECURITY.',
      'Host agents never hold database credentials and talk exclusively to the gateway over mTLS. Server-pushed checks and updates require Ed25519 signature verification.',
      'All AI explanations run locally inside your network with PII masking enabled—no telemetry or prompts ever leave your environment.',
    ],
    steps: [
      'Review tenant isolation and PII masking status in Data & Privacy.',
      'Verify support bundles automatically redact secrets, tokens, and passwords before download.',
      'Use System Status (/help/status) to verify core storage and ingestion components are reachable.',
    ],
    relatedRoute: '#/help/status',
    relatedLabel: 'Check System Status',
  },
  {
    id: 'glossary',
    title: 'Glossary',
    summary:
      'Plain-language definitions for Agent, Remote monitoring, Workspace, Likely cause, Inventory check, PromQL, SLO, and mTLS.',
    keywords: ['glossary', 'terms', 'definitions', 'plain language', 'mtls', 'promql', 'slo', 'cmdb'],
    paragraphs: [
      'The Glossary translates infrastructure and observability terminology into plain language alongside concise technical notes.',
      'Switch to the Glossary tab to filter terms live by keyword.',
    ],
    steps: [
      'Open the Glossary tab in Help.',
      'Type any term (for example, mTLS, PromQL, or Likely cause) into the filter box.',
    ],
    relatedRoute: '#/help/glossary',
    relatedLabel: 'Open Glossary tab',
  },
  {
    id: 'faq',
    title: 'FAQ',
    summary:
      'Answers to common questions about air-gapped deployment, agent resource caps, data retention, RBAC, and support bundles.',
    keywords: ['faq', 'questions', 'air-gap', 'footprint', 'rss', 'retention', 'offline', 'support bundle'],
    paragraphs: [
      'Below are quick answers to the most frequent operational and architectural questions from platform teams and security reviewers.',
    ],
    steps: [
      'Browse the FAQ cards below or use the documentation search bar above to filter questions.',
    ],
    relatedRoute: '#/help/support',
    relatedLabel: 'Open Feedback & Support',
  },
  {
    id: 'scope',
    title: 'Scope',
    summary:
      `Honest boundaries: what ${brandName} promises to deliver well, and what it intentionally leaves to specialized tools.`,
    keywords: ['scope', 'promises', 'non-goals', 'apm', 'siem', 'mdm', 'boundaries'],
    paragraphs: [
      `${brandName} focuses on unified infrastructure observability, fast deterministic root-cause correlation, and strict local data sovereignty.`,
      'It intentionally does not replace code-level APM profilers, browser/mobile RUM, SIEM threat hunting, or endpoint MDM.',
    ],
    steps: [
      'Open the Scope tab to review the three product promises and four explicit non-goals.',
    ],
    relatedRoute: '#/help/scope',
    relatedLabel: 'Open Scope tab',
  },
];
}

export const HELP_GUIDE_SECTIONS: readonly HelpGuideSection[] = getHelpGuideSections();

export const HELP_TOPIC_TO_SECTION: Readonly<Record<string, HelpGuideSectionId>> = {
  home: 'getting-started',
  hosts: 'add-servers',
  problems: 'problems',
  alerts: 'alerts',
  logs: 'problems',
  topology: 'integrations',
  connections: 'integrations',
  admin: 'admin',
  metrics: 'getting-started',
  dashboards: 'getting-started',
  reports: 'getting-started',
  slos: 'getting-started',
};

export function getHelpFaqItems(brandName = 'Zenvora'): readonly HelpFaqItem[] {
  return [
    {
      id: 'air-gap',
      question: `Does ${brandName} require internet access or external cloud services?`,
    answer:
      'No. All UI assets, documentation, charts, alert evaluation, topology correlation, and optional LLM summaries run 100% inside your own network with zero external CDN or telemetry calls.',
    keywords: ['air-gap', 'offline', 'internet', 'cloud', 'external'],
  },
  {
    id: 'agent-footprint',
    question: 'How much CPU and memory does the host agent use?',
    answer:
      'The static Rust agent binary is under 7 MB on disk and enforces a default 10 MB RSS memory cap and 2% CPU cap via self-monitoring.',
    keywords: ['agent', 'cpu', 'memory', 'rss', 'footprint', 'rust'],
  },
  {
    id: 'agentless',
    question: 'Can we monitor devices where we cannot install an agent?',
    answer:
      'Yes. Sharded Go collectors poll SNMP, WinRM, SSH, Kubernetes, Cloud APIs, and custom REST endpoints without installing software on the target machine.',
    keywords: ['agentless', 'remote', 'snmp', 'winrm', 'ssh', 'k8s'],
  },
  {
    id: 'support-bundle',
    question: 'How do I share diagnostics safely without leaking secrets?',
    answer:
      'Workspace administrators can generate a redacted support bundle from Feedback & Support (or Settings & License). The backend strips tokens, passwords, and DSNs before download.',
    keywords: ['support', 'bundle', 'diagnostics', 'redact', 'secrets', 'admin'],
  },
  {
    id: 'rbac-roles',
    question: 'What is the difference between Viewer, Operator, Auditor, and Admin?',
    answer:
      'Viewers can inspect dashboards, servers, metrics, logs, and problems. Operators can also manage integrations, alert rules, and incident states. Auditors have read-only access plus Audit Log visibility. Admins manage users, SSO, privacy, and system settings.',
    keywords: ['rbac', 'roles', 'viewer', 'operator', 'auditor', 'admin'],
  },
];
}

export const HELP_FAQ_ITEMS: readonly HelpFaqItem[] = getHelpFaqItems();

export const CHANGELOG_RELEASES: readonly ChangelogRelease[] = [
  {
    version: '0.2.0',
    codename: 'v2.3 Pilot-Ready & Console UX',
    date: '2026-12-13',
    summary:
      'Offline Help Center, workspace system status, Service Health SLOs, custom dashboards & reports, and pilot-ready operational hardening.',
    categories: [
      {
        label: 'Help, Guidance & Support',
        items: [
          'Added 10-topic offline searchable Help Center with zero external URLs.',
          'Added in-app What\'s New changelog, local-first Feedback & Support export, and role-aware redacted support bundle download.',
          'Added workspace-scoped System Status view (/help/status and /status) backed by live PostgreSQL, ClickHouse, Valkey, and Ingestion probes.',
        ],
      },
      {
        label: 'Dashboards, Reports & Service Health',
        items: [
          'Added Service Health (SLOs), error budgets, capacity forecasts, and change-correlation views.',
          'Added custom dashboards, scheduled reports, and read-only Kiosk/NOC wallboard mode.',
        ],
      },
    ],
  },
  {
    version: 'v2.2',
    codename: 'Universal Telemetry & Custom JSON',
    date: '2026-12-08',
    summary:
      'Schema-flexible ingestion for arbitrary REST/JSON payloads with sandboxed CEL mapping.',
    categories: [
      {
        label: 'Ingestion & Mapping',
        items: [
          'Added shared Go mapper using tidwall/gjson and cost-bounded cel-go expressions (10,000 cost cap).',
          'Added opt-in local-json loopback puller in the Rust host agent and /api/v1/telemetry/* management APIs.',
        ],
      },
    ],
  },
  {
    version: 'v2.1',
    codename: 'Agent Power & Optimization',
    date: '2026-12-06',
    summary:
      'Sub-10 MB agent cadence split, resource self-capping, and live SSE streaming.',
    categories: [
      {
        label: 'Host Agent & Streaming',
        items: [
          'Split 10s fast host metrics from 60s process/service scans with O(N) top-N selection.',
          'Added gateway live.Hub SSE stream with ClickHouse fallback in the Metrics Explorer.',
        ],
      },
    ],
  },
  {
    version: 'v1.0',
    codename: 'Enterprise Observability MVP',
    date: '2026-12-01',
    summary:
      'Core Rust agent, Go mTLS/OTLP gateway, ClickHouse + PostgreSQL RLS storage, CMDB/monitoring connectors, and deterministic-first RCA.',
    categories: [
      {
        label: 'Core Platform',
        items: [
          'Shipped mTLS SPIFFE SAN gateway (:9443), OTLP (:4317/:4318), and Prometheus remote-write.',
          'Shipped ServiceNow, Dynatrace, and ManageEngine connectors with weighted entity resolution.',
          'Shipped deterministic BFS/z-score RCA, PromQL-to-ClickHouse compiler, OIDC/SAML RBAC, Helm chart, and air-gap bundle.',
        ],
      },
    ],
  },
];
