package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"math"
	"math/big"
	randv2 "math/rand/v2"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/ClickHouse/clickhouse-go/v2"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/google/uuid"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// HostIdentity represents a simulated host and its owning tenant.
type HostIdentity struct {
	TenantID string
	HostID   string
}

// BuildHostIdentities generates numHosts distinct host IDs distributed round-robin across tenants.
func BuildHostIdentities(numHosts int, tenants []string) []HostIdentity {
	if numHosts <= 0 || len(tenants) == 0 {
		return nil
	}
	hosts := make([]HostIdentity, numHosts)
	for i := 0; i < numHosts; i++ {
		hosts[i] = HostIdentity{
			TenantID: tenants[i%len(tenants)],
			HostID:   fmt.Sprintf("load-host-%04d", i+1),
		}
	}
	return hosts
}

// BuildMetricBatchEnvelope constructs a MetricBatch Envelope with sampleCount samples.
func BuildMetricBatchEnvelope(tenantID, hostID string, sampleCount int, ts time.Time) *ingestv1.Envelope {
	samples := make([]*ingestv1.MetricSample, sampleCount)
	pbTS := timestamppb.New(ts)
	for i := 0; i < sampleCount; i++ {
		samples[i] = &ingestv1.MetricSample{
			MetricName: "system.cpu.utilization",
			Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
			Unit:       "1",
			Timestamp:  pbTS,
			Value:      0.25 + float64(i%50)*0.01,
			Labels:     map[string]string{"core": fmt.Sprintf("cpu%d", i%8)},
		}
	}
	return &ingestv1.Envelope{
		TenantId: tenantID,
		HostId:   hostID,
		SentAt:   pbTS,
		Payload: &ingestv1.Envelope_Metrics{
			Metrics: &ingestv1.MetricBatch{
				Samples: samples,
			},
		},
	}
}

const (
	// writerMaxSeenSeriesEntries mirrors storage/writer/writer.go:17 (maxSeenSeriesEntries = 100_000).
	// Above this active series target, BatchWriter clears its seenSeries map repeatedly.
	writerMaxSeenSeriesEntries = 100_000
	defaultStageScrapeInterval = 10 * time.Second
	defaultIngestLagMax        = 5 * time.Second
	defaultPromQLMaxP95        = time.Second
)

var churnMetricNames = []string{
	"system.cpu.utilization",
	"system.memory.utilization",
	"system.disk.io.bytes",
	"system.network.io.bytes",
	"process.cpu.utilization",
}

// BuildChurnMetricBatchEnvelope constructs a MetricBatch Envelope with deterministic rotating
// series keys across metric names and ephemeral label values (pod_id / rev). Within one sweep
// of seriesTarget samples it hits exact cardinality seriesTarget; across sweeps (churn intervals)
// rev rotates without unbounded memory growth in the generator.
func BuildChurnMetricBatchEnvelope(tenantID, hostID string, sampleCount, seriesCursor, seriesTarget int, ts time.Time) *ingestv1.Envelope {
	if seriesTarget <= 0 {
		return BuildMetricBatchEnvelope(tenantID, hostID, sampleCount, ts)
	}
	samples := make([]*ingestv1.MetricSample, sampleCount)
	pbTS := timestamppb.New(ts)
	for i := 0; i < sampleCount; i++ {
		absIdx := seriesCursor + i
		slot := absIdx % seriesTarget
		if slot < 0 {
			slot += seriesTarget
		}
		gen := (absIdx - slot) / seriesTarget
		if gen < 0 {
			gen = 0
		}
		metricName := churnMetricNames[slot%len(churnMetricNames)]
		podID := fmt.Sprintf("pod-%06d", slot/len(churnMetricNames))
		rev := fmt.Sprintf("rev-%d", gen)
		samples[i] = &ingestv1.MetricSample{
			MetricName: metricName,
			Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
			Unit:       "1",
			Timestamp:  pbTS,
			Value:      0.10 + float64(slot%90)*0.01,
			Labels: map[string]string{
				"pod_id": podID,
				"rev":    rev,
			},
		}
	}
	return &ingestv1.Envelope{
		TenantId: tenantID,
		HostId:   hostID,
		SentAt:   pbTS,
		Payload: &ingestv1.Envelope_Metrics{
			Metrics: &ingestv1.MetricBatch{
				Samples: samples,
			},
		},
	}
}

type churnConfig struct {
	target   int
	interval time.Duration
	start    time.Time
	cursor   atomic.Int64
}

func (c *churnConfig) nextCursor(sampleCount int) int {
	if c == nil || c.target <= 0 {
		return 0
	}
	end := int(c.cursor.Add(int64(sampleCount)))
	start := end - sampleCount
	if c.interval > 0 {
		gen := int(time.Since(c.start) / c.interval)
		local := start % c.target
		if local < 0 {
			local += c.target
		}
		return gen*c.target + local
	}
	return start
}

// CheckIngestToQueryLag validates the p99 ingest-to-query lag SLO (<= 5s default).
func CheckIngestToQueryLag(lag, maxLag time.Duration) error {
	if maxLag <= 0 {
		maxLag = defaultIngestLagMax
	}
	if lag > maxLag {
		return fmt.Errorf("ingest-to-query lag %s exceeds max %s", lag, maxLag)
	}
	return nil
}

// CheckQuerySLO validates that concurrent PromQL/dashboard query p95 is strictly < maxP95 (1s default).
func CheckQuerySLO(p95, maxP95 time.Duration) error {
	if maxP95 <= 0 {
		maxP95 = defaultPromQLMaxP95
	}
	if p95 >= maxP95 {
		return fmt.Errorf("promql query p95 %s is not < max %s", p95, maxP95)
	}
	return nil
}

func verifySoakCounts(accepted, chDelta uint64) error {
	if err := CheckScaleSLO(0, 0, accepted, chDelta); err != nil {
		return fmt.Errorf("soak %w", err)
	}
	return nil
}

// GatewayMetricsSnapshot captures key pipeline counters scraped from gateway :8081/metrics.
type GatewayMetricsSnapshot struct {
	Up               float64            `json:"up"`
	IngestOK         float64            `json:"ingest_requests_ok_total"`
	IngestError      float64            `json:"ingest_requests_error_total"`
	IngestTotal      float64            `json:"ingest_requests_total"`
	RateLimited      float64            `json:"rate_limited_total"`
	BudgetRejections float64            `json:"budget_rejections_total"`
	BudgetByReason   map[string]float64 `json:"budget_rejections_by_reason,omitempty"`
	SinkErrors       float64            `json:"sink_errors_total"`
	InflightRequests float64            `json:"inflight_requests"`
}

