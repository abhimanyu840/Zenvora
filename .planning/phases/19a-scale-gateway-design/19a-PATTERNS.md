# Phase 19a: Scale & Gateway Design - Pattern Map

**Mapped:** 2026-12-20
**Baseline commit:** `ad2a0f7` (with uncommitted v2.2/v2.3 working-tree files noted explicitly below)
**Files analyzed:** 17 primary files/families (plus companion test/wiring files)
**Analogs found:** 16 / 17 (1 partial/no-analog: `gateway/internal/live/valkey.go` RESP2 Pub/Sub relay)

> **Tracked-source gate note:** Several working-tree files from recent uncommitted phases are present on disk as untracked (`??` in `git status --short`), including `gateway/cmd/gateway/listeners.go`, `gateway/cmd/gateway/metrics.go`, `gateway/internal/budget/limiter.go`, `storage/clickhouse/migrations/00003_flows.sql`, `storage/writer/flows_writer.go`, `storage/cmd/writer/metrics.go`, `api/app/routers/flows.py`, `deploy/helm/zenvora/*`, and `scripts/verify-helm-smoke.sh`. Each row below distinguishes **git-tracked** analogs from **in-place / untracked** files modified or mirrored directly.

## File Classification

| New/Modified File | Role | Data Flow | Closest Analog | Git Status of Analog | Match Quality |
|---|---|---|---|---|---|
| `gateway/internal/live/valkey.go` | service / client | pub-sub | `api/app/main.py:157-160` (raw RESP2 socket `PING`) + `gateway/internal/live/hub.go` (`SampleEvent`) | tracked | partial (no Go RESP2 analog) |
| `gateway/internal/live/hub.go` (+ `hub_test.go`) | service / handler | streaming (SSE) | self (in-place modification) | tracked | exact |
| `gateway/internal/auth/bearer.go` (+ `bearer_test.go`) | middleware / auth | request-response | self (in-place modification) | tracked | exact |
| `gateway/internal/budget/limiter.go` | middleware / utility | request-response | self + `gateway/internal/auth/bearer.go:141-144,260-309` (bounded LRU pattern) | self untracked; `bearer.go` tracked | exact (self) / role-match |
| `gateway/internal/ingest/server.go` | controller (gRPC) | streaming / req-res | self + `gateway/internal/otlp/server.go:80-96` (`budget.Acquire` gRPC pattern) | tracked | exact |
| `gateway/internal/otlp/traces.go` (+ `server.go`) | controller (gRPC+HTTP) | request-response | `gateway/internal/otlp/server.go:60-161,383-471` | tracked | exact |
| `gateway/cmd/gateway/listeners.go` (+ `main.go`) | config / router | request-response | self + `gateway/cmd/gateway/main.go:35-298` | `listeners.go` untracked; `main.go` tracked | exact |
| `gateway/cmd/gateway/metrics.go` | observability | request-response | self + `storage/cmd/writer/metrics.go:11-83` + `gateway/cmd/gateway/listeners_test.go:205-239` | untracked (on disk) | exact |
| `storage/clickhouse/migrations/00004_otel_traces.sql` | migration | batch / DDL | `storage/clickhouse/migrations/00002_logs_events.sql` (tracked); `00003_flows.sql` (untracked, 7-day TTL) | `00002` tracked; `00003` untracked | exact |
| `storage/writer/traces_writer.go` (+ `cmd/writer/main.go`, `sink.go`) | service / writer | batch / event-driven | `storage/writer/writer.go:259-262,394-410` (strict UUID) + `storage/writer/flows_writer.go:14-133` (shape) | `writer.go`, `cmd/writer/main.go`, `sink.go` tracked; `flows_writer.go` untracked | exact |
| `api/app/routers/traces.py` (+ `test_traces_api.py`, `rbac.py`, `storage.py`, `main.py`) | controller (REST) | CRUD (read-only) | `api/app/routers/logs.py:1-130` & `api/tests/test_logs_u7.py:1-50` (**NOT** `flows.py`) | tracked | exact |
| `api/app/routers/metrics.py` | controller (SSE proxy) | streaming (SSE) | self (`_relay_gateway_live_stream`, lines 58-108) | tracked | exact |
| `ui/packages/mfe-traces/*` (+ `shell` wiring) | component / store | CRUD (read-only) | `ui/packages/mfe-logs/{package.json,src/index.ts,src/logsApi.ts,src/logs.stylex.ts,src/LogExplorerView.tsx,src/LogExplorerView.test.tsx}` | tracked | exact |
| `deploy/helm/zenvora/templates/gateway*.yaml` (+ `values*.yaml`) | config (Helm) | config | `deploy/helm/zenvora/templates/gateway.yaml` + `api.yaml` + `storage-writer.yaml` | untracked (renamed from deleted `deploy/helm/hummingbird/`) | exact |
| `tests/load/main.go` (+ `load_test.go`) | test / harness | batch / streaming | self + `api/app/routers/promql.py:167-210` | tracked | exact |
| `scripts/run-scale-benchmark.{sh,ps1}` | script | batch | `scripts/verify-phase3-scale.sh` & `scripts/verify-phase3-scale.ps1` | tracked | exact |
| `docs/sizing.md` | docs | n/a | `docs/promql-support.md` | tracked | role-match |

---

## Pattern Assignments

### 1. `gateway/internal/live/valkey.go` (service/client, pub-sub)

**Analog:** No Go Redis/Valkey client exists in `gateway/go.mod:1-35` (verified: only `mapper`, `proto`, `storage`, `snappy`, `uuid`, `pgx/v5`, `franz-go`, `otlp`, `grpc`, `protobuf`). Closest tracked RESP2 reference is `api/app/main.py:157-160`; endpoint env parsing follows `api/app/config.py:21-30`.

**RESP2 wire pattern** (`api/app/main.py:157-160`):
```python
def _check_valkey() -> bool:
    with socket.create_connection((cfg.valkey_host, cfg.valkey_port), timeout=1.5) as s:
        s.sendall(b"*1\r\n$4\r\nPING\r\n")
        return b"PONG" in s.recv(64)
```

