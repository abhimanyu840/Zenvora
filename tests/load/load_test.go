package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestBuildHostIdentities(t *testing.T) {
	tenants := []string{
		"00000000-0000-0000-0000-000000000001",
		"00000000-0000-0000-0000-000000000002",
	}

	hosts := BuildHostIdentities(1000, tenants)
	if len(hosts) != 1000 {
		t.Fatalf("expected 1000 hosts, got %d", len(hosts))
	}

	seenHosts := make(map[string]struct{}, 1000)
	tenantCounts := make(map[string]int, 2)
	for _, h := range hosts {
		if _, dup := seenHosts[h.HostID]; dup {
			t.Fatalf("duplicate host_id %q", h.HostID)
		}
		seenHosts[h.HostID] = struct{}{}
		tenantCounts[h.TenantID]++
	}

	if tenantCounts[tenants[0]] != 500 || tenantCounts[tenants[1]] != 500 {
		t.Fatalf("expected 500/500 tenant split, got %+v", tenantCounts)
	}
}

func TestBuildMetricBatchEnvelope(t *testing.T) {
	ts := time.Unix(1796472000, 0).UTC()
	env := BuildMetricBatchEnvelope("00000000-0000-0000-0000-000000000001", "load-host-0001", 100, ts)
	if env.GetTenantId() != "00000000-0000-0000-0000-000000000001" {
		t.Fatalf("unexpected tenant_id: %q", env.GetTenantId())
	}
	if env.GetHostId() != "load-host-0001" {
		t.Fatalf("unexpected host_id: %q", env.GetHostId())
	}
	mb := env.GetMetrics()
	if mb == nil {
		t.Fatal("expected MetricBatch payload, got nil")
	}
	if len(mb.GetSamples()) != 100 {
		t.Fatalf("expected 100 samples, got %d", len(mb.GetSamples()))
	}
	if mb.GetSamples()[0].GetMetricName() != "system.cpu.utilization" {
		t.Fatalf("unexpected metric_name: %q", mb.GetSamples()[0].GetMetricName())
	}
}

func TestComputeMetricsRate(t *testing.T) {
	rate := ComputeMetricsRate(100_000, 1500*time.Millisecond)
	if rate < 66_000 || rate > 67_000 {
		t.Fatalf("expected ~66666.67 metrics/sec, got %.2f", rate)
	}
	if err := CheckScaleSLO(rate, 50_000, 100_000, 100_000); err != nil {
		t.Fatalf("expected SLO pass, got %v", err)
	}
	if err := CheckScaleSLO(49_999, 50_000, 100_000, 100_000); err == nil {
		t.Fatal("expected SLO failure when rate < 50,000")
	}
	if err := CheckScaleSLO(60_000, 50_000, 100_000, 99_999); err == nil {
		t.Fatal("expected SLO failure when chDelta != acceptedCount")
	}
}

func TestComputeLatencyPercentiles(t *testing.T) {
	samples := make([]time.Duration, 100)
	for i := 0; i < 100; i++ {
		samples[i] = time.Duration(100-i) * time.Millisecond
	}
	p50, p95, p99 := ComputeLatencyPercentiles(samples)
	if p50 != 50*time.Millisecond {
		t.Fatalf("expected p50=50ms, got %s", p50)
	}
	if p95 != 95*time.Millisecond {
		t.Fatalf("expected p95=95ms, got %s", p95)
	}
	if p99 != 99*time.Millisecond {
		t.Fatalf("expected p99=99ms, got %s", p99)
	}

	p50Empty, p95Empty, p99Empty := ComputeLatencyPercentiles(nil)
	if p50Empty != 0 || p95Empty != 0 || p99Empty != 0 {
		t.Fatalf("expected 0 percentiles for empty slice, got %s %s %s", p50Empty, p95Empty, p99Empty)
	}
}

func TestComputeDropRate(t *testing.T) {
	if got := ComputeDropRate(0, 0); got != 0.0 {
		t.Fatalf("expected 0.0 for attempted=0, got %f", got)
	}
	if got := ComputeDropRate(1000, 0); got != 0.0 {
		t.Fatalf("expected 0.0 for dropped=0, got %f", got)
	}
	if got := ComputeDropRate(1000, 5); got != 0.005 {
		t.Fatalf("expected 0.005, got %f", got)
	}
}