// WriterMetricsSnapshot captures key pipeline counters scraped from storage-writer :8083/metrics.
type WriterMetricsSnapshot struct {
	Up                  float64 `json:"up"`
	BatchRowsTotal      float64 `json:"batch_rows_total"`
	InsertErrorsTotal   float64 `json:"insert_errors_total"`
	KafkaFetchErrors    float64 `json:"kafka_fetch_errors_total"`
	LastBatchTimestampS float64 `json:"last_batch_timestamp_seconds"`
}

// StageSnapshot captures one point-in-time scrape across gateway, writer, and ClickHouse.
type StageSnapshot struct {
	Timestamp             time.Time              `json:"timestamp"`
	Gateway               *GatewayMetricsSnapshot `json:"gateway,omitempty"`
	GatewayScrapeError    string                 `json:"gateway_scrape_error,omitempty"`
	Writer                *WriterMetricsSnapshot `json:"writer,omitempty"`
	WriterScrapeError     string                 `json:"writer_scrape_error,omitempty"`
	ClickHouseActiveParts uint64                 `json:"clickhouse_active_parts,omitempty"`
	ClickHouseIngestLagMs float64                `json:"clickhouse_ingest_lag_ms,omitempty"`
	ClickHouseError       string                 `json:"clickhouse_error,omitempty"`
}

// PromQLRunResult summarizes concurrent PromQL query runner latencies and error count.
type PromQLRunResult struct {
	Concurrency int     `json:"concurrency"`
	Requests    uint64  `json:"requests"`
	Errors      uint64  `json:"errors"`
	P50Ms       float64 `json:"p50_ms"`
	P95Ms       float64 `json:"p95_ms"`
	P99Ms       float64 `json:"p99_ms"`
	MaxP95Ms    float64 `json:"max_p95_ms"`
	SLOPass     bool    `json:"slo_pass"`
	SLOError    string  `json:"slo_error,omitempty"`
}

// ScaleReport is the secret-free structured JSON output written to --report-path.
type ScaleReport struct {
	Mode                     string           `json:"mode"`
	StartedAt                time.Time        `json:"started_at"`
	FinishedAt               time.Time        `json:"finished_at"`
	DurationSeconds          float64          `json:"duration_seconds"`
	Hosts                    int              `json:"hosts"`
	TenantsCount             int              `json:"tenants_count"`
	Workers                  int              `json:"workers"`
	SamplesPerBatch          int              `json:"samples_per_batch"`
	TargetRPS                float64          `json:"target_rps,omitempty"`
	SeriesTarget             int              `json:"series_target,omitempty"`
	ChurnInterval            string           `json:"churn_interval,omitempty"`
	SeenSeriesThrashWarning  bool             `json:"seen_series_thrash_warning,omitempty"`
	SeenSeriesThrashNote     string           `json:"seen_series_thrash_note,omitempty"`
	AttemptedSamples         uint64           `json:"attempted_samples,omitempty"`
	AcceptedSamples          uint64           `json:"accepted_samples"`
	DroppedSamples           uint64           `json:"dropped_samples,omitempty"`
	SustainedRPS             float64          `json:"sustained_rps"`
	DropRate                 float64          `json:"drop_rate,omitempty"`
	IngestP50Ms              float64          `json:"ingest_p50_ms,omitempty"`
	IngestP95Ms              float64          `json:"ingest_p95_ms,omitempty"`
	IngestP99Ms              float64          `json:"ingest_p99_ms,omitempty"`
	ClickHouseVerified       bool             `json:"clickhouse_verified"`
	ClickHouseDelta          uint64           `json:"clickhouse_delta,omitempty"`
	ClickHouseActiveParts    uint64           `json:"clickhouse_active_parts,omitempty"`
	ClickHouseIngestLagMs    float64          `json:"clickhouse_ingest_lag_ms,omitempty"`
	PromQL                   *PromQLRunResult `json:"promql,omitempty"`
	Stages                   []StageSnapshot  `json:"stages,omitempty"`
	Result                   string           `json:"result"`
	Error                    string           `json:"error,omitempty"`
}

func parsePromLabelValue(labels, key string) string {
	needle := key + `="`
	idx := strings.Index(labels, needle)
	if idx < 0 {
		return ""
	}
	rest := labels[idx+len(needle):]
	end := strings.IndexByte(rest, '"')
	if end < 0 {
		return ""
	}
	return rest[:end]
}

// ParsePrometheusCounters parses Prometheus text exposition format 0.0.4 for gateway (:8081)
// and storage-writer (:8083) pipeline self-monitoring metrics.
func ParsePrometheusCounters(text string) (GatewayMetricsSnapshot, WriterMetricsSnapshot) {
	gw := GatewayMetricsSnapshot{
		BudgetByReason: make(map[string]float64),
	}
	var wr WriterMetricsSnapshot

	for _, rawLine := range strings.Split(text, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		var name, labels, valStr string
		if braceOpen := strings.IndexByte(line, '{'); braceOpen >= 0 {
			braceClose := strings.IndexByte(line[braceOpen:], '}')
			if braceClose < 0 {
				continue
			}
			braceClose += braceOpen
			name = strings.TrimSpace(line[:braceOpen])
			labels = line[braceOpen+1 : braceClose]
			fields := strings.Fields(line[braceClose+1:])
			if len(fields) == 0 {
				continue
			}
			valStr = fields[0]
		} else {
			fields := strings.Fields(line)
			if len(fields) < 2 {
				continue
			}
			name = fields[0]
			valStr = fields[1]
		}

		val, err := strconv.ParseFloat(valStr, 64)
		if err != nil {
			continue
		}

		switch name {
		case "zenvora_pipeline_gateway_up":
			gw.Up = val
		case "zenvora_pipeline_gateway_ingest_requests_total":
			res := parsePromLabelValue(labels, "result")
			switch res {
			case "ok":
				gw.IngestOK += val
			case "error":
				gw.IngestError += val
			default:
				gw.IngestOK += val
			}
			gw.IngestTotal = gw.IngestOK + gw.IngestError
		case "zenvora_pipeline_gateway_rate_limited_total":
			gw.RateLimited += val
		case "zenvora_pipeline_gateway_budget_rejections_total":
			gw.BudgetRejections += val
			if reason := parsePromLabelValue(labels, "reason"); reason != "" {
				gw.BudgetByReason[reason] += val
			}
		case "zenvora_pipeline_gateway_sink_errors_total":
			gw.SinkErrors += val
		case "zenvora_pipeline_gateway_inflight_requests":
			gw.InflightRequests = val
		case "zenvora_pipeline_writer_up":
			wr.Up = val
		case "zenvora_pipeline_writer_batch_rows_total":
			wr.BatchRowsTotal += val
		case "zenvora_pipeline_writer_insert_errors_total":
			wr.InsertErrorsTotal += val
		case "zenvora_pipeline_writer_kafka_fetch_errors_total":
			wr.KafkaFetchErrors += val
		case "zenvora_pipeline_writer_last_batch_timestamp_seconds":
			wr.LastBatchTimestampS = val
		}
	}
	if len(gw.BudgetByReason) == 0 {
		gw.BudgetByReason = nil
	}
	return gw, wr
}

