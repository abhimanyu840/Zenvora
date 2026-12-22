# PostgreSQL Migrations

## Overview

Goose SQL migrations (`00001`–`00027`, 27 files) defining Zenvora's multi-tenant control plane, RBAC, SSO/LDAP, alerting, incident/RCA, topology/entity resolution, universal telemetry, storage module, flow policy, event correlation, connector authority, and agent rollout schemas. Across all 27 files, the migrations create **88 tables** (every one with `ENABLE` + `FORCE ROW LEVEL SECURITY`), **8 `SECURITY DEFINER` functions**, **1 trigger function/trigger**, and enable `pgvector` (`vector(768)` with HNSW index). Embedded via `storage.PostgresMigrations` (`storage/embed.go:12`).

## Interface

### Exact Migration Files & DDL Summary

| File | Tables Created | Alters / Functions / Notable Indexes |
|---|---|---|
| `00001_init_core.sql` | `tenants`, `users`, `roles`, `api_tokens`, `audit_logs`, `entities`, `entity_relationships`, `alert_rules`, `incidents`, `connectors`, `rag_documents` (11) | Creates roles `zenvora_migrator` (`BYPASSRLS`) & `zenvora_app` (`NOBYPASSRLS`); `CREATE EXTENSION vector`; HNSW index `idx_rag_documents_hnsw` on `rag_documents(embedding vector_cosine_ops)` (`m=16, ef_construction=64`). |
| `00002_auth_token_lookup.sql` | — | Function `resolve_api_token(TEXT)` (`SECURITY DEFINER`). |
| `00003_alerting_extensions.sql` | `webhook_targets` (1) | Alters `alert_rules` (`operator`, `threshold`, `window_seconds`, `aggregation`) & `incidents` (`rule_id`, `host_id`, `dedup_key`, `acknowledged_at`, `updated_at`); partial unique `idx_incidents_open_dedup`; function `list_active_tenant_ids()` (`SECURITY DEFINER`). |
| `00004_topology_correlation.sql` | `incident_alerts`, `connector_watermarks` (2) | Indexes `idx_entities_tenant_type`, `idx_entity_rel_source`, `idx_entity_rel_target`, `idx_incident_alerts_incident`, `idx_incidents_tenant_status_updated`. |
| `00005_rca_resolution_enterprise.sql` | `rca_results`, `entity_source_records`, `entity_merge_links`, `entity_resolution_candidates`, `sso_providers` (5) | Revokes `UPDATE, DELETE` on `audit_logs` from `zenvora_app`; trigger `trg_audit_logs_immutable` calling `prevent_audit_log_mutation()` (`ERRCODE '42501'`). Indexes `idx_rca_results_tenant_incident`, `idx_entity_source_records_entity`, `idx_entity_merge_links_canonical`, `idx_entity_merge_links_merged`, `idx_entity_res_candidates_status`. |
| `00006_universal_telemetry.sql` | `telemetry_mapping_profiles`, `telemetry_poll_targets`, `json_ingest_endpoints` (3) | Indexes `idx_telemetry_profiles_tenant_family`, `idx_telemetry_targets_tenant_enabled`, `idx_json_ingest_endpoints_tenant_slug`. |
| `00007_saas_connections.sql` | `data_source_connections`, `connector_configs`, `agent_enrollment_tokens`, `ai_engine_configs` (4) | `chk_agent_enrollment_ttl` (`5m`–`24h`); function `consume_enrollment_token(TEXT, TEXT)` (`SECURITY DEFINER`, revokes `PUBLIC`, grants `zenvora_app`). Indexes `idx_data_source_connections_tenant_kind`, `idx_connector_configs_tenant_kind`, `idx_agent_enrollment_tokens_tenant_active`. |
| `00008_api_token_lifecycle.sql` | — | Alters `api_tokens` (`revoked_at`, `last_used_at`, `created_by`); updates `resolve_api_token(TEXT)` to exclude `revoked_at IS NOT NULL`. |
| `00009_user_invites.sql` | `user_invites` (1) | Alters `sso_providers` (`email_domains TEXT[]`) + GIN index `idx_sso_providers_email_domains`; `idx_user_invites_tenant_created`; functions `discover_sso_by_domain(TEXT)` & `resolve_user_invite(TEXT)` (`SECURITY DEFINER`). |
| `00010_host_maintenance_and_metadata.sql` | `maintenance_windows`, `host_metadata` (2) | Alters `agent_enrollment_tokens` (`desired_agent_version`, `update_status`, `update_requested_at`, `update_requested_by`); indexes `idx_maintenance_windows_tenant_ends`, `idx_host_metadata_tenant_host`. |
| `00011_alert_rules_u8.sql` | `alert_silences` (1) | Alters `alert_rules` (10 columns incl. `description`, `runbook_url`, `target_type`, `channel_ids`, `last_eval_*`) & `webhook_targets` (`channel_type`, `config`, `last_test_*`); `idx_alert_silences_tenant_ends`. |
| `00012_problems_u9.sql` | `incident_comments`, `incident_status_history`, `incident_tickets`, `rca_feedback` (4) | Alters `incidents` (`owner`, `muted_until`, `mute_reason`, `is_simulated`) & `rca_results` (`evidence_items`); per-table `(tenant_id, incident_id, created_at)` indexes. |
| `00013_u11_integrations_ux.sql` | `connector_sync_logs`, `tenant_retention_policies` (2) | Alters `connector_configs` (`poll_interval_sec`, `items_synced`, `last_error`); `idx_connector_sync_logs_tenant_connector`. |
| `00014_u12_admin_governance.sql` | `teams`, `tenant_settings`, `licenses` (3) | Alters `tenants` (`quotas`), `users` (`role`, `teams`, `last_active_at`, `token_version`), `api_tokens` (`scopes`, `token_kind`, `owner_user_id`); `idx_teams_tenant`, `idx_licenses_tenant_uploaded`. |
| `00015_u13_dashboards_reports.sql` | `dashboards`, `dashboard_versions`, `dashboard_kiosk_tokens`, `saved_views`, `scheduled_reports`, `report_runs` (6) | Function `resolve_kiosk_token(TEXT)` (`SECURITY DEFINER`); lookup indexes on all 6 tables. |
| `00016_u14_service_health_slos.sql` | `service_definitions`, `service_slos`, `change_events` (3) | Indexes `idx_service_definitions_tenant_updated`, `idx_service_slos_tenant_service`, `idx_change_events_tenant_occurred`. |
| `00017_u20_saas_completeness.sql` | `user_notifications`, `user_preferences` (2) | `idx_user_notifications_tenant_user_read`; alters `saved_views` (`shared_team_ids`, `permission_level`, adds `'team'` visibility), plus adds `tags` and `owner_team` to `alert_rules`, `incidents`, `service_definitions`, `dashboards`. **No `-- +goose Down` section.** |
| `00018_token_scopes_resolve.sql` | — | Function `resolve_api_token_v2(TEXT)` (`SECURITY DEFINER`, returns `scopes JSONB`). |
| `00019_storage_module_s0.sql` | `storage_sites`, `storage_profile_packs`, `storage_sources`, `storage_arrays`, `storage_pools`, `storage_ports`, `storage_access_groups`, `storage_initiators`, `storage_volumes`, `storage_mappings`, `storage_relationships`, `storage_change_events`, `storage_health_states`, `storage_rule_overrides` (14) | **Draft — header warns human security review required before applying to live DB.** `secret_ref`-only creds, `Ed25519` signature metadata, JSONB `octet_length` caps (`4096`/`8192` bytes), 27 tenant-scoped indexes. |
| `00020_jit_and_team_rbac.sql` | `ldap_configs`, `idp_group_mappings` (2) | Alters `teams` (`permissions`) & `users` (`auth_provider`, `external_subject`); partial index `idx_users_external_identity`. |
| `00021_canonical_source_instances_provenance.sql` | `source_instances`, `freshness_states`, `sync_checkpoints` (3) | Alters `entity_source_records` (+11 provenance columns); partial unique `uidx_entity_source_records_instance_ext`; backfills legacy `source_instances` from `entity_source_records`. |
| `00022_phase50_profile_packs_autodiscovery.sql` | `universal_profile_packs`, `autodiscovery_policies`, `autodiscovery_runs`, `discovered_entities_staged` (4) | Tenant/domain/status, site/enabled, started_at, and state indexes. **Note: `tenant_id` lacks FK to `tenants(id)`.** |
| `00023_phase51_flow_policies.sql` | `flow_collector_configs`, `flow_tier_policies`, `flow_tier_archives` (3) | `idx_flow_tier_archives_tenant_window`. **Note: `tenant_id` lacks FK to `tenants(id)`.** |
| `00024_phase52_event_correlation.sql` | `webhook_endpoints`, `open_box_correlation_policies`, `alert_events`, `alert_flapping_state`, `storm_circuit_breakers` (5) | Function `resolve_webhook_endpoint(UUID)` (`SECURITY DEFINER`); partial unique `idx_alert_events_active_dedup`, `idx_alert_events_tenant_status_ingested`, `idx_alert_events_tenant_incident`, `idx_webhook_endpoints_tenant_source`, `idx_open_box_correlation_policies_tenant_enabled`; alters `incidents` (`alert_count`, `correlation_tags`) & `incident_alerts` (`alert_event_id`, `correlation_explanation`). |
| `00025_phase53_connector_authority_cmdb.sql` | `connector_manifests`, `attribute_authority_policies`, `attribute_manual_overrides`, `attribute_conflicts`, `inventory_adapters`, `reconciliation_plans` (6) | Enforces `CHECK (read_only = true)` and `CHECK (arbitrary_sql_forbidden = true)` on `inventory_adapters`; indexes `idx_connector_manifests_tenant_source`, `idx_attribute_manual_overrides_tenant_entity`, `idx_reconciliation_plans_tenant_status`. |
| `00026_agent_rollout_rings.sql` | `agent_rollout_policies` (1) | Alters `agent_enrollment_tokens` (`rollout_ring` in `'canary'`, `'stable'`, `'pinned'`). |
| `00027_entity_relationships_provenance.sql` | — | Alters `entity_relationships` (`is_inferred`, `evidence_type`, `source_instance_id`, `observed_at`, `updated_at`); partial index `idx_entity_rel_source_instance`. |