func TestCheckSoakSLO(t *testing.T) {
	if err := CheckSoakSLO(495_000, 500_000, 0.0005, 0.001); err != nil {
		t.Fatalf("expected soak SLO pass within 5%% tolerance, got %v", err)
	}
	if err := CheckSoakSLO(500_000, 500_000, 0.002, 0.001); err == nil {
		t.Fatal("expected soak SLO failure when dropRate > maxDropRate")
	}
	if err := CheckSoakSLO(400_000, 500_000, 0.0, 0.001); err == nil {
		t.Fatal("expected soak SLO failure when sustainedRPS is below target tolerance")
	}
}

func TestSeriesChurnGeneration(t *testing.T) {
	ts := time.Unix(1796472000, 0).UTC()
	tenantID := "00000000-0000-0000-0000-000000000001"
	hostID := "load-host-0001"
	target := 250

	seenGen0 := make(map[string]struct{}, target)
	for cursor := 0; cursor < target; cursor += 50 {
		env := BuildChurnMetricBatchEnvelope(tenantID, hostID, 50, cursor, target, ts)
		mb := env.GetMetrics()
		if mb == nil || len(mb.GetSamples()) != 50 {
			t.Fatalf("expected 50 samples at cursor=%d", cursor)
		}
		for _, s := range mb.GetSamples() {
			pod := s.GetLabels()["pod_id"]
			rev := s.GetLabels()["rev"]
			if pod == "" || rev != "rev-0" {
				t.Fatalf("unexpected churn labels pod=%q rev=%q", pod, rev)
			}
			key := s.GetMetricName() + "|" + pod + "|" + rev
			seenGen0[key] = struct{}{}
		}
	}
	if len(seenGen0) != target {
		t.Fatalf("expected %d distinct series in gen 0, got %d", target, len(seenGen0))
	}

	// Next churn interval / revolution rotates rev while keeping exact target cardinality.
	seenGen1 := make(map[string]struct{}, target)
	for cursor := target; cursor < target*2; cursor += 50 {
		env := BuildChurnMetricBatchEnvelope(tenantID, hostID, 50, cursor, target, ts)
		for _, s := range env.GetMetrics().GetSamples() {
			pod := s.GetLabels()["pod_id"]
			rev := s.GetLabels()["rev"]
			if rev != "rev-1" {
				t.Fatalf("expected rotated rev-1, got %q", rev)
			}
			key := s.GetMetricName() + "|" + pod + "|" + rev
			if _, dup := seenGen0[key]; dup {
				t.Fatalf("expected rotated series key %q not to overlap gen 0", key)
			}
			seenGen1[key] = struct{}{}
		}
	}
	if len(seenGen1) != target {
		t.Fatalf("expected %d distinct series in gen 1, got %d", target, len(seenGen1))
	}
}