func sanitizeURLForLog(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return "<invalid-url>"
	}
	if u.User != nil {
		u.User = url.User("REDACTED")
	}
	return u.String()
}

func scrapeMetricsURL(ctx context.Context, client *http.Client, targetURL string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return "", err
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("scrape %s returned HTTP %d", sanitizeURLForLog(targetURL), resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return "", err
	}
	return string(body), nil
}

func collectStageSnapshot(
	ctx context.Context,
	httpClient *http.Client,
	gwMetricsURL, writerMetricsURL, chDSN string,
	tenants []string,
	queryCH bool,
) StageSnapshot {
	snap := StageSnapshot{Timestamp: time.Now().UTC()}
	if gwMetricsURL != "" {
		scrapeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		text, err := scrapeMetricsURL(scrapeCtx, httpClient, gwMetricsURL)
		cancel()
		if err != nil {
			snap.GatewayScrapeError = err.Error()
		} else {
			gw, _ := ParsePrometheusCounters(text)
			snap.Gateway = &gw
		}
	}
	if writerMetricsURL != "" {
		scrapeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		text, err := scrapeMetricsURL(scrapeCtx, httpClient, writerMetricsURL)
		cancel()
		if err != nil {
			snap.WriterScrapeError = err.Error()
		} else {
			_, wr := ParsePrometheusCounters(text)
			snap.Writer = &wr
		}
	}
	if queryCH && chDSN != "" {
		chCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		parts, lag, err := queryClickHouseStageStats(chCtx, chDSN, tenants)
		cancel()
		if err != nil {
			snap.ClickHouseError = err.Error()
		} else {
			snap.ClickHouseActiveParts = parts
			snap.ClickHouseIngestLagMs = float64(lag.Microseconds()) / 1000.0
		}
	}
	return snap
}

func runStageProfiler(
	ctx context.Context,
	interval time.Duration,
	gwMetricsURL, writerMetricsURL, chDSN string,
	tenants []string,
	queryCH bool,
) (func() []StageSnapshot) {
	if interval <= 0 {
		interval = defaultStageScrapeInterval
	}
	client := &http.Client{Timeout: 5 * time.Second}
	var mu sync.Mutex
	var snaps []StageSnapshot
	record := func(scrapeCtx context.Context) {
		s := collectStageSnapshot(scrapeCtx, client, gwMetricsURL, writerMetricsURL, chDSN, tenants, queryCH)
		mu.Lock()
		snaps = append(snaps, s)
		mu.Unlock()
		logStageSnapshot(s)
	}

	record(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				record(ctx)
			}
		}
	}()

	return func() []StageSnapshot {
		<-done
		finalCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		record(finalCtx)
		mu.Lock()
		defer mu.Unlock()
		out := make([]StageSnapshot, len(snaps))
		copy(out, snaps)
		return out
	}
}

func logStageSnapshot(s StageSnapshot) {
	parts := []string{fmt.Sprintf("stage=%s", s.Timestamp.Format(time.RFC3339))}
	if s.Gateway != nil {
		parts = append(parts, fmt.Sprintf("gw_ok=%.0f gw_err=%.0f gw_rl=%.0f gw_budget=%.0f gw_sink_err=%.0f gw_inflight=%.0f",
			s.Gateway.IngestOK, s.Gateway.IngestError, s.Gateway.RateLimited, s.Gateway.BudgetRejections, s.Gateway.SinkErrors, s.Gateway.InflightRequests))
	} else if s.GatewayScrapeError != "" {
		parts = append(parts, "gw_err_scrape="+s.GatewayScrapeError)
	}
	if s.Writer != nil {
		parts = append(parts, fmt.Sprintf("wr_rows=%.0f wr_ins_err=%.0f wr_kafka_err=%.0f",
			s.Writer.BatchRowsTotal, s.Writer.InsertErrorsTotal, s.Writer.KafkaFetchErrors))
	} else if s.WriterScrapeError != "" {
		parts = append(parts, "wr_err_scrape="+s.WriterScrapeError)
	}
	if s.ClickHouseError != "" {
		parts = append(parts, "ch_err="+s.ClickHouseError)
	} else if s.ClickHouseActiveParts > 0 || s.ClickHouseIngestLagMs > 0 {
		parts = append(parts, fmt.Sprintf("ch_parts=%d ch_lag_ms=%.1f", s.ClickHouseActiveParts, s.ClickHouseIngestLagMs))
	}
	log.Print(strings.Join(parts, " "))
}

func runPromQLBench(ctx context.Context, apiURL, apiToken string, concurrency int, maxP95 time.Duration, metricName string) PromQLRunResult {
	if concurrency <= 0 {
		concurrency = 1
	}
	if maxP95 <= 0 {
		maxP95 = defaultPromQLMaxP95
	}
	if metricName == "" {
		metricName = "system.cpu.utilization"
	}
	baseURL := strings.TrimRight(apiURL, "/")
	client := &http.Client{
		Timeout: 10 * time.Second,
		Transport: &http.Transport{
			MaxIdleConnsPerHost: concurrency * 2,
			MaxIdleConns:        concurrency * 2,
		},
	}
	reservoir := newLatencyReservoir(10_000)
	var totalReqs atomic.Uint64
	var totalErrs atomic.Uint64

	var wg sync.WaitGroup
	for w := 0; w < concurrency; w++ {
		wg.Add(1)
		go func(workerID int) {
			defer wg.Done()
			step := workerID
			for ctx.Err() == nil {
				now := time.Now().UTC()
				var target string
				switch step % 3 {
				case 0:
					q := url.Values{}
					q.Set("query", metricName)
					target = baseURL + "/api/v1/query?" + q.Encode()
				case 1:
					q := url.Values{}
					q.Set("query", fmt.Sprintf("avg_over_time(%s[5m])", metricName))
					target = baseURL + "/api/v1/query?" + q.Encode()
				default:
					q := url.Values{}
					q.Set("query", metricName)
					q.Set("start", strconv.FormatInt(now.Add(-time.Hour).Unix(), 10))
					q.Set("end", strconv.FormatInt(now.Unix(), 10))
					q.Set("step", "60s")
					target = baseURL + "/api/v1/query_range?" + q.Encode()
				}
				step++

				req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
				if err != nil {
					if ctx.Err() == nil {
						totalErrs.Add(1)
					}
					continue
				}
				if apiToken != "" {
					req.Header.Set("Authorization", "Bearer "+apiToken)
				}
				start := time.Now()
				resp, err := client.Do(req)
				elapsed := time.Since(start)
				if err != nil {
					if ctx.Err() == nil {
						totalErrs.Add(1)
					}
					continue
				}
				_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<20))
				resp.Body.Close()

				totalReqs.Add(1)
				if resp.StatusCode != http.StatusOK {
					totalErrs.Add(1)
					continue
				}
				reservoir.add(elapsed)
			}
		}(w)
	}
	wg.Wait()

	p50, p95, p99 := ComputeLatencyPercentiles(reservoir.snapshot())
	res := PromQLRunResult{
		Concurrency: concurrency,
		Requests:    totalReqs.Load(),
		Errors:      totalErrs.Load(),
		P50Ms:       float64(p50.Microseconds()) / 1000.0,
		P95Ms:       float64(p95.Microseconds()) / 1000.0,
		P99Ms:       float64(p99.Microseconds()) / 1000.0,
		MaxP95Ms:    float64(maxP95.Microseconds()) / 1000.0,
		SLOPass:     true,
	}
	if res.Errors > 0 {
		res.SLOPass = false
		res.SLOError = fmt.Sprintf("promql runner observed %d error(s)", res.Errors)
	} else if err := CheckQuerySLO(p95, maxP95); err != nil {
		res.SLOPass = false
		res.SLOError = err.Error()
	}
	return res
}