**Valkey endpoint env convention** (`api/app/config.py:21-30`):
```python
def _parse_valkey_endpoint() -> tuple[str, int]:
    raw_url = os.environ.get("ZENVORA_VALKEY_URL", "").strip()
    default_host = os.environ.get("ZENVORA_VALKEY_HOST", "127.0.0.1").strip() or "127.0.0.1"
    default_port = int(os.environ.get("ZENVORA_VALKEY_PORT", "6379"))
```

**Wire payload constraint** (`gateway/internal/live/hub.go:25-33`):
```go
// SampleEvent matches the JSON payload consumed by the UI MetricPoint SSE parser.
type SampleEvent struct {
	TenantID   string  `json:"-"`
	Timestamp  string  `json:"timestamp"`
	Value      float64 `json:"value"`
	HostID     string  `json:"host_id"`
	MetricName string  `json:"metric_name"`
	Unit       string  `json:"unit"`
}
```

**Conventions to copy / implement:**
- Zero external Go deps (`net.Conn`, `bufio.Reader`, `io.LimitReader`).
- `SampleEvent.TenantID` has `json:"-"` — define a dedicated wire struct (e.g. `relaySampleMessage`) carrying `tenant_id` explicitly so SSE output to UI remains unchanged.
- Channel naming: `zenvora:live:samples:<tenant_id>`; on `PSUBSCRIBE zenvora:live:samples:*`, reject any message whose JSON `tenant_id` disagrees with the channel suffix or is empty.
- Hard caps: `64 KiB` max frame size on publish & subscribe reader, bounded non-blocking publish queue (drop on stall so ingest never blocks), reconnect backoff (`250ms` -> `5s`).
- Fallback to in-process `TapSink` when `profile == ProfileAll` or Valkey addr is unset (`D-05`).

---

### 2. `gateway/internal/live/hub.go` & `gateway/internal/live/hub_test.go` (service/handler, streaming SSE)

**Analog:** In-place modification of `gateway/internal/live/hub.go` (tracked) and `gateway/internal/live/hub_test.go` (tracked).

**Current constants & structs** (`gateway/internal/live/hub.go:20-47`):
```go
const (
	defaultSubscriberBuffer = 64
	keepaliveInterval       = 15 * time.Second
)

type subscriber struct {
	tenantID   string
	hostID     string
	metricName string
	ch         chan SampleEvent
}

type Hub struct {
	mu          sync.RWMutex
	subscribers map[*subscriber]struct{}
	internalKey string
}
```

**Current tenant fan-out bug / silent drop** (`gateway/internal/live/hub.go:100-109, 138-142`):
```go
	subs := make([]*subscriber, 0, len(h.subscribers))
	for s := range h.subscribers {
		if s.tenantID != "" && s.tenantID != env.GetTenantId() {
			continue
		}
		if s.hostID != "" && s.hostID != env.GetHostId() {
			continue
		}
		subs = append(subs, s)
	}
```
```go
			select {
			case sub.ch <- evt:
			default:
				// Drop when slow subscriber buffer is full so ingest never stalls.
			}
```

**Current HTTP auth path** (`gateway/internal/live/hub.go:159-193`):
```go
		if h.internalKey != "" {
			provided := r.Header.Get("X-Internal-Live-Key")
			if provided != "" {
				if subtle.ConstantTimeCompare([]byte(provided), []byte(h.internalKey)) != 1 {
					http.Error(w, "unauthorized", http.StatusUnauthorized)
					return
				}
				if queryTenantID == "" {
					http.Error(w, "tenant_id is required", http.StatusBadRequest)
					return
				}
				tenantID = queryTenantID
			}
		}
```
```go
			id, err := dualAuth.AuthenticateHTTP(r)
			if err != nil {
				if errors.Is(err, auth.ErrUnauthenticated) {
					http.Error(w, "unauthorized", http.StatusUnauthorized)
					return
				}
				http.Error(w, "auth backend unavailable", http.StatusServiceUnavailable)
				return
			}
			if id.TenantID == "" || (queryTenantID != "" && queryTenantID != id.TenantID) {
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
			tenantID = id.TenantID
```

**Conventions & changes:**
- Replace `subscribers map[*subscriber]struct{}` with `byTenant map[string]map[*subscriber]struct{}` + `totalConns int` for O(tenant) fan-out; remove the empty-`tenantID` wildcard escape at `hub.go:102`.
- Enforce per-tenant (`100`) and global (`2000`) caps atomically under `h.mu.Lock()`, returning `429` + `Retry-After` via `budget.WriteHTTPTooManyRequests`.
- **CRITICAL concurrency safety:** Never close `sub.ch` from a publisher goroutine (causes send-on-closed-channel panic). Use a separate `overflowCh chan struct{}` closed once via `sync.Once` on sustained overflow (`consecDrops >= 100`).
- Emit `event: gap\ndata: {"dropped":<n>}\n\n` via `pendingDrops.Swap(0)` before next flush / keepalive.
- `[HUMAN REVIEW]` Periodic `5m` re-check calling `dualAuth.AuthenticateHTTPNoCache(r)` with a bounded `5s` timeout context (`r.Clone(recheckCtx)`), failing closed with `event: reconnect\ndata: {"reason":"auth_invalid"}\n\n`; hard `30m` max lifetime emitting `event: reconnect\ndata: {"reason":"max_duration"}\n\n`. For `usedInternalKey == true`, re-check `subtle.ConstantTimeCompare` against `h.internalKey`.
- Test pattern (`gateway/internal/live/hub_test.go:17-69`): reuse `stubSink`, `httptest.NewServer(mux)`, and `bufio.NewReader(resp.Body)` reading `: connected\n\n`. Make the 550-client test strictly race-safe (atomics/channels, no unguarded slices) since `go test -race` runs in Linux CI.

---

### 3. `gateway/internal/auth/bearer.go` & `bearer_test.go` (middleware/auth, request-response)

**Analog:** In-place modification of `gateway/internal/auth/bearer.go` (tracked) and `bearer_test.go` (tracked).

**Imports & cache constants** (`gateway/internal/auth/bearer.go:27-33`):
```go
const (
	defaultTokenCacheTTL        = 60 * time.Second
	minTokenCacheTTL            = 1 * time.Second
	maxTokenCacheTTL            = 300 * time.Second
	defaultTokenCacheMaxEntries = 10_000
	tokenCacheTTLEnvVar         = "ZENVORA_TOKEN_CACHE_TTL_SECONDS"
)
```