func TestParsePrometheusCounters(t *testing.T) {
	gwText := `# HELP zenvora_pipeline_gateway_up Whether the gateway is up.
# TYPE zenvora_pipeline_gateway_up gauge
zenvora_pipeline_gateway_up 1
zenvora_pipeline_gateway_ingest_requests_total{result="ok"} 1234
zenvora_pipeline_gateway_ingest_requests_total{result="error"} 5
zenvora_pipeline_gateway_rate_limited_total 9
zenvora_pipeline_gateway_inflight_requests 17
zenvora_pipeline_gateway_auth_reject_total 2
zenvora_pipeline_gateway_sink_errors_total 3
zenvora_pipeline_gateway_budget_rejections_total{profile="otlp",reason="rps"} 4
zenvora_pipeline_gateway_budget_rejections_total{profile="json",reason="cpu_budget"} 6
zenvora_pipeline_gateway_budget_rejections_total{profile="agent",reason="rps"} 1
`
	writerText := `# HELP zenvora_pipeline_writer_up Whether the writer is up.
# TYPE zenvora_pipeline_writer_up gauge
zenvora_pipeline_writer_up 1
zenvora_pipeline_writer_batch_rows_total 50000
zenvora_pipeline_writer_insert_errors_total 2
zenvora_pipeline_writer_kafka_fetch_errors_total 1
zenvora_pipeline_writer_last_batch_timestamp_seconds 1796472010
`
	gw, _ := ParsePrometheusCounters(gwText)
	if gw.Up != 1 {
		t.Fatalf("expected gw.Up=1, got %v", gw.Up)
	}
	if gw.IngestOK != 1234 || gw.IngestError != 5 || gw.IngestTotal != 1239 {
		t.Fatalf("unexpected ingest totals: ok=%v err=%v total=%v", gw.IngestOK, gw.IngestError, gw.IngestTotal)
	}
	if gw.RateLimited != 9 {
		t.Fatalf("expected gw.RateLimited=9, got %v", gw.RateLimited)
	}
	if gw.BudgetRejections != 11 {
		t.Fatalf("expected gw.BudgetRejections=11, got %v", gw.BudgetRejections)
	}
	if gw.BudgetByReason["rps"] != 5 || gw.BudgetByReason["cpu_budget"] != 6 {
		t.Fatalf("unexpected BudgetByReason: %+v", gw.BudgetByReason)
	}
	if gw.SinkErrors != 3 {
		t.Fatalf("expected gw.SinkErrors=3, got %v", gw.SinkErrors)
	}
	if gw.InflightRequests != 17 {
		t.Fatalf("expected gw.InflightRequests=17, got %v", gw.InflightRequests)
	}

	_, wr := ParsePrometheusCounters(writerText)
	if wr.Up != 1 || wr.BatchRowsTotal != 50000 || wr.InsertErrorsTotal != 2 || wr.KafkaFetchErrors != 1 || wr.LastBatchTimestampS != 1796472010 {
		t.Fatalf("unexpected writer metrics: %+v", wr)
	}
}

func TestCheckIngestToQueryLagAndQuerySLO(t *testing.T) {
	if err := CheckIngestToQueryLag(5*time.Second, 5*time.Second); err != nil {
		t.Fatalf("expected lag == 5s to pass, got %v", err)
	}
	if err := CheckIngestToQueryLag(5001*time.Millisecond, 5*time.Second); err == nil {
		t.Fatal("expected lag > 5s to fail")
	}

	if err := CheckQuerySLO(999*time.Millisecond, time.Second); err != nil {
		t.Fatalf("expected p95 < 1s to pass, got %v", err)
	}
	if err := CheckQuerySLO(time.Second, time.Second); err == nil {
		t.Fatal("expected p95 == 1s to fail strict < 1s gate")
	}
	if err := CheckQuerySLO(1200*time.Millisecond, time.Second); err == nil {
		t.Fatal("expected p95 > 1s to fail")
	}
}