func writeScaleReport(path string, report ScaleReport) error {
	if path == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return fmt.Errorf("create report dir: %w", err)
	}
	data, err := json.MarshalIndent(report, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal report: %w", err)
	}
	data = append(data, '\n')
	if err := os.WriteFile(path, data, 0o600); err != nil {
		return fmt.Errorf("write report %q: %w", path, err)
	}
	return nil
}

// ComputeMetricsRate calculates sustained metrics/sec for a sample count and duration.
func ComputeMetricsRate(samples uint64, elapsed time.Duration) float64 {
	if elapsed <= 0 {
		return 0
	}
	return float64(samples) / elapsed.Seconds()
}

// CheckScaleSLO validates both the minimum throughput rate and zero-drop ClickHouse equality.
func CheckScaleSLO(rate, minRate float64, acceptedCount, chDelta uint64) error {
	if rate < minRate {
		return fmt.Errorf("throughput %.2f metrics/sec is below minimum %.2f metrics/sec", rate, minRate)
	}
	if chDelta != acceptedCount {
		return fmt.Errorf("zero-drop check failed: ClickHouse delta=%d != accepted=%d", chDelta, acceptedCount)
	}
	return nil
}

// ComputeLatencyPercentiles returns p50, p95, and p99 using nearest-rank over a sorted copy.
func ComputeLatencyPercentiles(samples []time.Duration) (p50, p95, p99 time.Duration) {
	n := len(samples)
	if n == 0 {
		return 0, 0, 0
	}
	sorted := make([]time.Duration, n)
	copy(sorted, samples)
	slices.Sort(sorted)

	pick := func(q float64) time.Duration {
		idx := int(math.Ceil(q*float64(n))) - 1
		if idx < 0 {
			idx = 0
		}
		if idx >= n {
			idx = n - 1
		}
		return sorted[idx]
	}
	return pick(0.50), pick(0.95), pick(0.99)
}

// ComputeDropRate returns dropped / attempted, or 0.0 when attempted or dropped is 0.
func ComputeDropRate(attempted, dropped uint64) float64 {
	if attempted == 0 || dropped == 0 {
		return 0.0
	}
	return float64(dropped) / float64(attempted)
}

// CheckSoakSLO validates that sustained RPS is within 95% of targetRPS and dropRate <= maxDropRate.
func CheckSoakSLO(sustainedRPS, targetRPS, dropRate, maxDropRate float64) error {
	if dropRate > maxDropRate {
		return fmt.Errorf("soak drop rate %.6f exceeds max %.6f", dropRate, maxDropRate)
	}
	if targetRPS > 0 && sustainedRPS < targetRPS*0.95 {
		return fmt.Errorf("sustained RPS %.2f is below 95%% of target %.2f", sustainedRPS, targetRPS)
	}
	return nil
}

type latencyReservoir struct {
	mu      sync.Mutex
	maxSize int
	seen    uint64
	samples []time.Duration
}

func newLatencyReservoir(maxSize int) *latencyReservoir {
	return &latencyReservoir{
		maxSize: maxSize,
		samples: make([]time.Duration, 0, maxSize),
	}
}

func (r *latencyReservoir) add(d time.Duration) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.seen++
	if len(r.samples) < r.maxSize {
		r.samples = append(r.samples, d)
		return
	}
	j := randv2.Uint64N(r.seen)
	if j < uint64(r.maxSize) {
		r.samples[j] = d
	}
}

func (r *latencyReservoir) snapshot() []time.Duration {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]time.Duration, len(r.samples))
	copy(out, r.samples)
	return out
}

type caSigner struct {
	cert   *x509.Certificate
	key    *ecdsa.PrivateKey
	caPool *x509.CertPool
}

func loadCASigner(caCertPath, caKeyPath string) (*caSigner, error) {
	caCertPEM, err := os.ReadFile(caCertPath)
	if err != nil {
		return nil, fmt.Errorf("read CA cert %q: %w", caCertPath, err)
	}
	caKeyPEM, err := os.ReadFile(caKeyPath)
	if err != nil {
		return nil, fmt.Errorf("read CA key %q: %w", caKeyPath, err)
	}

	certBlock, _ := pem.Decode(caCertPEM)
	if certBlock == nil {
		return nil, fmt.Errorf("decode CA cert PEM %q", caCertPath)
	}
	caCert, err := x509.ParseCertificate(certBlock.Bytes)
	if err != nil {
		return nil, fmt.Errorf("parse CA cert: %w", err)
	}

	keyBlock, _ := pem.Decode(caKeyPEM)
	if keyBlock == nil {
		return nil, fmt.Errorf("decode CA key PEM %q", caKeyPath)
	}
	caKey, err := x509.ParseECPrivateKey(keyBlock.Bytes)
	if err != nil {
		return nil, fmt.Errorf("parse CA key: %w", err)
	}

	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(caCertPEM) {
		return nil, errors.New("append CA cert to pool failed")
	}
	return &caSigner{cert: caCert, key: caKey, caPool: pool}, nil
}