**Auth entry point to duplicate/factor** (`gateway/internal/auth/bearer.go:166-185`):
```go
func (a *DualAuthenticator) AuthenticateHTTP(r *http.Request) (Identity, error) {
	if r == nil {
		return Identity{}, ErrUnauthenticated
	}
	if r.TLS != nil && len(r.TLS.VerifiedChains) > 0 && len(r.TLS.VerifiedChains[0]) > 0 {
		if tenantID, hostID, err := ParseSpiffeSAN(r.TLS.VerifiedChains[0][0]); err == nil {
			return Identity{
				TenantID: tenantID,
				HostID:   hostID,
				Method:   "mtls",
			}, nil
		}
	}

	token, ok := extractBearerToken(r.Header.Get("Authorization"))
	if !ok {
		return Identity{}, ErrUnauthenticated
	}
	return a.verifyBearer(r.Context(), token)
}
```

**Cache check to bypass** (`gateway/internal/auth/bearer.go:226-258`):
```go
func (a *DualAuthenticator) verifyBearer(ctx context.Context, rawToken string) (Identity, error) {
	sum := sha256.Sum256([]byte(rawToken))
	tokenHash := hex.EncodeToString(sum[:])

	now := time.Now()
	if tenantID, ok := a.lookupCache(tokenHash, now); ok {
		return Identity{
			TenantID: tenantID,
			Method:   "bearer",
		}, nil
	}

	if a.verifier == nil {
		return Identity{}, ErrUnauthenticated
	}

	tenantID, expiresAt, ok, err := a.verifier.VerifyToken(ctx, tokenHash)
	if err != nil {
		return Identity{}, fmt.Errorf("%w: %v", ErrAuthBackend, err)
	}
	if !ok || tenantID == "" {
		return Identity{}, ErrUnauthenticated
	}
	if !expiresAt.IsZero() && !expiresAt.After(now) {
		return Identity{}, ErrUnauthenticated
	}

	a.putCache(tokenHash, tenantID, expiresAt, now)
	return Identity{
		TenantID: tenantID,
		Method:   "bearer",
	}, nil
}
```

**Conventions & changes (`[HUMAN REVIEW]`):**
- Extract `verifyBearer(ctx context.Context, rawToken string, bypassCache bool)` and expose `AuthenticateHTTPNoCache(r *http.Request) (Identity, error)`.
- When `bypassCache == true`: skip `lookupCache`, and on `err != nil`, `!ok`, `tenantID == ""`, or expired, **evict** `tokenHash` via a new `deleteCache(tokenHash)` helper so revoked tokens fail closed everywhere.
- Test analog (`gateway/internal/auth/bearer_test.go:28-47`): reuse `mockTokenVerifier` (`atomic.Int32` call counter, mutable `tokens` map, `err` field) and `sha256Hex`.

---

### 4. `gateway/internal/budget/limiter.go` (middleware/utility, request-response)

**Analog:** In-place modification of `gateway/internal/budget/limiter.go` (currently untracked on disk); LRU/mutex idiom mirrors tracked `gateway/internal/auth/bearer.go:141-144, 260-309`.

**Existing config & `Acquire` pattern** (`gateway/internal/budget/limiter.go:14-40, 127-134, 159-184`):
```go
const (
	DefaultRequestsPerSecond float64 = 200
	DefaultBurst             = 400
	DefaultMaxInFlight       = 32
	DefaultMaxTenants        = 10_000
	DefaultRetryAfterSeconds = 1

	envTenantRPS         = "ZENVORA_TENANT_RPS"
	envTenantBurst       = "ZENVORA_TENANT_BURST"
	envTenantMaxInFlight = "ZENVORA_TENANT_MAX_INFLIGHT"

	tooManyRequestsBody = `{"error":{"code":"rate_limit_exceeded","message":"tenant request budget exceeded"}}`
)
```
```go
	if entry.inFlight >= l.cfg.MaxInFlight {
		l.mu.Unlock()
		return nil, false, l.cfg.RetryAfterSeconds
	}

	if entry.tokens < 1.0 {
		l.mu.Unlock()
		return nil, false, l.cfg.RetryAfterSeconds
	}

	entry.tokens -= 1.0
	entry.inFlight++
	l.mu.Unlock()
```

**429 response helper** (`gateway/internal/budget/limiter.go:208-216`):
```go
func WriteHTTPTooManyRequests(w http.ResponseWriter, retryAfter int) {
	if retryAfter <= 0 {
		retryAfter = DefaultRetryAfterSeconds
	}
	w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusTooManyRequests)
	_, _ = w.Write([]byte(tooManyRequestsBody))
}
```

**Conventions & changes:**
- Keep `Acquire(tenantID)` intact for backward compatibility; add `RejectReason` (`""`, `"rps"`, `"inflight"`, `"cpu_budget"`, `"body_size"`) and `AcquireWithReason(tenantID)`.
- Add `AgentFromEnv()` with higher defaults (`ZENVORA_AGENT_TENANT_RPS=1000`, `ZENVORA_AGENT_TENANT_BURST=2000`, `ZENVORA_AGENT_TENANT_MAX_INFLIGHT=128`).
- Add CPU-ms token bucket (`ZENVORA_TENANT_CPU_MS_PER_SEC=200`) with `AllowCPU(tenantID)` and `ConsumeCPU(tenantID, elapsed)` called around `compiled.Evaluate(...)` in `gateway/internal/jsoningest/handler.go:131`.
- Preserve `sync.Once`-guarded idempotent `release()` and fail-closed empty `tenantID`.

---

### 5. `gateway/internal/ingest/server.go` (controller gRPC, streaming / req-res)

**Analog:** In-place modification of `gateway/internal/ingest/server.go` (tracked); `budget.Limiter` gRPC wiring copies `gateway/internal/otlp/server.go:53-57, 80-96` (tracked).

**Post-auth insertion point** (`gateway/internal/ingest/server.go:67-76`):
```go
func (s *Server) processRequest(ctx context.Context, req *ingestv1.IngestBatchRequest) (uint64, error) {
	env := req.GetEnvelope()
	sanTenantID, sanHostID, err := auth.AuthorizeEnvelope(ctx, env)
	if err != nil {
		return 0, err
	}
	if _, err := NormalizeAndValidateEnvelope(env, sanTenantID, sanHostID, req.GetBatchId(), StrictModeFromEnv()); err != nil {
		return 0, err
	}
```