### `SECURITY DEFINER` Functions (8 total)

- `resolve_api_token(TEXT)` (`00002`, updated `00008`) — pre-RLS API token lookup (non-revoked, unexpired).
- `resolve_api_token_v2(TEXT)` (`00018`) — additive lookup returning `scopes JSONB`.
- `list_active_tenant_ids()` (`00003`) — active tenant enumeration for background workers.
- `consume_enrollment_token(TEXT, TEXT)` (`00007`) — atomic single-use enrollment token consumption.
- `discover_sso_by_domain(TEXT)` (`00009`) — enabled SSO provider lookup by email domain (limit 10).
- `resolve_user_invite(TEXT)` (`00009`) — invite lookup by token hash.
- `resolve_kiosk_token(TEXT)` (`00015`) — single-dashboard kiosk token lookup (non-revoked, unexpired).
- `resolve_webhook_endpoint(UUID)` (`00024`) — pre-RLS inbound webhook metadata & `secret_ref` lookup.

## Invariants

- Every table (88/88) executes `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` with a policy matching `nullif(current_setting('app.tenant_id', true), '')::uuid` against `id` (for `tenants`, `00001_init_core.sql:161-164`) or `tenant_id` (all other 87 tables). Policy names are `tenant_isolation` in `00001`–`00016`, `00019`–`00021`, `00026`, and `<table>_tenant_isolation` in `00017`, `00022`–`00025`.
- `zenvora_app` is `NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE` (`00001_init_core.sql:9`); `audit_logs` is append-only for `zenvora_app` via both revoked privileges and `trg_audit_logs_immutable` (`00005_rca_resolution_enterprise.sql:88-103`).
- Secrets are never stored as raw columns; tables store `secret_ref` / `bind_password_ref` (Vault KVv2 relative path) or SHA-256 `token_hash` only.
- All 8 `SECURITY DEFINER` functions pin `SET search_path = public`.
- Known gaps recorded from DDL:
  - `00017_u20_saas_completeness.sql` has no `-- +goose Down` rollback section.
  - `00022_phase50_profile_packs_autodiscovery.sql` and `00023_phase51_flow_policies.sql` omit `REFERENCES tenants(id)` on `tenant_id`.
  - `00019_storage_module_s0.sql:1-8` is flagged draft / human-review-required before live application (per `AGENTS.md`, human security reviews are deferred to real-server validation).
  - Only `consume_enrollment_token` (`00007:109`) explicitly revokes `EXECUTE` from `PUBLIC`.

## Side Effects

- Creates database roles (`zenvora_migrator`, `zenvora_app`) with dev-default passwords in `00001_init_core.sql:6-9` when absent, enables the `vector` extension, creates/alters 88 tables, grants DML/EXECUTE privileges, attaches RLS policies and triggers.
- `00021_canonical_source_instances_provenance.sql:109-135` performs a data backfill creating `legacy-*` rows in `source_instances` and updating `entity_source_records`.

## Verification

```powershell
cd storage; go test -short ./...
```

(Note: live RLS enforcement tests reside in `storage/postgres/rls_test.go` and require a PostgreSQL instance. Command not executed by this documentation worker.)