func (s *caSigner) issueHostTLSConfig(tenantID, hostID string) (*tls.Config, error) {
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 62))
	if err != nil {
		return nil, err
	}
	spiffeURI, err := url.Parse(fmt.Sprintf("spiffe://zenvora/tenant/%s/host/%s", tenantID, hostID))
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject: pkix.Name{
			Organization: []string{"Zenvora Load Test"},
			CommonName:   hostID,
		},
		NotBefore:   now.Add(-5 * time.Minute),
		NotAfter:    now.Add(24 * time.Hour),
		KeyUsage:    x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
		URIs:        []*url.URL{spiffeURI},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, s.cert, &priv.PublicKey, s.key)
	if err != nil {
		return nil, err
	}
	return &tls.Config{
		Certificates: []tls.Certificate{{
			Certificate: [][]byte{der},
			PrivateKey:  priv,
		}},
		RootCAs:    s.caPool,
		MinVersion: tls.VersionTLS12,
	}, nil
}

func queryClickHouseCount(ctx context.Context, dsn string, tenants []string) (uint64, error) {
	opts, err := clickhouse.ParseDSN(dsn)
	if err != nil {
		return 0, fmt.Errorf("parse ClickHouse DSN: %w", err)
	}
	conn, err := clickhouse.Open(opts)
	if err != nil {
		return 0, fmt.Errorf("open ClickHouse: %w", err)
	}
	defer conn.Close()

	var count uint64
	if err := conn.QueryRow(ctx, `SELECT count() FROM metrics_samples WHERE tenant_id IN (?)`, tenants).Scan(&count); err != nil {
		return 0, fmt.Errorf("query metrics_samples count: %w", err)
	}
	return count, nil
}

func queryClickHouseStageStats(ctx context.Context, dsn string, tenants []string) (uint64, time.Duration, error) {
	opts, err := clickhouse.ParseDSN(dsn)
	if err != nil {
		return 0, 0, fmt.Errorf("parse ClickHouse DSN: %w", err)
	}
	conn, err := clickhouse.Open(opts)
	if err != nil {
		return 0, 0, fmt.Errorf("open ClickHouse: %w", err)
	}
	defer conn.Close()

	var activeParts uint64
	if err := conn.QueryRow(ctx, `SELECT count() FROM system.parts WHERE active = 1 AND database = currentDatabase()`).Scan(&activeParts); err != nil {
		return 0, 0, fmt.Errorf("query system.parts: %w", err)
	}

	var lagMs int64
	if len(tenants) > 0 {
		if err := conn.QueryRow(ctx, `SELECT if(count() = 0, 0, dateDiff('millisecond', max(timestamp), now64(3))) FROM metrics_samples WHERE tenant_id IN (?)`, tenants).Scan(&lagMs); err != nil {
			return activeParts, 0, fmt.Errorf("query ingest-to-query lag: %w", err)
		}
	}
	if lagMs < 0 {
		lagMs = 0
	}
	return activeParts, time.Duration(lagMs) * time.Millisecond, nil
}

func streamHostBatches(ctx context.Context, gatewayAddr string, tlsCfg *tls.Config, h HostIdentity, batches, samplesPerBatch int, churn *churnConfig) (uint64, error) {
	conn, err := grpc.NewClient(gatewayAddr, grpc.WithTransportCredentials(credentials.NewTLS(tlsCfg)))
	if err != nil {
		return 0, fmt.Errorf("dial gateway: %w", err)
	}
	defer conn.Close()

	client := ingestv1.NewIngestServiceClient(conn)
	var totalAccepted uint64

	for b := 0; b < batches; b++ {
		var batchAccepted uint64
		var lastErr error
		for attempt := 0; attempt < 10; attempt++ {
			rpcCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
			stream, err := client.IngestStream(rpcCtx)
			if err != nil {
				cancel()
				lastErr = err
				time.Sleep(300 * time.Millisecond)
				continue
			}

			var env *ingestv1.Envelope
			if churn != nil && churn.target > 0 {
				env = BuildChurnMetricBatchEnvelope(h.TenantID, h.HostID, samplesPerBatch, churn.nextCursor(samplesPerBatch), churn.target, time.Now().UTC())
			} else {
				env = BuildMetricBatchEnvelope(h.TenantID, h.HostID, samplesPerBatch, time.Now().UTC())
			}
			req := &ingestv1.IngestBatchRequest{
				BatchId:  uuid.NewString(),
				Envelope: env,
			}
			if err := stream.Send(req); err != nil {
				cancel()
				lastErr = err
				time.Sleep(300 * time.Millisecond)
				continue
			}
			resp, err := stream.CloseAndRecv()
			cancel()
			if err != nil {
				lastErr = err
				time.Sleep(300 * time.Millisecond)
				continue
			}
			batchAccepted = resp.GetAcceptedCount()
			lastErr = nil
			break
		}
		if lastErr != nil {
			return totalAccepted, fmt.Errorf("host %s batch %d failed after retries: %w", h.HostID, b, lastErr)
		}
		totalAccepted += batchAccepted
	}
	return totalAccepted, nil
}

func runPhase(ctx context.Context, hosts []HostIdentity, tlsConfigs []*tls.Config, gatewayAddr string, workers, batches, samplesPerBatch int, churn *churnConfig) (uint64, time.Duration, error) {
	jobs := make(chan int, len(hosts))
	for i := range hosts {
		jobs <- i
	}
	close(jobs)

	var accepted atomic.Uint64
	var errCount atomic.Int64
	var firstErrMu sync.Mutex
	var firstErr error

	start := time.Now()
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				n, err := streamHostBatches(ctx, gatewayAddr, tlsConfigs[idx], hosts[idx], batches, samplesPerBatch, churn)
				accepted.Add(n)
				if err != nil {
					errCount.Add(1)
					firstErrMu.Lock()
					if firstErr == nil {
						firstErr = err
					}
					firstErrMu.Unlock()
				}
			}
		}()
	}
	wg.Wait()
	elapsed := time.Since(start)

	if errCount.Load() > 0 {
		return accepted.Load(), elapsed, fmt.Errorf("%d host(s) failed (first: %w)", errCount.Load(), firstErr)
	}
	return accepted.Load(), elapsed, nil
}

type soakStats struct {
	attempted    uint64
	accepted     uint64
	dropped      uint64
	sustainedRPS float64
	dropRate     float64
	p50          time.Duration
	p95          time.Duration
	p99          time.Duration
}

type soakOptions struct {
	churn *churnConfig
	stats *soakStats
}