**gRPC budget pattern to copy** (`gateway/internal/otlp/server.go:85-91`):
```go
	if m.srv.budget != nil {
		release, ok, _ := m.srv.budget.Acquire(id.TenantID)
		if !ok {
			return nil, status.Error(codes.ResourceExhausted, "tenant request budget exceeded")
		}
		defer release()
	}
```

**Test analog** (`gateway/internal/ingest/server_test.go:17-40`): reuse `spySink` and `mTLSPeerCtx(tenantID, hostID)`.

**Conventions & changes:**
- Wire `SetBudgetLimiter(l *budget.Limiter)` strictly **after** `auth.AuthorizeEnvelope` returns verified `sanTenantID`.
- Return `codes.ResourceExhausted` and invoke optional rejection callback `(profile="agent", reason)`.
- Also update body-size defaults across sibling HTTP ingest handlers:
  - `gateway/internal/otlp/server.go:32`: `64 << 20` -> `16 << 20` (env `ZENVORA_OTLP_MAX_BODY_BYTES`)
  - `gateway/internal/promwrite/handler.go:23`: `32 << 20` -> `16 << 20` (env `ZENVORA_PROMWRITE_MAX_BODY_BYTES`; keep `DefaultMaxDecompressedBytes = 64 << 20` at line 25 as Snappy bomb guard)
  - `gateway/internal/jsoningest/handler.go:22`: keep `16 << 20` (env `ZENVORA_JSON_MAX_BODY_BYTES`) + charge CPU-ms around `compiled.Evaluate` at line 131.

---

### 6. `gateway/internal/otlp/traces.go` & `gateway/internal/otlp/server.go` (controller gRPC+HTTP, request-response)

**Analog:** `gateway/internal/otlp/server.go` (tracked) — mirror `LogsService` / `HandleLogsHTTP` / `ingestLogs` verbatim.

**gRPC & HTTP registration pattern** (`gateway/internal/otlp/server.go:59-73`):
```go
func (s *Server) MetricsService() metricsv1.MetricsServiceServer {
	return &metricsGRPCServer{srv: s}
}

func (s *Server) LogsService() logsv1.LogsServiceServer {
	return &logsGRPCServer{srv: s}
}

func (s *Server) RegisterHTTP(mux *http.ServeMux) {
	mux.HandleFunc("/v1/metrics", s.HandleMetricsHTTP)
	mux.HandleFunc("/v1/logs", s.HandleLogsHTTP)
}
```

**HTTP handler reuse** (`gateway/internal/otlp/server.go:143-161`):
```go
func (s *Server) HandleLogsHTTP(w http.ResponseWriter, r *http.Request) {
	id, body, isJSON, release, ok := s.authenticateAndReadHTTP(w, r)
	if !ok {
		return
	}
	if release != nil {
		defer release()
	}
	req := &logsv1.ExportLogsServiceRequest{}
	if err := unmarshalOTLP(body, isJSON, req); err != nil {
		http.Error(w, "invalid OTLP logs payload: "+err.Error(), http.StatusBadRequest)
		return
	}
	if err := s.ingestLogs(r.Context(), id, req); err != nil {
		http.Error(w, "failed to publish logs: "+err.Error(), http.StatusInternalServerError)
		return
	}
	writeOTLPResponse(w, isJSON, &logsv1.ExportLogsServiceResponse{})
}
```

**Anti-spoofing attribute filter** (`gateway/internal/otlp/server.go:445-457`):
```go
func attributesToMap(kvs []*commonv1.KeyValue) map[string]string {
	if len(kvs) == 0 {
		return map[string]string{}
	}
	out := make(map[string]string, len(kvs))
	for _, kv := range kvs {
		if kv == nil || kv.GetKey() == "" || kv.GetKey() == "tenant.id" {
			continue
		}
		out[kv.GetKey()] = anyValueToString(kv.GetValue())
	}
	return out
}
```

**Conventions & changes:**
- Use `go.opentelemetry.io/proto/otlp/collector/trace/v1` and `go.opentelemetry.io/proto/otlp/trace/v1` (already in `gateway/go.mod:19` at `v1.11.1`).
- Reuse `authenticateAndReadHTTP` so `16 MiB` (`413`) and per-tenant `budget.Limiter` (`429`) apply automatically.
- Derive `tenant_id` strictly from `id.TenantID`; ignore any `tenant.id` resource/span attribute (`server.go:451,465`).
- Cap combined `resource_attrs` + `span_attrs` + `events_json` at `1 MiB` per span (`D-17`).
- Register `tracev1.RegisterTraceServiceServer(otlpGRPCServer, otlpSrv.TracesService())` in `gateway/cmd/gateway/main.go` next to line 213-214.

---

### 7. `gateway/cmd/gateway/listeners.go` & `gateway/cmd/gateway/main.go` (config/router, request-response)

**Analog:** In-place modification of `gateway/cmd/gateway/listeners.go` (untracked on disk) and `gateway/cmd/gateway/main.go` (tracked).

**Profile enum & parser** (`gateway/cmd/gateway/listeners.go:19-47`):
```go
type GatewayProfile string

const (
	ProfileAll    GatewayProfile = "all"
	ProfileAgent  GatewayProfile = "agent"
	ProfileIngest GatewayProfile = "ingest"
	ProfileLive   GatewayProfile = "live"
)

func parseGatewayProfile(raw string) (GatewayProfile, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", string(ProfileAll):
		return ProfileAll, nil
	case string(ProfileAgent):
		return ProfileAgent, nil
	case string(ProfileIngest):
		return ProfileIngest, nil
	case string(ProfileLive):
		return ProfileLive, nil
	default:
		return "", fmt.Errorf("invalid ZENVORA_GATEWAY_PROFILE %q: expected one of all, agent, ingest, live", raw)
	}
}
```