func TestPromQLRunnerAgainstMockServer(t *testing.T) {
	var sawQuery atomic.Int64
	var sawRange atomic.Int64
	var badAuth atomic.Int64
	const secretToken = "super-secret-bench-token"

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+secretToken {
			badAuth.Add(1)
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/api/v1/query":
			sawQuery.Add(1)
		case "/api/v1/query_range":
			sawRange.Add(1)
		default:
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[]}}`))
	}))
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()

	res := runPromQLBench(ctx, srv.URL, secretToken, 4, time.Second, "system.cpu.utilization")
	if badAuth.Load() != 0 {
		t.Fatalf("expected zero auth failures, got %d", badAuth.Load())
	}
	if sawQuery.Load() == 0 || sawRange.Load() == 0 {
		t.Fatalf("expected both /api/v1/query (%d) and /api/v1/query_range (%d) requests", sawQuery.Load(), sawRange.Load())
	}
	if res.Errors != 0 || res.Requests == 0 {
		t.Fatalf("unexpected PromQL run result: %+v", res)
	}
	if !res.SLOPass {
		t.Fatalf("expected PromQL SLO pass against local mock server, got error=%q", res.SLOError)
	}
	if strings.Contains(res.SLOError, secretToken) {
		t.Fatal("secret token leaked into SLOError")
	}
}

func TestVerifySoakCounts(t *testing.T) {
	if err := verifySoakCounts(100_000, 100_000); err != nil {
		t.Fatalf("expected equal counts to pass, got %v", err)
	}
	if err := verifySoakCounts(100_000, 99_999); err == nil {
		t.Fatal("expected mismatch error on dropped row")
	}
	if err := verifySoakCounts(100_000, 100_001); err == nil {
		t.Fatal("expected mismatch error on extra row")
	}
}

func TestPhase57UnitRatios(t *testing.T) {
	cpuRatio := ComputeCPUMsPer1kSamples(2.5, 5000)
	if cpuRatio != 500.0 {
		t.Fatalf("expected cpu_ms_per_1k_samples=500.0, got %.2f", cpuRatio)
	}
	if got := ComputeCPUMsPer1kSamples(1.0, 0); got != 0 {
		t.Fatalf("expected 0 for zero samples, got %f", got)
	}
	if got := ComputeCPUMsPer1kSamples(0, 1000); got != 0 {
		t.Fatalf("expected 0 for zero cpu, got %f", got)
	}

	rssRatio := ComputeRSSMBPer10kSeries(50*1048576, 20000)
	if rssRatio != 25.0 {
		t.Fatalf("expected rss_mb_per_10k_series=25.0, got %.2f", rssRatio)
	}
	if got := ComputeRSSMBPer10kSeries(1048576, 0); got != 0 {
		t.Fatalf("expected 0 for zero series, got %f", got)
	}
}

func TestPhase57OutcomeMatrixAndPostDrainLeak(t *testing.T) {
	cleanStages := []StageSnapshot{
		{Phase: "post_drain", StepFraction: 0.25, BaselineRSSMB: 100, PostDrainRSSMB: 102, PostDrainQueueDepth: 10},
		{Phase: "post_drain", StepFraction: 0.50, BaselineRSSMB: 100, PostDrainRSSMB: 105, PostDrainQueueDepth: 10},
	}
	if leaked, _ := DetectPostDrainLeak(cleanStages); leaked {
		t.Fatal("expected clean <=5% post-drain delta not to flag leak")
	}
	if outcome, _ := ClassifyOutcome(cleanStages, nil, false); outcome != OutcomePass {
		t.Fatalf("expected PASS, got %s", outcome)
	}
	if outcome, _ := ClassifyOutcome(cleanStages, nil, true); outcome != OutcomeInconclusiveHostLimit {
		t.Fatalf("expected INCONCLUSIVE_HOST_LIMIT, got %s", outcome)
	}
	if outcome, _ := ClassifyOutcome(cleanStages, errors.New("tenant leak"), false); outcome != OutcomeFailZenvora {
		t.Fatalf("expected FAIL_ZENVORA on correctness error, got %s", outcome)
	}

	rssLeakStages := []StageSnapshot{
		{Phase: "post_drain", StepFraction: 0.25, PostDrainRSSMB: 100, PostDrainQueueDepth: 5},
		{Phase: "post_drain", StepFraction: 0.50, PostDrainRSSMB: 108, PostDrainQueueDepth: 5},
	}
	if leaked, reason := DetectPostDrainLeak(rssLeakStages); !leaked || !strings.Contains(reason, "post_drain_rss_mb") {
		t.Fatalf("expected RSS leak detection, got leaked=%v reason=%q", leaked, reason)
	}
	if outcome, _ := ClassifyOutcome(rssLeakStages, nil, true); outcome != OutcomeFailZenvora {
		t.Fatalf("expected FAIL_ZENVORA to take precedence over host saturation, got %s", outcome)
	}

	queueLeakStages := []StageSnapshot{
		{Phase: "post_drain", StepFraction: 0.25, PostDrainRSSMB: 100, PostDrainQueueDepth: 10},
		{Phase: "post_drain", StepFraction: 0.50, PostDrainRSSMB: 100, PostDrainQueueDepth: 12},
	}
	if leaked, reason := DetectPostDrainLeak(queueLeakStages); !leaked || !strings.Contains(reason, "post_drain_queue_depth") {
		t.Fatalf("expected queue leak detection, got leaked=%v reason=%q", leaked, reason)
	}
}

func TestPhase57JSONTagsAndEvidenceLabels(t *testing.T) {
	if got := EvidenceLabelForBenchmarkMode("SIMULATED"); got != "SIMULATED" {
		t.Fatalf("expected SIMULATED, got %s", got)
	}
	if got := EvidenceLabelForBenchmarkMode("LIVE_COMPOSE"); got != "LOCAL_INTEGRATION_TESTED" {
		t.Fatalf("expected LOCAL_INTEGRATION_TESTED, got %s", got)
	}

	simRep, err := EvaluateSyntheticCompressionRatio(CodecComparisonConfig{
		Rows:      100,
		BatchSize: 50,
		Codec:     "ZSTD(1)",
	})
	if err != nil {
		t.Fatalf("EvaluateSyntheticCompressionRatio failed: %v", err)
	}
	if simRep.EvidenceLabel != "SIMULATED" {
		t.Fatalf("expected simulated evidence label, got %q", simRep.EvidenceLabel)
	}
	chBytes, err := json.Marshal(simRep)
	if err != nil {
		t.Fatalf("marshal BenchmarkReport: %v", err)
	}
	var chMap map[string]any
	if err := json.Unmarshal(chBytes, &chMap); err != nil {
		t.Fatalf("unmarshal BenchmarkReport map: %v", err)
	}
	for _, key := range []string{
		"codec", "async_insert", "rows", "bytes_on_disk", "uncompressed_bytes",
		"compression_ratio", "insert_rows_per_sec", "query_p95_ms", "parts_count",
		"rollup_delta_pct", "mode", "evidence_label",
	} {
		if _, ok := chMap[key]; !ok {
			t.Errorf("BenchmarkReport JSON missing snake_case key %q", key)
		}
	}

	scaleRep := ScaleReport{
		Mode:              "burst",
		EvidenceLabel:     "LOAD_TESTED",
		Outcome:           OutcomePass,
		StepFraction:      0.50,
		CPUMsPer1kSamples: 12.5,
		RSSMBPer10kSeries: 8.2,
		Environment: &BenchEnv{
			Environment:       "LOCAL_WINDOWS_PODMAN",
			WSL2RAMHeadroomOK: true,
		},
		Stages: []StageSnapshot{
			{
				Phase:               "post_drain",
				StepFraction:        0.50,
				BaselineRSSMB:       100,
				PostDrainRSSMB:      101,
				PostDrainQueueDepth: 0,
				DrainDurationMs:     450,
			},
		},
		Result: "PASS",
	}
	scBytes, err := json.Marshal(scaleRep)
	if err != nil {
		t.Fatalf("marshal ScaleReport: %v", err)
	}
	var scMap map[string]any
	if err := json.Unmarshal(scBytes, &scMap); err != nil {
		t.Fatalf("unmarshal ScaleReport map: %v", err)
	}
	for _, key := range []string{
		"evidence_label", "outcome", "step_fraction", "environment",
		"cpu_ms_per_1k_samples", "rss_mb_per_10k_series", "stages",
	} {
		if _, ok := scMap[key]; !ok {
			t.Errorf("ScaleReport JSON missing snake_case key %q", key)
		}
	}
}

func TestLoadBenchEnvStripsUTF8BOM(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "bench-env.json")
	raw := append([]byte{0xEF, 0xBB, 0xBF}, []byte(`{"environment":"LOCAL_WINDOWS_PODMAN","cpu_logical_cores":12,"wsl2_ram_headroom_ok":true}`)...)
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatalf("write temp env json: %v", err)
	}
	env, err := loadBenchEnv(path)
	if err != nil {
		t.Fatalf("loadBenchEnv failed on UTF-8 BOM: %v", err)
	}
	if env == nil || env.Environment != "LOCAL_WINDOWS_PODMAN" || env.CPULogicalCores != 12 || !env.WSL2RAMHeadroomOK {
		t.Fatalf("unexpected parsed BenchEnv: %+v", env)
	}
}