func runSoak(
	ctx context.Context,
	hosts []HostIdentity,
	tlsConfigs []*tls.Config,
	gatewayAddr string,
	workers int,
	samplesPerBatch int,
	duration time.Duration,
	targetRPS float64,
	maxDropRate float64,
	opts *soakOptions,
) (uint64, error) {
	if workers <= 0 {
		workers = 1
	}
	if samplesPerBatch <= 0 {
		samplesPerBatch = 200
	}

	soakCtx, cancel := context.WithTimeout(ctx, duration)
	defer cancel()

	batchesPerSec := targetRPS / float64(samplesPerBatch)
	perWorkerBatchesPerSec := batchesPerSec / float64(workers)
	if perWorkerBatchesPerSec <= 0 {
		perWorkerBatchesPerSec = 1
	}
	batchInterval := time.Duration(float64(time.Second) / perWorkerBatchesPerSec)
	if batchInterval < time.Microsecond {
		batchInterval = time.Microsecond
	}

	var attempted atomic.Uint64
	var accepted atomic.Uint64
	var dropped atomic.Uint64
	reservoir := newLatencyReservoir(10_000)

	start := time.Now()
	progressDone := make(chan struct{})
	go func() {
		defer close(progressDone)
		ticker := time.NewTicker(10 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-soakCtx.Done():
				return
			case <-ticker.C:
				elapsed := time.Since(start)
				att := attempted.Load()
				acc := accepted.Load()
				drp := dropped.Load()
				p50, p95, p99 := ComputeLatencyPercentiles(reservoir.snapshot())
				log.Printf("soak progress: elapsed=%s attempted=%d accepted=%d dropped=%d rps=%.2f drop_rate=%.6f p50=%s p95=%s p99=%s",
					elapsed.Round(time.Second), att, acc, drp, ComputeMetricsRate(acc, elapsed), ComputeDropRate(att, drp), p50, p95, p99)
			}
		}
	}()

	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func(workerID int) {
			defer wg.Done()
			hostIdx := workerID % len(hosts)
			conn, err := grpc.NewClient(gatewayAddr, grpc.WithTransportCredentials(credentials.NewTLS(tlsConfigs[hostIdx])))
			if err != nil {
				log.Printf("soak worker %d dial error: %v", workerID, err)
				return
			}
			defer conn.Close()
			client := ingestv1.NewIngestServiceClient(conn)

			ticker := time.NewTicker(batchInterval)
			defer ticker.Stop()

			for {
				select {
				case <-soakCtx.Done():
					return
				case <-ticker.C:
					h := hosts[hostIdx]
					hostIdx = (hostIdx + workers) % len(hosts)
					attempted.Add(uint64(samplesPerBatch))

					rpcStart := time.Now()
					rpcCtx, rpcCancel := context.WithTimeout(soakCtx, 10*time.Second)
					stream, err := client.IngestStream(rpcCtx)
					if err != nil {
						rpcCancel()
						if soakCtx.Err() == nil {
							dropped.Add(uint64(samplesPerBatch))
						}
						continue
					}
					var churn *churnConfig
					if opts != nil {
						churn = opts.churn
					}
					var env *ingestv1.Envelope
					if churn != nil && churn.target > 0 {
						env = BuildChurnMetricBatchEnvelope(h.TenantID, h.HostID, samplesPerBatch, churn.nextCursor(samplesPerBatch), churn.target, time.Now().UTC())
					} else {
						env = BuildMetricBatchEnvelope(h.TenantID, h.HostID, samplesPerBatch, time.Now().UTC())
					}
					req := &ingestv1.IngestBatchRequest{
						BatchId:  uuid.NewString(),
						Envelope: env,
					}
					if err := stream.Send(req); err != nil {
						rpcCancel()
						if soakCtx.Err() == nil {
							dropped.Add(uint64(samplesPerBatch))
						}
						continue
					}
					resp, err := stream.CloseAndRecv()
					rpcCancel()
					if err != nil {
						if soakCtx.Err() == nil {
							dropped.Add(uint64(samplesPerBatch))
						}
						continue
					}
					reservoir.add(time.Since(rpcStart))
					acc := resp.GetAcceptedCount()
					accepted.Add(acc)
					if acc < uint64(samplesPerBatch) {
						dropped.Add(uint64(samplesPerBatch) - acc)
					}
				}
			}
		}(w)
	}

	wg.Wait()
	<-progressDone
	elapsed := time.Since(start)
	att := attempted.Load()
	acc := accepted.Load()
	drp := dropped.Load()
	sustainedRPS := ComputeMetricsRate(acc, elapsed)
	dropRate := ComputeDropRate(att, drp)
	p50, p95, p99 := ComputeLatencyPercentiles(reservoir.snapshot())

	if opts != nil && opts.stats != nil {
		*opts.stats = soakStats{
			attempted:    att,
			accepted:     acc,
			dropped:      drp,
			sustainedRPS: sustainedRPS,
			dropRate:     dropRate,
			p50:          p50,
			p95:          p95,
			p99:          p99,
		}
	}

	log.Printf("SOAK SUMMARY: duration=%s attempted=%d accepted=%d dropped=%d sustained_rps=%.2f drop_rate=%.6f p50=%s p95=%s p99=%s",
		elapsed.Round(time.Millisecond), att, acc, drp, sustainedRPS, dropRate, p50, p95, p99)

	if err := CheckSoakSLO(sustainedRPS, targetRPS, dropRate, maxDropRate); err != nil {
		return acc, err
	}
	log.Printf("SOAK PASS: sustained_rps=%.2f target_rps=%.2f drop_rate=%.6f (<= %.6f)",
		sustainedRPS, targetRPS, dropRate, maxDropRate)
	return acc, nil
}

