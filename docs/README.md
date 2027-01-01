# Zenvora Documentation Index (`PLAT-17`, `DOC-01`, `DOC-02`)

Canonical entry point for Zenvora architecture, security, deployment, operations, connector, and validation documentation.

---

## Quick Navigation

| Area | Directory / File | Contents |
|---|---|---|
| **Architecture Decision Records** | [adr/](adr/) | Accepted/proposed ADRs (`ADR-001` through `ADR-016`), including SAML disposition ([ADR-001-saml-disposition.md](adr/ADR-001-saml-disposition.md)) |
| **Architecture (Phase 48)** | [architecture/](architecture/) | Current/target architecture, entity/relationship models, ingestion envelope, provenance, freshness, and threat review |
| **Connectors** | [connectors/](connectors/) | Real-system connector deltas ([real-systems-deltas.md](connectors/real-systems-deltas.md)) |
| **Deployment** | [deployment/](deployment/) | DB version matrix ([db-version-matrix.md](deployment/db-version-matrix.md)), HA & air-gap validation ([ha-and-airgap-validation.md](deployment/ha-and-airgap-validation.md)) |
| **Designs & Specs** | [designs/](designs/) | Live design docs, drift reports, site-collector, storage reliability, TCO benchmarks, hosted readiness, enrollment |
| **Implementation (Phase 49)** | [implementation/](implementation/) | Contract-to-code matrix, benchmarks, capacity guidance, TCO results, upgrade/rollback guides, security review |
| **Operations** | [operations/](operations/) | Hosted `lite` deployment guide ([hosted-lite-deployment-guide.md](operations/hosted-lite-deployment-guide.md)) and startup guide ([startup-guide.md](operations/startup-guide.md)) |
| **Runbooks** | [runbooks/](runbooks/) | Platform self-monitoring runbook ([platform-self-monitoring.md](runbooks/platform-self-monitoring.md)) |
| **Security** | [security/](security/) | Threat model ([threat-model.md](security/threat-model.md)), pen-test scope ([pen-test-scope.md](security/pen-test-scope.md)), agent `unsafe` audit ([agent-unsafe-audit.md](security/agent-unsafe-audit.md)), SSRF & `cel-go` sandbox ([phase13-14-sandbox-design.md](security/phase13-14-sandbox-design.md)) |
| **Validation & Status** | [validation/](validation/) | Current status, engineering stabilization report, real-server validation register, pilot/benchmark reports, Phase 20 differentiators gate ([phase-20-differentiators-gate.md](validation/phase-20-differentiators-gate.md)) |

---

## Topic Guides

- **PromQL Compatibility:** [promql-support.md](promql-support.md)
- **AI Model Operations:** [ai-model-ops.md](ai-model-ops.md) *(authored in parallel Phase 19c Plan `19c-01`)*
- **Grafana Datasource Integration:** [integrations/grafana-datasource.md](integrations/grafana-datasource.md) *(authored in parallel Phase 19c Plan `19c-02`)*
- **Onboarding & Sizing:** [onboarding.md](onboarding.md), [sizing.md](sizing.md), [api-testing.md](api-testing.md)
- **Storage Profiles & Inventory:** [storage-profile-spec.md](storage-profile-spec.md), [storage-inventory-design.md](storage-inventory-design.md), [storage-metrics-contract.md](storage-metrics-contract.md), [storage-capacity-and-units.md](storage-capacity-and-units.md), [storage-access-group-mapping.md](storage-access-group-mapping.md), [storage-hitachi-cm-validation.md](storage-hitachi-cm-validation.md)
- **Overview & Progress:** [ARCHITECTURE_AND_PROGRESS.md](ARCHITECTURE_AND_PROGRESS.md), [GOAL_AND_PROGRESS.md](GOAL_AND_PROGRESS.md), [pitch.md](pitch.md), [trademark-check.md](trademark-check.md), [usability-test-script.md](usability-test-script.md)

---

## Enterprise Feature Routers & Docs

Control-plane enterprise capabilities live under `api/app/routers/admin.py` and `api/app/routers/enterprise.py`:

- **`LIC-01` (Offline Licensing):** `GET /api/v1/admin/license` and `POST /api/v1/admin/license/upload` with HMAC-SHA256 verification (`api/app/routers/admin.py:382-403,1709-1717`).
- **`SUP-01` (Support Diagnostics Bundle):** `POST /api/v1/admin/diagnostics/bundle` with recursive PII/secret masking and deterministic byte cap (`api/app/routers/admin.py:38,294,328,1756`).
- **`ADM-01` (Platform Admin & Tenant Management):** `GET/POST /api/v1/admin/tenants` and `PATCH /api/v1/admin/tenants/{tenant_id}` enforcing platform-tenant checks without trusting client headers (`api/app/routers/admin.py:69,1499-1531`).
- **`PLAT-13` (Backup / Retention Status & Enterprise Ops):** Backup status surface exposed via `get_backup_status` (`api/app/routers/admin.py:467,1308,1828`); full multi-target HA/DR validation is tracked in [deployment/ha-and-airgap-validation.md](deployment/ha-and-airgap-validation.md) and [validation/real-server-validation-register.md](validation/real-server-validation-register.md).

---

## Historical Naming Note (`DOC-01`)

Zenvora was previously codenamed **Hummingbird** before rebranding in commits `5df9d94`..`37293af`. Historical references to `Hummingbird` remain in select Phase 48/49 planning and ADR artifacts (for example `docs/adr/ADR-006-canonical-entity-and-relationship-contracts.md` and `docs/implementation/phase-49/phase-48-handoff.md:106`). These are cosmetic legacy names only; all runtime services, binaries, APIs, and schemas use **Zenvora**.
