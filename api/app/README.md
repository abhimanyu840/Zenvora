# Control Plane App (`api/app`)

## Overview

Core FastAPI application package implementing Zenvora's control-plane HTTP entrypoint, environment configuration, authentication/SSO/JIT enrollment, RBAC authorization, append-only tenant audit logging, ClickHouse telemetry storage, SSRF protection, pointer-only secret validation, stateless alert rule evaluation, deterministic SLO/capacity/change analytics, offline PDF/CSV export, bulk storage CSV validation, and declarative telemetry mapping presets.

## Interface

### Child Packages
- [promql](./promql/README.md) — PromQL lexer, parser, and ClickHouse SQL compiler.
- [routers](./routers/README.md) — 29 mounted FastAPI router modules exposing `/api/v1/*` endpoints.
- [services](./services/README.md) — Backend health probe and workspace-status sanitization services.

### Core Modules (15 Python files)
- **`__init__.py`** — package marker (`"Zenvora FastAPI control plane package."`).
- **`main.py`** — FastAPI factory and ASGI entrypoint:
  - `create_app(settings: Settings | None = None) -> FastAPI` ([main.py:51-185](./main.py#L51-L185)), module singleton `app` ([main.py:188](./main.py#L188)).
  - Operational endpoints: `GET /healthz` ([main.py:132-134](./main.py#L132-L134)), `GET /readyz` ([main.py:136-179](./main.py#L136-L179)), `GET /metrics` ([main.py:181-183](./main.py#L181-L183)).
  - Mounts all 29 routers from `app.routers` ([main.py:71-99](./main.py#L71-L99)), adds `CORSMiddleware` ([main.py:57-69](./main.py#L57-L69)), `request_id_middleware` ([main.py:101-107](./main.py#L101-L107)), `validation_error_handler` ([main.py:109-119](./main.py#L109-L119)), and `unhandled_exception_handler` ([main.py:121-130](./main.py#L121-L130)).
- **`config.py`** — environment configuration:
  - `VALID_DEPLOYMENT_PROFILES = ("lite", "standard", "distributed")` ([config.py:10](./config.py#L10)), `profile_capabilities(profile)` ([config.py:27-80](./config.py#L27-L80)).
  - `Settings` dataclass (`from_env()`) ([config.py:106-195](./config.py#L106-L195)) and `get_settings()` ([config.py:198-199](./config.py#L198-L199)).
- **`auth.py`** — Bearer SHA-256, OIDC JWT/JWKS, and SAML 2.0 XML-DSig auth:
  - `AuthContext`, `TokenVerifier`, `JwtVerifier`, `SamlVerifier` ([auth.py:42-62](./auth.py#L42-L62)).
  - `OidcValidationError`, `SamlValidationError` ([auth.py:34-39](./auth.py#L34-L39)).
  - `PostgresTokenVerifier` ([auth.py:102-177](./auth.py#L102-L177)), `OidcTokenVerifier` ([auth.py:180-268](./auth.py#L180-L268)), `verify_saml_assertion(...)` ([auth.py:271-442](./auth.py#L271-L442)), `StaticSamlVerifier` ([auth.py:445-468](./auth.py#L445-L468)).
  - `hash_bearer_token`, `get_token_verifier`, `get_oidc_verifier`, `get_saml_verifier`, `get_current_tenant` ([auth.py:492-582](./auth.py#L492-L582)).
- **`rbac.py`** — role and permission enforcement:
  - `VALID_ROLES`, `ROLE_PERMISSIONS`, `ALL_PERMISSIONS` ([rbac.py:12-96](./rbac.py#L12-L96)).
  - `require_role(*allowed_roles)` ([rbac.py:99-119](./rbac.py#L99-L119)), `require_permission(permission)` ([rbac.py:122-139](./rbac.py#L122-L139)), `team_scope_filter(auth)` ([rbac.py:142-146](./rbac.py#L142-L146)).
- **`audit.py`** — append-only tenant audit logger:
  - `AuditLogger` Protocol ([audit.py:17-26](./audit.py#L17-L26)), `append_audit_log(...)` ([audit.py:67-117](./audit.py#L67-L117)), `PostgresAuditLogger` ([audit.py:120-143](./audit.py#L120-L143)), `get_audit_logger(...)` ([audit.py:146-147](./audit.py#L146-L147)).
- **`jit.py`** — IdP Just-in-Time user provisioning:
  - `JitUserResult` ([jit.py:17-23](./jit.py#L17-L23)), `resolve_role_and_teams(...)` ([jit.py:26-63](./jit.py#L26-L63)), `ensure_jit_user(...)` ([jit.py:66-159](./jit.py#L66-L159)).
- **`ssrf.py`** — SSRF-safe DNS/IP validation and pinning:
  - `SSRFValidationError` ([ssrf.py:12-13](./ssrf.py#L12-L13)), `PinnedTarget` ([ssrf.py:27-37](./ssrf.py#L27-L37)).
  - `scrub_url_userinfo`, `ensure_no_url_userinfo`, `resolve_and_pin_url`, `validate_webhook_url` ([ssrf.py:40-193](./ssrf.py#L40-L193)).
- **`secrets.py`** — pointer-only secret reference validation:
  - `validate_secret_ref(raw_value: str) -> str` ([secrets.py:17-64](./secrets.py#L17-L64)).
- **`storage.py`** — ClickHouse telemetry queries and models:
  - Models: `MetricPoint`, `LogEntry`, `LogSummary`, `LogHistogramBucket`, `LogFacets`, `LogQueryResult`, `TraceSummary`, `TraceSpan`, `TraceListResult`, `HostStatus`, `HostSummary` ([storage.py:138-263](./storage.py#L138-L263)).
  - `TelemetryStorage` Protocol ([storage.py:266-320](./storage.py#L266-L320)), `ClickHouseTelemetryStorage` ([storage.py:323-1067](./storage.py#L323-L1067)), `get_telemetry_storage(...)` ([storage.py:1070-1073](./storage.py#L1070-L1073)).
- **`evaluator.py`** — stateless alert rule evaluator loop:
  - `EvaluatedIncident` ([evaluator.py:57-65](./evaluator.py#L57-L65)), `evaluate_once(...)` ([evaluator.py:508-757](./evaluator.py#L508-L757)), `run_loop()` ([evaluator.py:760-781](./evaluator.py#L760-L781)).
- **`service_health_math.py`** — pure-Python deterministic SLO/capacity/change analytics:
  - Types: `SliIndicator`, `SliComparator`, `BudgetStatus`, `ForecastStatus`, `MatchScope`, `SliEvaluation`, `ErrorBudgetResult`, `ForecastPoint`, `CapacityForecast`, `ChangeCorrelation` ([service_health_math.py:16-135](./service_health_math.py#L16-L135)).
  - Functions: `student_t_95`, `compute_sli`, `compute_error_budget`, `compute_capacity_forecast`, `format_correlation_annotation`, `correlate_incidents_with_changes` ([service_health_math.py:58-662](./service_health_math.py#L58-L662)).
- **`pdf_writer.py`** — zero-dependency offline PDF-1.4 and formula-safe CSV writer:
  - Constants: `MAX_REPORT_BYTES = 2 * 1024 * 1024`, `MAX_REPORT_ROWS = 5000`, `FORMULA_PREFIX_RE` ([pdf_writer.py:21-24](./pdf_writer.py#L21-L24)).
  - `PdfTableSection`, `sanitize_csv_cell`, `build_csv_bytes`, `escape_pdf_text`, `build_offline_pdf` ([pdf_writer.py:48-484](./pdf_writer.py#L48-L484)).
- **`storage_csv_import.py`** — bulk storage source CSV parser/validator:
  - Constants: `MAX_CSV_BYTES = 512 * 1024`, `MAX_CSV_ROWS = 500`, `REQUIRED_CSV_HEADERS`, `FORBIDDEN_SECRET_HEADERS`, `VALID_AUTH_TYPES`, `VALID_SOURCE_LEVELS`, `VALID_CSV_TLS_MODES` ([storage_csv_import.py:14-50](./storage_csv_import.py#L14-L50)).
  - Models: `CsvStorageSourceRow`, `CsvRowError`, `CsvImportResult`; function `parse_and_validate_storage_csv(...)` ([storage_csv_import.py:56-455](./storage_csv_import.py#L56-L455)).
- **`telemetry_presets.py`** — mapping profile schemas, dry-run previewer, and 5 built-in presets:
  - Models: `VendorFamily`, `AuthConfig`, `PaginationConfig`, `MappingRule`, `LabelBudget`, `MappingProfileCreate` ([telemetry_presets.py:9-62](./telemetry_presets.py#L9-L62)).
  - `BUILTIN_PRESETS` (`dmtf-redfish-volume-metrics`, `hitachi-ops-center-analyzer`, `netapp-ontap-rest`, `switch-cisco-nxapi-arista-eapi`, `brocade-fos-rest`) ([telemetry_presets.py:65-205](./telemetry_presets.py#L65-L205)), `preview_mapping_rules(...)` ([telemetry_presets.py:224-285](./telemetry_presets.py#L224-L285)).

## Invariants

- **Tenant Auth & Isolation:**
  - `get_current_tenant` authenticates via Bearer API token (SHA-256 hash via `resolve_api_token()`), OIDC JWT (`RS256`/`ES256`, required `exp`/`iss`/`aud`, valid UUID `tenant_id` claim), or SAML 2.0 assertion (disabled unless `settings.saml_enabled` is true; `get_saml_verifier()` returns `None` by default) and **never** reads `X-Tenant-ID` or query-param tenant overrides ([auth.py:241-256](./auth.py#L241-L256), [auth.py:511-582](./auth.py#L511-L582)). Note: `main.py` CORS `allow_headers` still lists `"X-Tenant-ID"` ([main.py:67](./main.py#L67)).
  - `verify_saml_assertion` uses `defusedxml` to block XXE, requires exactly 1 `<Assertion>` with non-empty `ID` and `ds:Reference/@URI == #<ID>`, verifies SHA-256 digest with `hmac.compare_digest` and RSA-SHA256 XML-DSig signature, and checks `NotBefore`/`NotOnOrAfter`/`AudienceRestriction` ([auth.py:285-415](./auth.py#L285-L415)).
  - `require_role` and `require_permission` tag dependencies with `__authz__ = True`; `team_scope_filter` returns `None` (unrestricted) only for `admin` and `auditor` ([rbac.py:118](./rbac.py#L118), [rbac.py:138](./rbac.py#L138), [rbac.py:142-146](./rbac.py#L142-L146)).
  - `AuditLogger` / `PostgresAuditLogger` enforce tenant RLS (`set_config('app.tenant_id', ...)`), and only define `async def log(...)` — there is no `emit(...)` method ([audit.py:17-26](./audit.py#L17-L26), [audit.py:42-45](./audit.py#L42-L45), [audit.py:120-143](./audit.py#L120-L143)).
  - `ensure_jit_user` sets `app.tenant_id`, preserves existing user role/teams on return logins, and resolves highest-rank role (`viewer` < `auditor` < `operator` < `admin`) only on initial enrollment ([jit.py:9-14](./jit.py#L9-L14), [jit.py:76-129](./jit.py#L76-L129)).
- **SSRF & Secret Hygiene:**
  - `ssrf.py` unconditionally blocks link-local, cloud metadata (`169.254.0.0/16`, `fd00:ec2::254/128`), unspecified, multicast, and IPv4-mapped equivalents even when `allow_private=True`; rejects embedded URL userinfo (`@`) and disallowed schemes; pins all resolved IPs ([ssrf.py:16-22](./ssrf.py#L16-L22), [ssrf.py:56-75](./ssrf.py#L56-L75), [ssrf.py:123-131](./ssrf.py#L123-L131), [ssrf.py:159-167](./ssrf.py#L159-L167)).
  - `validate_secret_ref` rejects whitespace, `\`, `@`, length > 256, traversal segments (`.`, `..`), inline secret patterns (`-----begin`, `bearer `, `sk-`, `ghp_`, `akia`, `password=`, `secret=`, `api_key=`, JWT regex), and requires `vault://<mount>/<key>`, `<mount>/<key>`, or `env:ZENVORA_[A-Z0-9_]+` ([secrets.py:12-64](./secrets.py#L12-L64)).
  - `validation_error_handler` strips `input` values when `"secret"` appears in error `loc` ([main.py:114-118](./main.py#L114-L118)).
  - `storage_csv_import.py` rejects plaintext secret headers (`password`, `passwd`, `token`, `secret`, `api_key`, `client_secret`, `private_key`), disallows `insecure_expiring` TLS mode, enforces `MAX_CSV_BYTES = 512 KiB`, `MAX_CSV_ROWS = 500`, interval bounds `30..86400`, and deduplicates `(site, name)` ([storage_csv_import.py:14-50](./storage_csv_import.py#L14-L50), [storage_csv_import.py:109](./storage_csv_import.py#L109), [storage_csv_import.py:178-192](./storage_csv_import.py#L178-L192), [storage_csv_import.py:409-428](./storage_csv_import.py#L409-L428)).
- **Bounded Resources & Safe Serialization:**
  - `ClickHouseTelemetryStorage` uses an `asyncio.Semaphore(8)` with 2.0s acquire timeout returning HTTP 503 (`Retry-After: 2`), `max_memory_usage=512 MiB`, `max_execution_time=20`, `max_threads=4`, `max_result_rows=1_000_000`, `result_overflow_mode="throw"`, trace `LIMIT 2000`, trace list `limit <= 200`, and log facet `LIMIT 100` ([storage.py:326-375](./storage.py#L326-L375), [storage.py:619-628](./storage.py#L619-L628), [storage.py:945](./storage.py#L945), [storage.py:1061](./storage.py#L1061)).
  - Note: `ClickHouseTelemetryStorage._execute_raw_sync` opens/closes a fresh ClickHouse client per call without the semaphore or the `settings={...}` resource caps applied by `_get_client()` ([storage.py:444-458](./storage.py#L444-L458)).
  - `pdf_writer.py` enforces `MAX_REPORT_BYTES = 2 MiB` and `MAX_REPORT_ROWS = 5000`, escapes PDF `\`, `(`, `)` and strips control bytes (`< 0x20`, `0x7F`), and prefixes CSV formula triggers (`=`, `+`, `-`, `@`, `\t`, `\r`) with `'` ([pdf_writer.py:21-24](./pdf_writer.py#L21-L24), [pdf_writer.py:58-73](./pdf_writer.py#L58-L73), [pdf_writer.py:112-137](./pdf_writer.py#L112-L137)).
  - `telemetry_presets.py` caps `LabelBudget` to `max_labels <= 16` and `max_value_bytes <= 128`, `MappingProfileCreate.mapping_rules <= 128`, `PaginationConfig.max_pages <= 100`, and preview sampling at 200 items ([telemetry_presets.py:37](./telemetry_presets.py#L37), [telemetry_presets.py:50-52](./telemetry_presets.py#L50-L52), [telemetry_presets.py:61](./telemetry_presets.py#L61), [telemetry_presets.py:244](./telemetry_presets.py#L244)).
- **Deterministic Analytics & Alert Evaluation:**
  - `service_health_math.py` never fabricates missing data: empty/non-finite inputs return `observed_pct=None` / `status="no_data"`; capacity regression requires `>= 6` points over `>= 0.25` days (`6` hours) or returns `"insufficient_data"` ([service_health_math.py:160-168](./service_health_math.py#L160-L168), [service_health_math.py:370-399](./service_health_math.py#L370-L399)).
  - `evaluator.py` suppresses hosts in active `maintenance_windows` or `alert_silences`, supports `open_box_correlation_mode` (`off`, `shadow`, `active`), re-validates outbound webhook URLs via `validate_webhook_url` immediately before POSTing, and skips `email` channel types ([evaluator.py:363-369](./evaluator.py#L363-L369), [evaluator.py:426-505](./evaluator.py#L426-L505), [evaluator.py:641-649](./evaluator.py#L641-L649), [evaluator.py:729-733](./evaluator.py#L729-L733)).
  - `config.py` validates `ZENVORA_DEPLOYMENT_PROFILE` strictly against `lite`, `standard`, `distributed` (raising `ValueError` otherwise), while invalid `ZENVORA_OPEN_BOX_CORRELATION_MODE` silently falls back to `"off"` ([config.py:13-24](./config.py#L13-L24), [config.py:87-91](./config.py#L87-L91)).
  - `config.py` defines dev default credentials (`dev_app_pw`, `dev_ch_pw`) when env vars are unset ([config.py:139-147](./config.py#L139-L147)).

## Side Effects

- **PostgreSQL:** `auth.py` calls `resolve_api_token(...)` and queries `roles`; `audit.py` inserts into `audit_logs`; `jit.py` reads `idp_group_mappings` and reads/inserts/updates `users`; `evaluator.py` calls `list_active_tenant_ids()`, reads `alert_rules`/`webhook_targets`/`maintenance_windows`/`alert_silences`/`host_metadata`, mutates correlation tables via `ai.correlation`, and updates `alert_rules.last_eval_*` / `last_triggered_at`; `main.py:/readyz` executes `SELECT 1` on Postgres.
- **ClickHouse:** `storage.py` queries `metrics_samples`, `metrics_series`, `logs`, and `otel_traces`; `evaluator.py` queries `metrics_samples` and `metrics_series`; `main.py:/readyz` executes `SELECT 1`.
- **Network / DNS / Valkey:** `ssrf.py` performs DNS resolution via `socket.getaddrinfo`; `auth.py:OidcTokenVerifier` fetches remote JWKS when `jwks_url` is set; `evaluator.py` POSTs incident payloads to SSRF-validated webhook URLs (`timeout=5.0`); `main.py:/readyz` opens a raw TCP socket to Valkey and sends `PING`.
- **Logging & Signal Handling:** `main.py` logs unhandled exceptions with `request_id`; `evaluator.py` registers `SIGINT`/`SIGTERM` handlers in `run_loop()` (catching `NotImplementedError` on Windows) and logs shadow-mode diffs and webhook errors.

## Verification

Run control-plane API tests from repository root with:

```powershell
$env:PYTHONPATH = ".;api"
python -m pytest api/tests -q
```

*(Note: Not executed during documentation bootstrap because no shell tool was available in this worker session.)*