func main() {
	numHosts := flag.Int("hosts", 1000, "Number of simulated distinct hosts")
	samplesPerBatch := flag.Int("samples-per-batch", 200, "Samples per MetricBatch")
	batchesPerHost := flag.Int("batches-per-host", 1, "Batches per host in main burst")
	tailBatchesPerHost := flag.Int("tail-batches-per-host", 0, "Optional second-phase batches per host (for graceful restart)")
	tailPause := flag.Duration("tail-pause", 0, "Pause between main burst and tail phase")
	midpointMarker := flag.String("midpoint-marker", "", "Optional file path to touch after main burst completes")
	workers := flag.Int("workers", 100, "Concurrent gRPC worker goroutines")
	minRate := flag.Float64("min-rate", 50000, "Minimum sustained metrics/sec SLO")
	gatewayAddr := flag.String("gateway-addr", "127.0.0.1:9443", "Gateway mTLS gRPC address")
	caCertPath := flag.String("ca-cert", "deploy/certs/ca.crt", "Path to CA certificate")
	caKeyPath := flag.String("ca-key", "deploy/certs/ca.key", "Path to CA private key")
	chDSN := flag.String("ch-dsn", "clickhouse://default:dev_ch_pw@127.0.0.1:9000/zenvora", "ClickHouse DSN")
	verifyCH := flag.Bool("verify-clickhouse", false, "Verify ClickHouse metrics_samples delta equals accepted count")
	settleTimeout := flag.Duration("settle-timeout", 45*time.Second, "Timeout waiting for ClickHouse to settle")
	soakDuration := flag.Duration("duration", 0, "Optional soak test duration (e.g. 24h); 0s runs burst mode")
	targetRPS := flag.Float64("target-rps", 500000, "Target metrics/sec in soak mode")
	maxDropRate := flag.Float64("max-drop-rate", 0.001, "Maximum allowed drop rate in soak mode")
	seriesTarget := flag.Int("series-target", 0, "Target distinct active series for churn mode (e.g. 1000000)")
	churnInterval := flag.Duration("churn-interval", 60*time.Second, "Series revision rotation interval when --series-target > 0")
	profileStages := flag.Bool("profile-stages", false, "Scrape gateway (:8081), writer (:8083), and optional ClickHouse stage metrics every 10s")
	gatewayMetricsURL := flag.String("gateway-metrics-url", "http://127.0.0.1:8081/metrics", "Gateway Prometheus /metrics URL for stage profiler")
	writerMetricsURL := flag.String("writer-metrics-url", "http://127.0.0.1:8083/metrics", "Storage-writer Prometheus /metrics URL for stage profiler")
	reportPath := flag.String("report-path", "", "Optional JSON report output path (never contains secrets/tokens)")
	queryConcurrency := flag.Int("query-concurrency", 0, "Concurrent PromQL query workers (0 disables query runner)")
	apiURL := flag.String("api-url", "http://127.0.0.1:8000", "API base URL for concurrent PromQL runner")
	apiToken := flag.String("api-token", "", "API Bearer token (falls back to ZENVORA_API_TOKEN env; never logged)")
	promqlP95Max := flag.Duration("promql-p95-max", defaultPromQLMaxP95, "Strict upper bound for PromQL query p95 latency (< promql-p95-max)")
	tenantIDFlag := flag.String("tenant-id", "", "Optional fixed tenant UUID so mTLS loadgen and API Bearer token share one tenant")
	flag.Parse()

	resolvedToken := *apiToken
	if resolvedToken == "" {
		resolvedToken = strings.TrimSpace(os.Getenv("ZENVORA_API_TOKEN"))
	}

	var tenants []string
	if strings.TrimSpace(*tenantIDFlag) != "" {
		if _, err := uuid.Parse(strings.TrimSpace(*tenantIDFlag)); err != nil {
			log.Fatalf("invalid --tenant-id: %v", err)
		}
		tenants = []string{strings.TrimSpace(*tenantIDFlag)}
	} else {
		tenants = []string{
			uuid.NewString(),
			uuid.NewString(),
		}
	}

	var churn *churnConfig
	if *seriesTarget > 0 {
		churn = &churnConfig{
			target:   *seriesTarget,
			interval: *churnInterval,
			start:    time.Now(),
		}
		log.Printf("series churn enabled: series_target=%d churn_interval=%s", *seriesTarget, *churnInterval)
		if *seriesTarget > writerMaxSeenSeriesEntries {
			log.Printf("WARNING: series_target=%d exceeds storage/writer/writer.go:17 maxSeenSeriesEntries=%d; expect BatchWriter.seenSeries clears and elevated metrics_series inserts",
				*seriesTarget, writerMaxSeenSeriesEntries)
		}
	}

	runStart := time.Now().UTC()
	report := ScaleReport{
		Mode:            "burst",
		StartedAt:       runStart,
		Hosts:           *numHosts,
		TenantsCount:    len(tenants),
		Workers:         *workers,
		SamplesPerBatch: *samplesPerBatch,
		SeriesTarget:    *seriesTarget,
		Result:          "FAIL",
	}
	if *soakDuration > 0 {
		report.Mode = "soak"
		report.TargetRPS = *targetRPS
	}
	if *seriesTarget > 0 {
		report.ChurnInterval = churnInterval.String()
		if *seriesTarget > writerMaxSeenSeriesEntries {
			report.SeenSeriesThrashWarning = true
			report.SeenSeriesThrashNote = fmt.Sprintf(
				"series_target=%d exceeds storage/writer/writer.go:17 maxSeenSeriesEntries=%d",
				*seriesTarget, writerMaxSeenSeriesEntries,
			)
		}
	}
	finalizeReport := func(status, errMsg string) {
		report.FinishedAt = time.Now().UTC()
		report.DurationSeconds = report.FinishedAt.Sub(report.StartedAt).Seconds()
		report.Result = status
		report.Error = errMsg
		if err := writeScaleReport(*reportPath, report); err != nil {
			log.Printf("WARNING: failed to write report %q: %v", *reportPath, err)
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()

	var baselineCount uint64
	if *verifyCH {
		var err error
		baselineCount, err = queryClickHouseCount(ctx, *chDSN, tenants)
		if err != nil {
			finalizeReport("FAIL", fmt.Sprintf("query baseline ClickHouse count: %v", err))
			log.Fatalf("query baseline ClickHouse count: %v", err)
		}
		log.Printf("baseline ClickHouse metrics_samples count: %d", baselineCount)
	}

	signer, err := loadCASigner(*caCertPath, *caKeyPath)
	if err != nil {
		finalizeReport("FAIL", fmt.Sprintf("load CA signer: %v", err))
		log.Fatalf("load CA signer: %v", err)
	}

	hosts := BuildHostIdentities(*numHosts, tenants)
	tlsConfigs := make([]*tls.Config, len(hosts))
	for i, h := range hosts {
		cfg, err := signer.issueHostTLSConfig(h.TenantID, h.HostID)
		if err != nil {
			finalizeReport("FAIL", fmt.Sprintf("issue client cert for %s: %v", h.HostID, err))
			log.Fatalf("issue client cert for %s: %v", h.HostID, err)
		}
		tlsConfigs[i] = cfg
	}
	log.Printf("prepared %d simulated hosts across %d tenants", len(hosts), len(tenants))

	var profCancel context.CancelFunc
	var stopProfiler func() []StageSnapshot
	if *profileStages {
		var profCtx context.Context
		if *soakDuration > 0 {
			profCtx, profCancel = context.WithCancel(context.Background())
		} else {
			profCtx, profCancel = context.WithCancel(ctx)
		}
		stopProfiler = runStageProfiler(profCtx, defaultStageScrapeInterval, *gatewayMetricsURL, *writerMetricsURL, *chDSN, tenants, *verifyCH)
	}

	var promCancel context.CancelFunc
	promDone := make(chan PromQLRunResult, 1)
	if *queryConcurrency > 0 {
		var promCtx context.Context
		promCtx, promCancel = context.WithCancel(context.Background())
		log.Printf("starting concurrent PromQL runner: concurrency=%d api_url=%s p95_max=%s token_set=%t",
			*queryConcurrency, sanitizeURLForLog(*apiURL), *promqlP95Max, resolvedToken != "")
		go func() {
			promDone <- runPromQLBench(promCtx, *apiURL, resolvedToken, *queryConcurrency, *promqlP95Max, "system.cpu.utilization")
		}()
	}

	stopAux := func() {
		if profCancel != nil {
			profCancel()
			report.Stages = stopProfiler()
		}
		if promCancel != nil {
			promCancel()
			res := <-promDone
			report.PromQL = &res
			log.Printf("PROMQL SUMMARY: concurrency=%d requests=%d errors=%d p50=%.2fms p95=%.2fms p99=%.2fms slo_pass=%t",
				res.Concurrency, res.Requests, res.Errors, res.P50Ms, res.P95Ms, res.P99Ms, res.SLOPass)
		}
	}

	settleClickHouse := func(pollCtx context.Context, expected uint64) uint64 {
		var delta uint64
		deadline := time.Now().Add(*settleTimeout)
		for time.Now().Before(deadline) {
			current, err := queryClickHouseCount(pollCtx, *chDSN, tenants)
			if err == nil {
				delta = current - baselineCount
				if delta >= expected {
					break
				}
			}
			time.Sleep(500 * time.Millisecond)
		}
		log.Printf("ClickHouse settled: delta=%d expected=%d", delta, expected)
		return delta
	}

	if *soakDuration > 0 {
		soakCtx, soakCancel := context.WithTimeout(context.Background(), *soakDuration+30*time.Second)
		defer soakCancel()
		var stats soakStats
		soakAccepted, err := runSoak(soakCtx, hosts, tlsConfigs, *gatewayAddr, *workers, *samplesPerBatch, *soakDuration, *targetRPS, *maxDropRate, &soakOptions{
			churn: churn,
			stats: &stats,
		})
		stopAux()
		report.AttemptedSamples = stats.attempted
		report.AcceptedSamples = soakAccepted
		report.DroppedSamples = stats.dropped
		report.SustainedRPS = stats.sustainedRPS
		report.DropRate = stats.dropRate
		report.IngestP50Ms = float64(stats.p50.Microseconds()) / 1000.0
		report.IngestP95Ms = float64(stats.p95.Microseconds()) / 1000.0
		report.IngestP99Ms = float64(stats.p99.Microseconds()) / 1000.0

		if err != nil {
			finalizeReport("FAIL", err.Error())
			log.Fatalf("SOAK SLO FAILED: %v", err)
		}

		if *verifyCH {
			report.ClickHouseVerified = true
			settleCtx, settleCancel := context.WithTimeout(context.Background(), *settleTimeout+30*time.Second)
			defer settleCancel()
			chDelta := settleClickHouse(settleCtx, soakAccepted)
			report.ClickHouseDelta = chDelta
			if err := verifySoakCounts(soakAccepted, chDelta); err != nil {
				finalizeReport("FAIL", err.Error())
				log.Fatalf("SOAK ZERO-DROP FAILED: %v", err)
			}
			if parts, lag, err := queryClickHouseStageStats(settleCtx, *chDSN, tenants); err == nil {
				report.ClickHouseActiveParts = parts
				report.ClickHouseIngestLagMs = float64(lag.Microseconds()) / 1000.0
				if err := CheckIngestToQueryLag(lag, defaultIngestLagMax); err != nil {
					finalizeReport("FAIL", err.Error())
					log.Fatalf("SOAK LAG SLO FAILED: %v", err)
				}
			}
		}

		if report.PromQL != nil && !report.PromQL.SLOPass {
			finalizeReport("FAIL", report.PromQL.SLOError)
			log.Fatalf("PROMQL SLO FAILED: %s", report.PromQL.SLOError)
		}
		finalizeReport("PASS", "")
		return
	}

	accepted, elapsed, err := runPhase(ctx, hosts, tlsConfigs, *gatewayAddr, *workers, *batchesPerHost, *samplesPerBatch, churn)
	if err != nil {
		stopAux()
		finalizeReport("FAIL", fmt.Sprintf("burst load failed: %v", err))
		log.Fatalf("burst load failed: %v", err)
	}
	rate := ComputeMetricsRate(accepted, elapsed)
	log.Printf("burst complete: hosts=%d accepted=%d elapsed=%s rate=%.2f metrics/sec",
		len(hosts), accepted, elapsed.Round(time.Millisecond), rate)

	if *midpointMarker != "" {
		if err := os.WriteFile(*midpointMarker, []byte(fmt.Sprintf("%.2f\n", rate)), 0o644); err != nil {
			stopAux()
			finalizeReport("FAIL", fmt.Sprintf("write midpoint marker %q: %v", *midpointMarker, err))
			log.Fatalf("write midpoint marker %q: %v", *midpointMarker, err)
		}
	}

	totalAccepted := accepted
	if *tailBatchesPerHost > 0 {
		if *tailPause > 0 {
			time.Sleep(*tailPause)
		}
		tailAccepted, tailElapsed, err := runPhase(ctx, hosts, tlsConfigs, *gatewayAddr, *workers, *tailBatchesPerHost, *samplesPerBatch, churn)
		if err != nil {
			stopAux()
			finalizeReport("FAIL", fmt.Sprintf("tail load failed: %v", err))
			log.Fatalf("tail load failed: %v", err)
		}
		totalAccepted += tailAccepted
		log.Printf("tail phase complete: accepted=%d elapsed=%s total_accepted=%d",
			tailAccepted, tailElapsed.Round(time.Millisecond), totalAccepted)
	}

	stopAux()
	report.AcceptedSamples = totalAccepted
	report.SustainedRPS = rate

	var chDelta uint64
	if *verifyCH {
		report.ClickHouseVerified = true
		chDelta = settleClickHouse(ctx, totalAccepted)
		report.ClickHouseDelta = chDelta
		if parts, lag, err := queryClickHouseStageStats(ctx, *chDSN, tenants); err == nil {
			report.ClickHouseActiveParts = parts
			report.ClickHouseIngestLagMs = float64(lag.Microseconds()) / 1000.0
			if err := CheckIngestToQueryLag(lag, defaultIngestLagMax); err != nil {
				finalizeReport("FAIL", err.Error())
				log.Fatalf("SCALE-01 LAG SLO FAILED: %v", err)
			}
		}
	} else {
		chDelta = totalAccepted
	}

	if err := CheckScaleSLO(rate, *minRate, totalAccepted, chDelta); err != nil {
		finalizeReport("FAIL", err.Error())
		log.Fatalf("SCALE-01 SLO FAILED: %v", err)
	}
	if report.PromQL != nil && !report.PromQL.SLOPass {
		finalizeReport("FAIL", report.PromQL.SLOError)
		log.Fatalf("PROMQL SLO FAILED: %s", report.PromQL.SLOError)
	}
	finalizeReport("PASS", "")
	log.Printf("SCALE-01 PASS: rate=%.2f metrics/sec (>= %.2f), zero-drop verified (%d == %d)",
		rate, *minRate, chDelta, totalAccepted)
}
