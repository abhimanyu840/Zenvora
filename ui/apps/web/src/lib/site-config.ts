export const siteConfig = {
  name: 'Zenvora',
  tagline: 'Self-Hosted Enterprise Observability & Correlation Platform',
  description:
    'Zenvora is a lightweight, hybrid, self-hosted enterprise observability and correlation platform that sits on top of Dynatrace, ManageEngine, and ServiceNow CMDB — with deterministic-first RCA and air-gapped AI that never leaves your network.',
  url: process.env.NEXT_PUBLIC_SITE_URL ?? 'https://zenvora.local',
  consoleUrl: process.env.NEXT_PUBLIC_CONSOLE_URL ?? 'http://localhost:5173',
  lastModified: '2026-12-28',
  keywords: [
    'self-hosted observability',
    'enterprise monitoring',
    'root cause analysis',
    'air-gapped AI observability',
    'CMDB correlation',
    'ServiceNow CMDB integration',
    'Dynatrace overlay',
    'ManageEngine integration',
    'Rust monitoring agent',
    'ClickHouse telemetry',
  ],
  highlights: [
    { label: 'Rust Agent Binary', value: '2.75 MiB', detail: 'Static release binary, zero unsafe code' },
    { label: 'Agent Idle Memory', value: '7.36 MiB', detail: 'Direct Win32 and /proc reads' },
    { label: 'Scale Target', value: '10,000 hosts', detail: '~500k metrics/sec on-prem' },
    { label: 'Deployment Modes', value: '3 profiles', detail: 'standard, lite, and openshift' },
  ],
  architecture: [
    {
      layer: 'Host Agent',
      stack: 'Rust',
      summary:
        'Sub-10 MB static binary with bounded SQLite buffering, Ed25519 signature verification for checks and updates, and strict mTLS isolation to the ingestion gateway.',
    },
    {
      layer: 'Ingestion Gateway & Mapper',
      stack: 'Go + gjson + CEL',
      summary:
        'mTLS SPIFFE SAN endpoint (:9443), OTLP gRPC (:4317), OTLP HTTP / Prometheus remote-write / Universal JSON (:4318), and sandboxed CEL mapping profiles.',
    },
    {
      layer: 'Agentless Collectors',
      stack: 'Go',
      summary:
        'Sharded pollers for SNMP, WinRM, SSH, Kubernetes, Cloud, REST APIs, and storage arrays plus passive SNMP trap, syslog, and NetFlow listeners.',
    },
    {
      layer: 'Storage Engine',
      stack: 'ClickHouse + PostgreSQL',
      summary:
        'ClickHouse 26.8 LTS for compressed time-series and rollups, PostgreSQL 19 + pgvector with FORCE ROW LEVEL SECURITY on 88 tables, Valkey relay, Kafka KRaft, and SeaweedFS cold archives.',
    },
    {
      layer: 'Control Plane & Connectors',
      stack: 'Python + FastAPI',
      summary:
        '29 mounted /api/v1/* routers, PromQL SQL compiler, ServiceNow / Dynatrace / ManageEngine connectors, weighted entity resolution, OIDC/SAML, RBAC, and offline exports.',
    },
    {
      layer: 'Deterministic-First AI & RCA',
      stack: 'BFS + Z-Score + Local LLM',
      summary:
        'Topology alert correlation and root-cause analysis execute deterministically first. Optional air-gapped vLLM or Ollama summarizes cited evidence after PII masking.',
    },
  ],
  features: [
    {
      title: 'Unified Multi-Source Topology',
      description:
        'Correlate hosts, services, storage arrays, and CMDB CIs from Zenvora agents, agentless collectors, ServiceNow, Dynatrace, and ManageEngine into one graph with 2D Cytoscape and 3D Babylon.js views.',
    },
    {
      title: 'Deterministic-First Root Cause Analysis',
      description:
        'Upstream BFS traversal, z-score/EWMA anomaly detection, and change-event correlation collapse alert storms into actionable incidents without requiring an external LLM.',
    },
    {
      title: 'Air-Gapped & On-Prem First',
      description:
        'Runs fully disconnected with Helm v2, Podman Compose, an offline bundle builder, and CycloneDX 1.5 SBOM generation. Supports a 2 GiB RAM lite profile without Kafka or SeaweedFS.',
    },
    {
      title: 'Strict Multi-Tenancy by Default',
      description:
        'Every query, Kafka key, Valkey channel, SPIFFE SAN, and PostgreSQL table enforces tenant_id isolation with FORCE ROW LEVEL SECURITY.',
    },
    {
      title: 'Universal Telemetry Ingestion',
      description:
        'Accept OTLP gRPC/HTTP, Prometheus remote-write, and custom JSON payloads mapped via sandboxed cel-go expressions with hard body, cost, and label budgets.',
    },
    {
      title: 'Signed Execution & Hardened Boundaries',
      description:
        'Agents talk only to the gateway over mTLS and never carry database credentials. Server-pushed exec/WASM checks and updates require Ed25519 signature verification.',
    },
  ],
  faqs: [
    {
      question: 'What is Zenvora?',
      answer:
        'Zenvora is a lightweight, hybrid, self-hosted enterprise observability and correlation platform that sits on top of existing tools such as Dynatrace, ManageEngine, and ServiceNow CMDB, keeping all telemetry and AI inside the customer network.',
    },
    {
      question: 'Does Zenvora require a cloud LLM or internet access?',
      answer:
        'No. Alert correlation and root cause analysis run deterministically without any LLM. Optional natural-language summaries use air-gapped vLLM or Ollama models with PII masking and offline template fallback.',
    },
    {
      question: 'How lightweight is the Zenvora host agent?',
      answer:
        'The Rust host agent compiles to a 2.75 MiB static release binary with 7.36 MiB idle RSS, uses zero unsafe code, and communicates exclusively with the ingestion gateway over mTLS.',
    },
    {
      question: 'Which deployment profiles does Zenvora support?',
      answer:
        'Zenvora ships with standard (full stack with Kafka KRaft and SeaweedFS), lite (single-node profile without Kafka or SeaweedFS), and openshift (restricted non-root Helm v2 chart) deployment profiles.',
    },
    {
      question: 'Does Zenvora enforce multi-tenancy?',
      answer:
        'Yes. tenant_id isolation is enforced across PostgreSQL FORCE ROW LEVEL SECURITY tables, ClickHouse leading ORDER BY keys, Kafka partitions, Valkey live relay channels, and FastAPI routers.',
    },
  ],
} as const;