**Eager init to scope per profile** (`gateway/cmd/gateway/main.go:101-152`):
- Lines `66-97`: TLS cert loading already gated on `lcfg.enableAgent() || lcfg.otlpTLSEnabled`.
- Lines `101-115`: Currently opens `pgPool` and `profileResolver` unconditionally -> skip `pgPool` for `ProfileAgent`, init `profileResolver` only when `lcfg.enableJSON() && pgPool != nil`.
- Lines `117-125`: Currently initializes `sink.NewSink` unconditionally -> skip Kafka/ClickHouse sink init when `ProfileLive`.
- Lines `139-152`: Scope `readyFn` checks to initialized dependencies per profile (plus Valkey relay connectivity for `ProfileLive` when configured).

**Conventions & changes:**
- Expand to 6 profiles (`all`, `agent`, `otlp`, `promwrite`, `json`, `live`), keeping `ingest` as a deprecated alias with a startup warning log (`D-01`, `D-02`).
- Keep `buildIngestHTTPMux*` for `ProfileIngest` backwards compatibility; add `buildOTLPHTTPMuxWithObs`, `buildPromWriteHTTPMuxWithObs`, `buildJSONHTTPMuxWithObs`.
- Support optional listen overrides: `ZENVORA_PROMWRITE_HTTP_LISTEN`, `ZENVORA_JSON_HTTP_LISTEN`, `ZENVORA_LIVE_HTTP_LISTEN` (`D-06`).

---

### 8. `gateway/cmd/gateway/metrics.go` (observability, request-response)

**Analog:** In-place modification of `gateway/cmd/gateway/metrics.go` (untracked on disk); sibling analog `storage/cmd/writer/metrics.go:11-83` (untracked on disk).

**Forbidden labels & exposition format** (`gateway/cmd/gateway/metrics.go:10-22, 67-103`):
```go
// Forbidden labels (never emit): host_id, entity_id, external_id, target_ip,
// endpoint_url, request_id, series_id, error_message, secret_ref.
type gatewayMetrics struct {
	up               atomic.Int64
	ingestRequestsOK atomic.Uint64
	ingestRequestsEr atomic.Uint64
	rateLimited      atomic.Uint64
	inflightRequests atomic.Int64
	authReject       atomic.Uint64
	sinkErrors       atomic.Uint64
}
```

**Cardinality test gate** (`gateway/cmd/gateway/listeners_test.go:214-239`):
```go
	for _, want := range []string{
		"zenvora_pipeline_gateway_up 1",
		`zenvora_pipeline_gateway_ingest_requests_total{result="ok"} 1`,
		`zenvora_pipeline_gateway_ingest_requests_total{result="error"} 3`,
		"zenvora_pipeline_gateway_rate_limited_total 1",
		"zenvora_pipeline_gateway_auth_reject_total 1",
		"zenvora_pipeline_gateway_sink_errors_total 1",
		"zenvora_pipeline_gateway_inflight_requests 0",
	} { ... }
```
- Zero-dep stdlib Prometheus `0.0.4` text format.
- Add fixed `[6][4]atomic.Uint64` matrix for `zenvora_pipeline_gateway_budget_rejections_total{profile="...",reason="..."}` (`24` series max) and `live.Hub` gauges/counters (`live_connections`, `live_cap_rejects_total{scope="tenant|global"}`, `live_dropped_samples_total`, `live_overflow_disconnects_total`, `live_auth_disconnects_total`).
- **Never** include `tenant_id` in Prometheus labels; add `tenant_id` to `forbidden` slice in `listeners_test.go:228-231`!

---

### 9. `storage/clickhouse/migrations/00004_otel_traces.sql` (migration, DDL)

**Analog:** `storage/clickhouse/migrations/00002_logs_events.sql` (tracked) and `storage/clickhouse/migrations/00003_flows.sql` (untracked on disk, 7-day TTL). Embedded automatically via `storage/embed.go:7-8` (`//go:embed all:clickhouse/migrations`).

**Schema convention** (`storage/clickhouse/migrations/00002_logs_events.sql:1-16`):
```sql
-- +goose NO TRANSACTION
-- +goose Up
CREATE TABLE IF NOT EXISTS logs
(
    tenant_id  UUID,
    host_id    String,
    timestamp  DateTime64(3, 'UTC') CODEC(Delta(8), ZSTD(1)),
    severity   LowCardinality(String),
    source     String,
    body       String CODEC(ZSTD(1)),
    attributes Map(String, String)
)
ENGINE = MergeTree()
PARTITION BY toYYYYMM(timestamp)
ORDER BY (tenant_id, host_id, timestamp)
TTL toDateTime(timestamp) + INTERVAL 30 DAY DELETE;
```

**7-day TTL & daily partition convention** (`storage/clickhouse/migrations/00003_flows.sql:26-29`):
```sql
ENGINE = MergeTree()
PARTITION BY toYYYYMMDD(timestamp)
ORDER BY (tenant_id, site_id, exporter_ip, timestamp, src_ip, dst_ip)
TTL toDateTime(timestamp) + INTERVAL 7 DAY DELETE;
```
- Use `-- +goose NO TRANSACTION`, `-- +goose Up`, `-- +goose Down` (`DROP TABLE IF EXISTS otel_traces;`), `tenant_id UUID`, `PARTITION BY toYYYYMMDD(start_time)`, `INTERVAL 7 DAY DELETE`, `ZSTD(1)` codecs, and `INDEX idx_trace_id trace_id TYPE bloom_filter(0.01) GRANULARITY 1`.

---

### 10. `storage/writer/traces_writer.go` (+ `storage/cmd/writer/main.go`, `gateway/internal/sink/sink.go`) (service/writer, batch/event-driven)

**Analog:** Combine `storage/writer/flows_writer.go` (untracked, non-`ingest.proto` JSON topic pattern) with `storage/writer/writer.go:259-262` (tracked, **strict UUID validation**).

**Shape to mirror** (`storage/writer/flows_writer.go:37-65, 117-133`):
```go
type FlowBatchInserter interface {
	InsertFlows(ctx context.Context, rows []FlowRecord) error
}

type ClickHouseFlowInserter struct {
	conn driver.Conn
}
```
```go
type FlowsWriter struct {
	inserter FlowBatchInserter
}

func (w *FlowsWriter) WriteFlows(ctx context.Context, rows []FlowRecord) error {
	if len(rows) == 0 {
		return nil
	}
	return w.inserter.InsertFlows(ctx, rows)
}
```

