package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/netflow"
	"github.com/abhimanyu840/Zenvora/collectors/internal/sitebuf"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"google.golang.org/protobuf/proto"
)

func TestHealthMuxReadyzFencedAndForbiddenLabels(t *testing.T) {
	metrics := newCollectorMetrics()
	state := CollectorReadyState{
		Ready:          true,
		OwnedTargets:   7,
		Fenced:         false,
		SitebufHealthy: true,
		HAScope:        haScopeLocalOnly,
	}
	mux := buildCollectorHealthMuxWithState(func() CollectorReadyState {
		return state
	}, metrics)

	// /healthz -> 200 OK
	hRec := httptest.NewRecorder()
	mux.ServeHTTP(hRec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if hRec.Code != http.StatusOK || !strings.Contains(hRec.Body.String(), `"status":"ok"`) {
		t.Fatalf("GET /healthz = %d %s", hRec.Code, hRec.Body.String())
	}

	// /readyz healthy -> 200 OK with ha_scope=local_only
	rRec := httptest.NewRecorder()
	mux.ServeHTTP(rRec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if rRec.Code != http.StatusOK {
		t.Fatalf("GET /readyz healthy status = %d, want 200", rRec.Code)
	}
	var got collectorReadyStatus
	if err := json.Unmarshal(rRec.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal /readyz: %v", err)
	}
	if got.Status != "ready" || got.OwnedTargets != 7 || got.Fenced || !got.SitebufHealthy || got.HAScope != haScopeLocalOnly {
		t.Fatalf("unexpected /readyz healthy payload: %+v", got)
	}

	forbidden := []string{
		"host_id", "entity_id", "external_id", "target_ip",
		"endpoint_url", "request_id", "series_id", "error_message", "secret_ref",
	}
	for _, label := range forbidden {
		if strings.Contains(rRec.Body.String(), label) {
			t.Fatalf("/readyz emitted forbidden substring %q in %s", label, rRec.Body.String())
		}
	}

	// /readyz fenced -> 503 Service Unavailable
	state.Fenced = true
	fRec := httptest.NewRecorder()
	mux.ServeHTTP(fRec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if fRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("GET /readyz fenced status = %d, want 503", fRec.Code)
	}
	if err := json.Unmarshal(fRec.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal fenced /readyz: %v", err)
	}
	if got.Status != "not_ready" || !got.Fenced {
		t.Fatalf("unexpected fenced /readyz payload: %+v", got)
	}

	// /readyz sitebuf unhealthy -> 503 Service Unavailable
	state.Fenced = false
	state.SitebufHealthy = false
	bRec := httptest.NewRecorder()
	mux.ServeHTTP(bRec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if bRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("GET /readyz unhealthy sitebuf status = %d, want 503", bRec.Code)
	}
}

func TestLoadConfigPrecedenceFlagEnvFileDefault(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "site-collector.json")
	fileJSON := `{
		"gateway_addr": "file-gw:9443",
		"health_listen": "127.0.0.1:9090",
		"tenant_id": "tenant-file",
		"site_id": "site-file",
		"poll_interval_seconds": 45,
		"sitebuf_enable_gzip": true,
		"snmp_trap_mappings": [
			{
				"trap_oid": "1.3.6.1.6.3.1.1.5.3",
				"event_type": "link_down",
				"severity": "critical",
				"clear_oid": "1.3.6.1.6.3.1.1.5.4"
			}
		]
	}`
	if err := os.WriteFile(cfgPath, []byte(fileJSON), 0o600); err != nil {
		t.Fatalf("write config file: %v", err)
	}

	envMap := map[string]string{
		"ZENVORA_GATEWAY_ADDR":   "env-gw:9443",
		"ZENVORA_TENANT_ID":      "tenant-env",
		"FLOW_RAW_MODE":          "sampled",
		"SNMP_TRAP_DEDUP_WINDOW": "15s",
	}
	getenv := func(k string) string { return envMap[k] }

	// flag > env > file > defaults
	cfg, err := loadConfig([]string{
		"--config", cfgPath,
		"--gateway-addr", "flag-gw:9443",
		"--poll-interval-seconds", "12",
	}, getenv)
	if err != nil {
		t.Fatalf("loadConfig failed: %v", err)
	}

	if cfg.GatewayAddr != "flag-gw:9443" {
		t.Fatalf("GatewayAddr = %q, want flag-gw:9443 (flag > env > file)", cfg.GatewayAddr)
	}
	if cfg.TenantID != "tenant-env" {
		t.Fatalf("TenantID = %q, want tenant-env (env > file)", cfg.TenantID)
	}
	if cfg.SiteID != "site-file" {
		t.Fatalf("SiteID = %q, want site-file (file > default)", cfg.SiteID)
	}
	if cfg.HealthListen != "127.0.0.1:9090" {
		t.Fatalf("HealthListen = %q, want 127.0.0.1:9090 (file > default)", cfg.HealthListen)
	}
	if cfg.PollIntervalSeconds != 12 {
		t.Fatalf("PollIntervalSeconds = %d, want 12 (flag > file)", cfg.PollIntervalSeconds)
	}
	if !cfg.SitebufEnableGzip {
		t.Fatalf("SitebufEnableGzip = false, want true (from file)")
	}
	if cfg.FlowRawMode != "sampled" {
		t.Fatalf("FlowRawMode = %q, want sampled (from env)", cfg.FlowRawMode)
	}
	if cfg.SNMPTrapDedupWindow != "15s" {
		t.Fatalf("SNMPTrapDedupWindow = %q, want 15s (from env)", cfg.SNMPTrapDedupWindow)
	}
	if len(cfg.SNMPTrapMappings) != 1 || cfg.SNMPTrapMappings[0].ClearOID != "1.3.6.1.6.3.1.1.5.4" {
		t.Fatalf("SNMPTrapMappings not loaded properly: %+v", cfg.SNMPTrapMappings)
	}

	// Default loopback health listen when unset
	defCfg, err := loadConfig(nil, func(string) string { return "" })
	if err != nil {
		t.Fatalf("default loadConfig failed: %v", err)
	}
	if defCfg.HealthListen != defaultHealthListen {
		t.Fatalf("default HealthListen = %q, want %q", defCfg.HealthListen, defaultHealthListen)
	}
}

func TestShardLeaseLocalOnlyGuard(t *testing.T) {
	cfg := defaultSiteCollectorConfig()
	cfg.ShardLeaseEnabled = true
	cfg.ShardLeaseAllowLocalOnly = false

	if _, _, err := initLeaseManager(cfg); err == nil {
		t.Fatal("expected initLeaseManager to refuse SHARD_LEASE_ENABLED=true without SHARD_LEASE_ALLOW_LOCAL_ONLY=true")
	}

	cfg.ShardLeaseAllowLocalOnly = true
	cfg.ShardSelf = "collector-test-1"
	lm, scope, err := initLeaseManager(cfg)
	if err != nil {
		t.Fatalf("expected initLeaseManager to succeed when local-only acknowledged, got: %v", err)
	}
	if lm == nil {
		t.Fatal("expected non-nil LeaseManager")
	}
	if scope != haScopeLocalOnly {
		t.Fatalf("ha_scope = %q, want %q", scope, haScopeLocalOnly)
	}
}

func TestFlowBatchToEnvelopeSitebufRoundTrip(t *testing.T) {
	now := time.Now().UTC()
	flows := []netflow.AggregatedFlow{
		{
			Key: netflow.FlowKey{
				TenantID:   "t-1",
				SiteID:     "s-1",
				ExporterIP: "10.0.0.1",
				SrcIP:      "10.1.0.5",
				DstIP:      "10.2.0.9",
				SrcPort:    44321,
				DstPort:    443,
				Protocol:   6,
			},
			Packets:      120,
			Bytes:        96000,
			FlowCount:    4,
			TCPFlags:     0x18,
			SamplingRate: 1,
			FirstSeen:    now.Add(-5 * time.Second),
			LastSeen:     now,
		},
		{
			Key: netflow.FlowKey{
				TenantID:   "t-1",
				SiteID:     "s-1",
				ExporterIP: "10.0.0.1",
				SrcIP:      "10.1.0.6",
				DstIP:      "10.2.0.10",
				SrcPort:    55112,
				DstPort:    53,
				Protocol:   17,
			},
			Packets:      10,
			Bytes:        1400,
			FlowCount:    2,
			SamplingRate: 1,
			FirstSeen:    now.Add(-3 * time.Second),
			LastSeen:     now,
		},
	}

	// Small maxChunkBytes (fits 1 record, overflows on 2nd) forces chunking across multiple Envelope.Events messages.
	envs, err := netflow.FlowBatchToEnvelope("t-1", "s-1", flows, 700)
	if err != nil {
		t.Fatalf("flowBatchToEnvelope failed: %v", err)
	}
	if len(envs) < 2 {
		t.Fatalf("expected chunking into >=2 envelopes, got %d", len(envs))
	}

	buf, err := sitebuf.Open(sitebuf.Config{
		Dir:          filepath.Join(t.TempDir(), "buf"),
		MaxBytes:     1 << 20,
		MaxItemBytes: 64 << 10,
		EnableGzip:   true,
	})
	if err != nil {
		t.Fatalf("open sitebuf: %v", err)
	}
	defer func() { _ = buf.Close() }()

	for _, env := range envs {
		if env.CollectionMethod != "netflow" {
			t.Fatalf("CollectionMethod = %q, want netflow", env.CollectionMethod)
		}
		if size := proto.Size(env); size > 700 {
			t.Fatalf("envelope size %d exceeds chunk budget 700", size)
		}
		raw, err := proto.Marshal(env)
		if err != nil {
			t.Fatalf("marshal envelope: %v", err)
		}
		if err := buf.EnqueueWithMeta(sitebuf.RecordMeta{
			TenantID: "t-1",
			SourceID: "s-1",
			Priority: sitebuf.PriorityBulk,
		}, raw); err != nil {
			t.Fatalf("sitebuf enqueue: %v", err)
		}
	}

	var decodedEvents int
	sent, err := buf.Flush(context.Background(), func(_ context.Context, payload []byte) error {
		var got ingestv1.Envelope
		if err := proto.Unmarshal(payload, &got); err != nil {
			return err
		}
		if got.TenantId != "t-1" || got.CollectionMethod != "netflow" {
			t.Fatalf("unexpected envelope header: tenant=%q method=%q", got.TenantId, got.CollectionMethod)
		}
		evBatch := got.GetEvents()
		if evBatch == nil || len(evBatch.Events) == 0 {
			t.Fatal("expected non-empty EventBatch payload")
		}
		decodedEvents += len(evBatch.Events)
		return nil
	})
	if err != nil {
		t.Fatalf("sitebuf flush failed: %v", err)
	}
	if sent != len(envs) || decodedEvents != len(flows) {
		t.Fatalf("round-trip mismatch: sent=%d (want %d), decodedEvents=%d (want %d)", sent, len(envs), decodedEvents, len(flows))
	}
}

func TestIngestSendOptionsGzip(t *testing.T) {
	if opts := ingestSendOptions(false); len(opts) != 0 {
		t.Fatalf("expected no call options when gzip disabled, got %d", len(opts))
	}
	if opts := ingestSendOptions(true); len(opts) != 1 {
		t.Fatalf("expected 1 gzip call option when enabled, got %d", len(opts))
	}
}

func TestValidateCollectorStartupCompatibility(t *testing.T) {
	if err := validateCollectorStartupCompatibility(func(string) string { return "" }); err != nil {
		t.Fatalf("default contract version should pass, got: %v", err)
	}
	if err := validateCollectorStartupCompatibility(func(k string) string {
		if k == "ZENVORA_EXPECTED_CONTRACT_VERSION" {
			return "v1"
		}
		return ""
	}); err != nil {
		t.Fatalf("matching contract version v1 should pass, got: %v", err)
	}
	err := validateCollectorStartupCompatibility(func(k string) string {
		if k == "ZENVORA_EXPECTED_CONTRACT_VERSION" {
			return "v2"
		}
		return ""
	})
	if err == nil || !strings.Contains(err.Error(), "contract version mismatch") {
		t.Fatalf("mismatched contract version should fail fast, got: %v", err)
	}
}

func TestLoadConfigTuningAndQuotaFields(t *testing.T) {
	// Zero-value defaults when omitted (no breaking change for existing configs).
	defCfg, err := loadConfig(nil, func(string) string { return "" })
	if err != nil {
		t.Fatalf("default loadConfig failed: %v", err)
	}
	if defCfg.MaxTenantBytes != 0 || defCfg.MaxSourceBytes != 0 ||
		defCfg.ControlReserveRatio != 0 || defCfg.HighWaterRatio != 0 || defCfg.LowWaterRatio != 0 {
		t.Fatalf("expected zero-value sitebuf quota defaults, got %+v", defCfg)
	}
	if defCfg.SNMPTrapTransportDupWindow != "" || defCfg.SNMPTrapDedupFlushInterval != "" || defCfg.SNMPTrapMaxDedupEntries != 0 {
		t.Fatalf("expected zero-value snmptrap tuning defaults, got %+v", defCfg)
	}
	if defCfg.FlowRawSampleRate != 0 || defCfg.FlowMaxOverflowRawPerWindow != 0 || defCfg.FlowLateTolerance != "" {
		t.Fatalf("expected zero-value netflow tuning defaults, got %+v", defCfg)
	}

	// JSON file parsing + env override precedence.
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "tuning.json")
	fileJSON := `{
		"sitebuf_max_tenant_bytes": 16777216,
		"sitebuf_max_source_bytes": 4194304,
		"sitebuf_control_reserve_ratio": 0.15,
		"sitebuf_high_water_ratio": 0.85,
		"sitebuf_low_water_ratio": 0.60,
		"snmp_trap_transport_dup_window": "3s",
		"snmp_trap_dedup_flush_interval": "7s",
		"snmp_trap_max_dedup_entries": 2048,
		"flow_raw_sample_rate": 50,
		"flow_max_overflow_raw_per_window": 250,
		"flow_late_tolerance": "45s"
	}`
	if err := os.WriteFile(cfgPath, []byte(fileJSON), 0o600); err != nil {
		t.Fatalf("write tuning config: %v", err)
	}

	cfg, err := loadConfig([]string{"--config", cfgPath}, func(string) string { return "" })
	if err != nil {
		t.Fatalf("loadConfig from JSON failed: %v", err)
	}
	if cfg.MaxTenantBytes != 16777216 || cfg.MaxSourceBytes != 4194304 ||
		cfg.ControlReserveRatio != 0.15 || cfg.HighWaterRatio != 0.85 || cfg.LowWaterRatio != 0.60 {
		t.Fatalf("unexpected sitebuf quota fields: %+v", cfg)
	}
	if cfg.SNMPTrapTransportDupWindow != "3s" || cfg.SNMPTrapDedupFlushInterval != "7s" || cfg.SNMPTrapMaxDedupEntries != 2048 {
		t.Fatalf("unexpected snmptrap tuning fields: %+v", cfg)
	}
	if cfg.FlowRawSampleRate != 50 || cfg.FlowMaxOverflowRawPerWindow != 250 || cfg.FlowLateTolerance != "45s" {
		t.Fatalf("unexpected netflow tuning fields: %+v", cfg)
	}

	envMap := map[string]string{
		"SITEBUF_MAX_TENANT_BYTES":         "8388608",
		"SITEBUF_CONTROL_RESERVE_RATIO":    "0.2",
		"SNMP_TRAP_MAX_DEDUP_ENTRIES":      "4096",
		"FLOW_RAW_SAMPLE_RATE":             "25",
		"FLOW_MAX_OVERFLOW_RAW_PER_WINDOW": "500",
		"FLOW_LATE_TOLERANCE":              "20s",
	}
	envCfg, err := loadConfig([]string{"--config", cfgPath}, func(k string) string { return envMap[k] })
	if err != nil {
		t.Fatalf("loadConfig with env overrides failed: %v", err)
	}
	if envCfg.MaxTenantBytes != 8388608 || envCfg.ControlReserveRatio != 0.2 || envCfg.MaxSourceBytes != 4194304 {
		t.Fatalf("env override mismatch for sitebuf fields: %+v", envCfg)
	}
	if envCfg.SNMPTrapMaxDedupEntries != 4096 || envCfg.SNMPTrapTransportDupWindow != "3s" {
		t.Fatalf("env override mismatch for snmptrap fields: %+v", envCfg)
	}
	if envCfg.FlowRawSampleRate != 25 || envCfg.FlowMaxOverflowRawPerWindow != 500 || envCfg.FlowLateTolerance != "20s" {
		t.Fatalf("env override mismatch for netflow fields: %+v", envCfg)
	}
}