**PITFALL — do NOT copy `flows_writer.go:67-70`!** It silently coerces invalid UUIDs to `uuid.Nil`:
```go
		tid, err := uuid.Parse(r.TenantID)
		if err != nil {
			tid = uuid.Nil
		}
```
**Copy `storage/writer/writer.go:259-262` instead (fail closed):**
```go
		tenantUUID, err := uuid.Parse(env.GetTenantId())
		if err != nil {
			return 0, fmt.Errorf("invalid tenant_id %q: %w", env.GetTenantId(), err)
		}
```

**Kafka topic routing analog** (`gateway/internal/sink/sink.go:16-20`, tracked; `storage/cmd/writer/main.go:38-43, 137-155, 177-179, 210`, tracked):
```go
const (
	TopicMetrics = "zenvora.metrics.v1"
	TopicLogs    = "zenvora.logs.v1"
	TopicEvents  = "zenvora.events.v1"
)
```
```go
		fetches.EachRecord(func(rec *kgo.Record) {
			if rec.Topic == "zenvora.flows.v1" {
				var fr writer.FlowRecord
				if err := json.Unmarshal(rec.Value, &fr); err != nil {
					log.Printf("skip malformed flow record offset=%d: %v", rec.Offset, err)
					return
				}
				flows = append(flows, fr)
				return
			}
```
- Add `TopicTraces = "zenvora.traces.v1"` in `sink.go`, `storage/cmd/writer/main.go:39`, and `deploy/helm/zenvora/values.yaml:44`.
- Only commit offsets (`client.CommitUncommittedOffsets`) **after** ClickHouse batch insert succeeds (`storage/cmd/writer/main.go:210`).
- Test analog: `storage/writer/flows_writer_test.go:10-19` (`mockFlowInserter` recording batches).

---

### 11. `api/app/routers/traces.py` (+ `api/tests/test_traces_api.py`, `api/app/rbac.py`, `api/app/storage.py`, `api/app/main.py`) (controller REST, read-only CRUD)

**Analog:** `api/app/routers/logs.py` (tracked) and `api/tests/test_logs_u7.py` (tracked).

**CRITICAL PITFALL — do NOT copy `api/app/routers/flows.py:46`!** `api/app/main.py` never populates `app.state.clickhouse`:
```python
    ch_client = getattr(request.app.state, "clickhouse", None)
    if ch_client is None:
        return {"tenant_id": auth.tenant_id, "window_minutes": window_minutes, "items": []}
```

**Correct DI pattern to copy** (`api/app/routers/logs.py:27, 75-88`):
```python
router = APIRouter(prefix="/api/v1/logs", tags=["logs"])
```
```python
@router.get("/query", response_model=LogsQueryResponse)
async def query_logs(
    ...
    window: Literal["15m", "1h", "6h", "24h"] = "1h",
    limit: int = Query(default=200, ge=1, le=1000),
    auth: AuthContext = Depends(require_permission("logs:read")),  # noqa: B008
    storage: TelemetryStorage = Depends(get_telemetry_storage),  # noqa: B008
) -> LogsQueryResponse:
```

**ClickHouse pooled client & bounded concurrency** (`api/app/storage.py:270-315`):
- Extend `ClickHouseTelemetryStorage` (uses `_QUERY_SLOTS = asyncio.Semaphore(8)` + `_run_bounded` + `max_execution_time: 20` + parameterized `%(tenant_id)s` queries).
- Add `"traces:read"` to `_VIEWER_PERMISSIONS` in `api/app/rbac.py:14-39`.
- Register `app.include_router(traces_router.router)` in `api/app/main.py:70-98`.
- Optional PII masking pattern if enabled on `status_message`/`span_attrs`: `ai.llm.pii.mask_pii` (`api/app/routers/logs.py:10, 37-61`).
- **Test analog** (`api/tests/test_logs_u7.py:10-49`): `TestClient(create_app())` with `_FakeTokenVerifier` (`get_token_verifier` override) and `_FakeTraceStorage` (`get_telemetry_storage` override) covering `TENANT_A` / `TENANT_B` isolation (`404` on cross-tenant `trace_id`).

---

### 12. `api/app/routers/metrics.py` (controller SSE proxy, streaming)

**Analog:** In-place modification of `api/app/routers/metrics.py` (tracked).

**PITFALL — line 91 silently drops `event: gap` and `event: reconnect`!** (`api/app/routers/metrics.py:87-108`):
```python
        async for line in resp.aiter_lines():
            if await request.is_disconnected():
                return
            if line == "":
                if data_lines and event_name == "sample":
                    raw = "\n".join(data_lines)
                    try:
                        payload = json.loads(raw)
                        yield ServerSentEvent(
                            data=payload,
                            event="sample",
                            id=str(payload.get("timestamp", "")),
                        )
                    except json.JSONDecodeError:
                        pass
                event_name = "message"
                data_lines.clear()
            elif line.startswith("event:"):
                event_name = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:].lstrip())
```
- Update line 91 to forward `event_name in ("sample", "gap", "reconnect")`, yielding `ServerSentEvent(data=payload, event=event_name, ...)`, and `return` cleanly after forwarding `event: reconnect` so the client re-authenticates.

---

### 13. `ui/packages/mfe-traces/*` (+ `shell` wiring) (component/store, read-only CRUD)

**Analog:** `ui/packages/mfe-logs/` (tracked — auto-discovered by `"workspaces": ["packages/*"]` in `ui/package.json`).

**Package manifest** (`ui/packages/mfe-logs/package.json:1-18`):
```json
{
  "name": "@zenvora/mfe-logs",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "dependencies": {
    "@zenvora/design-system": "*",
    "@zenvora/shell": "*",
    ...
    "react": "^19.3.1",
    "react-redux": "^9.3.1"
  }
}
```
*(Drop `echarts` and `@microsoft/fetch-event-source` in `mfe-traces` — waterfall uses pure CSS percentage bars.)*

**Barrel export** (`ui/packages/mfe-logs/src/index.ts:1-3`):
```ts
export { LogExplorerView } from './LogExplorerView';
export { logsSlice, setLogs, setLogSeverity, setLogSearch } from './logsSlice';
export { fetchLogs, type LogEntry, type LogSeverity, type LogsQueryParams } from './logsApi';
```

**API client pattern** (`ui/packages/mfe-logs/src/logsApi.ts:222-246`):
```ts
export async function fetchLogsQuery(
  params: LogsQueryParams,
  token: string,
  signal?: AbortSignal,
): Promise<LogsQueryResult> {
  const qs = new URLSearchParams();
  ...
  const query = qs.toString();
  const path = query ? `/api/v1/logs/query?${query}` : '/api/v1/logs/query';
  const payload = await apiFetch<RawLogsResponse | LogEntry[]>(path, token, {
```

**StyleX pattern** (`ui/packages/mfe-logs/src/logs.stylex.ts:1-14`):
```ts
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/design-system/tokens.stylex';

export const logsStyles = stylex.create({
  stack: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceLg,
  },
```

**Lazy route & nav wiring:**
- `ui/packages/shell/src/router/AppRouter.tsx:45-47`:
  ```ts
  const LogExplorerView = lazy(() =>
    import('@zenvora/mfe-logs').then((m) => ({ default: m.LogExplorerView })),
  );
  ```
- `ui/packages/shell/src/layout/AppShell.tsx:125-132`: `NAV_ITEMS` entry (`roles: ALL_ROLES`, `labelKey`, `icon`, `keywords`). Note: `ui/packages/design-system/src/primitives/Icon.tsx:3-29` has no `'traces'` icon — reuse `'topology'` or add `'traces'`.
- Populate clean non-empty strings in both `en.json` and `es.json` (checked by `ui/scripts/lint-i18n-content.mjs` during `npm --prefix ui run lint`).
- Test pattern (`ui/packages/mfe-logs/src/LogExplorerView.test.tsx:1-15`): `Provider` + `createAppStore()` + `MemoryRouter` + `vi.spyOn(tracesApi, ...)`.

---

### 14. `deploy/helm/zenvora/templates/gateway*.yaml` (+ `values*.yaml`) (config, Helm)

**Analog:** `deploy/helm/zenvora/templates/gateway.yaml` (untracked on disk; renamed from deleted `deploy/helm/hummingbird/templates/gateway.yaml`), plus `api.yaml` and `storage-writer.yaml`.

**PITFALL — `gateway.yaml` is missing port `8081` and `ZENVORA_HEALTH_LISTEN`!** Even though `values.yaml:147` and `values-openshift.yaml:25` declare `healthPort: 8081`:
```yaml
          # deploy/helm/zenvora/templates/gateway.yaml:34-43 (no health port!)
          ports:
            - name: grpc-mtls
              containerPort: {{ .Values.gateway.service.grpcPort }}
              protocol: TCP
            - name: otlp-grpc
              containerPort: {{ .Values.gateway.service.otlpGrpcPort }}
              protocol: TCP
            - name: otlp-http
              containerPort: {{ .Values.gateway.service.otlpHttpPort }}
              protocol: TCP
```
```yaml
          # deploy/helm/zenvora/templates/gateway.yaml:75-86 (both hit /healthz on otlp-http!)
          livenessProbe:
            httpGet:
              path: /healthz
              port: otlp-http
            initialDelaySeconds: 10
            periodSeconds: 15
          readinessProbe:
            httpGet:
              path: /healthz
              port: otlp-http
            initialDelaySeconds: 5
            periodSeconds: 10
```

**Conventions & changes:**
- Add `containerPort: {{ .Values.gateway.service.healthPort }}` (`name: health`), `ZENVORA_HEALTH_LISTEN: ":8081"`, `livenessProbe` on `/healthz:health`, and `readinessProbe` on `/readyz:health` (and expose `health` port on Services).
- Add `gateway.splitProfiles: true` in `values.yaml` (inherited by `values-openshift.yaml`, non-privileged ports `>= 4317`, `runAsUser: null`, `fsGroup: null`), and `gateway.splitProfiles: false` in `values-lite.yaml:10-19`.
- Mount `tls-certs` secret only on `agent` (or when `otlpTlsEnabled` is true).
- Note: `helm` is not installed locally; `scripts/verify-helm-smoke.sh:51-58` falls back to `podman run --rm ... docker.io/alpine/helm:latest`.

---

### 15. `tests/load/main.go` (+ `load_test.go`) (test/harness, batch/streaming)

**Analog:** In-place modification of `tests/load/main.go` (tracked) and `tests/load/load_test.go` (tracked).

**Existing reusable helpers** (`tests/load/main.go:82-140`):
- `ComputeMetricsRate(samples, elapsed)` (`:82`)
- `CheckScaleSLO(rate, minRate, acceptedCount, chDelta)` (`:90`)
- `ComputeLatencyPercentiles(samples)` (`:101`)
- `ComputeDropRate(attempted, dropped)` (`:124`)
- `CheckSoakSLO(sustainedRPS, targetRPS, dropRate, maxDropRate)` (`:132`)
- `latencyReservoir` (`:142`), `caSigner` (`:178`), `runPhase`, `runSoak`, `queryClickHouseCount` (`:259`).

**PromQL query endpoints to target** (`api/app/routers/promql.py:167-210`, tracked):
- `GET/POST /api/v1/query` (`require_permission("metrics:read")`)
- `GET/POST /api/v1/query_range` (`require_permission("metrics:read")`)

**Performance pitfall to surface in profiler** (`storage/writer/writer.go:17, 401-410`):
```go
const maxSeenSeriesEntries = 100_000
...
func (w *BatchWriter) markSeriesSeen(rows []SeriesRow) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if len(w.seenSeries)+len(rows) > maxSeenSeriesEntries {
		clear(w.seenSeries)
	}
```
Under `1M+` active series churn, `seenSeries` clears repeatedly -> watch `metrics_series` insert rate & `system.parts`!

**Writer metrics names for stage profiler** (`storage/cmd/writer/metrics.go:62-76`, untracked):
- `zenvora_pipeline_writer_up`
- `zenvora_pipeline_writer_batch_rows_total`
- `zenvora_pipeline_writer_insert_errors_total`
- `zenvora_pipeline_writer_kafka_fetch_errors_total`
- `zenvora_pipeline_writer_last_batch_timestamp_seconds`

---

### 16. `scripts/run-scale-benchmark.{sh,ps1}` (script, batch)

**Analog:** `scripts/verify-phase3-scale.sh` (tracked) and `scripts/verify-phase3-scale.ps1` (tracked).

**Shell boilerplate** (`scripts/verify-phase3-scale.sh:1-10`):
```bash
#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/deploy/compose/compose.yml"
SCRATCH_DIR="$ROOT_DIR/ai-workspace/scratch"
```

**PowerShell boilerplate** (`scripts/verify-phase3-scale.ps1:1-14`):
```powershell
$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ComposeFile = Join-Path $RepoRoot "deploy\compose\compose.yml"
$ScratchDir = Join-Path $RepoRoot "ai-workspace\scratch"
```
- PowerShell 5.1 compatible (no `&&`/`||`, chain with `;`, check `$LASTEXITCODE`).
- Store timestamped benchmark outputs under `ai-workspace/scale-reports/`.
- Label `1h-500k` and `24h-soak` honestly as `PENDING_RUN` on non-Linux/non-dedicated hardware (`D-18`).

---

### 17. `docs/sizing.md` (docs)

**Analog:** `docs/promql-support.md` (tracked) — concise capability/matrix Markdown style with explicit supported vs unsupported/pending boundaries.
- Structure into 3 tiers (`Small/Lite`, `Medium`, `Target Enterprise`) with explicit SLO pass/fail table and honest `ESTIMATED` / `PENDING_RUN` labels on every unmeasured cell (`D-19`).

---

## Shared Patterns

### 1. Post-Auth Tenant Scoping (Strict Multi-Tenancy)
- **Sources:** `gateway/internal/otlp/server.go:81-91, 164-182, 451, 465`, `gateway/internal/ingest/server.go:69`, `storage/writer/writer.go:259-262`, `api/app/routers/logs.py:86, 96`.
- **Apply to:** `ingest/server.go`, `otlp/traces.go`, `live/hub.go`, `live/valkey.go`, `traces_writer.go`, `api/app/routers/traces.py`.
- **Rule:** Never trust client-supplied `tenant.id` attributes/headers or coerce invalid UUIDs to `uuid.Nil`. Always bind to authenticated `Identity.TenantID` / mTLS SAN / `auth.tenant_id`.

### 2. Bounded-Cardinality Observability (`PLAT-10`)
- **Sources:** `gateway/cmd/gateway/metrics.go:12-13`, `gateway/cmd/gateway/listeners_test.go:228-239`, `storage/cmd/writer/metrics.go:13-14`.
- **Apply to:** `gateway/cmd/gateway/metrics.go`, `budget/limiter.go` rejection callbacks, `live/hub.go` metrics.
- **Rule:** Never emit `tenant_id` (or `host_id`, `entity_id`, `external_id`, `target_ip`, `endpoint_url`, `request_id`, `series_id`, `error_message`, `secret_ref`) in Prometheus labels.

### 3. Bounded Resource Caps & Clean Rejection Envelopes
- **Sources:** `gateway/internal/budget/limiter.go:208-216`, `gateway/internal/otlp/server.go:204-216`, `gateway/internal/promwrite/handler.go:94-104`, `gateway/internal/jsoningest/handler.go:84-94`.
- **Apply to:** All HTTP ingest handlers (`16 MiB` -> `413`), `budget.Limiter` (`429` + `Retry-After` or gRPC `ResourceExhausted`), `otlp/traces.go` (`1 MiB` span attr/events), `live/valkey.go` (`64 KiB` RESP2 frame).

### 4. Critical Pitfalls Summary
| File:Line | Pitfall | Required Mitigation |
|---|---|---|
| `api/app/routers/flows.py:46` | Reads `request.app.state.clickhouse`, which `api/app/main.py` never populates | Use `Depends(get_telemetry_storage)` matching `api/app/routers/logs.py:87` |
| `storage/writer/flows_writer.go:69` | Silently falls back to `uuid.Nil` on invalid `tenant_id` | Return explicit error matching `storage/writer/writer.go:259-262` |
| `api/app/routers/metrics.py:91` | Filters `event_name == "sample"`, silently dropping `gap` and `reconnect` | Forward `("sample", "gap", "reconnect")` and close cleanly on `reconnect` |
| `deploy/helm/zenvora/templates/gateway.yaml:34-43,75-86` | Omits `health` port `8081` & `ZENVORA_HEALTH_LISTEN`; probes hit `/healthz` on `otlp-http` | Expose port `8081`, set `ZENVORA_HEALTH_LISTEN: ":8081"`, probe `/healthz` & `/readyz` on `:8081` |
| `gateway/internal/live/hub.go:102,138-142` | Empty-`tenantID` wildcard escape + silent drop; closing `sub.ch` panics | Index by `byTenant`, drop empty `tenantID`, use `overflowCh` + `sync.Once` |
| `gateway/internal/auth/bearer.go:231` | Positive LRU cache (`60s–300s`) keeps revoked SSE tokens alive | Add `AuthenticateHTTPNoCache` skipping cache and evicting stale entries |
| `gateway/internal/otlp/server.go:32` & `promwrite/handler.go:23` | Hardcoded `64 MiB` / `32 MiB` caps exceed `D-10` | Lower to env-configurable `16 MiB` defaults |
| `storage/writer/writer.go:17,404-406` | `maxSeenSeriesEntries = 100_000` clears whole map under `1M+` series churn | Monitor & document in `tests/load/` stage profiler and `docs/sizing.md` |

## No Analog Found

| File | Role | Data Flow | Reason |
|---|---|---|---|
| `gateway/internal/live/valkey.go` | service / client | pub-sub | No Redis/Valkey client exists in `gateway/go.mod`; only a raw RESP2 socket `PING` exists in `api/app/main.py:157-160`. Implement minimal zero-dep stdlib RESP2 (`PING`, `PUBLISH`, `PSUBSCRIBE`, optional `AUTH`) with `64 KiB` frame cap. |

## Metadata

**Analog search scope:** `gateway/`, `storage/`, `api/app/`, `api/tests/`, `ui/packages/mfe-logs/`, `ui/packages/shell/`, `ui/packages/design-system/`, `deploy/helm/zenvora/`, `tests/load/`, `scripts/`, `docs/`
**Files read in full or targeted range:** 29 files
**Pattern extraction date:** 2026-12-20
