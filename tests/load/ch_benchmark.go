package main

import (
	"bytes"
	"compress/flate"
	"context"
	"encoding/binary"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/ClickHouse/clickhouse-go/v2"
	"github.com/google/uuid"
)

const maxBenchRows = 10_000_000

// CodecComparisonConfig controls a ClickHouse storage codec / insert-mode benchmark run.
type CodecComparisonConfig struct {
	Rows        int
	BatchSize   int
	AsyncInsert bool
	Codec       string // "ZSTD(1)" or "LZ4"
}

// EvidenceLabelForBenchmarkMode maps a BenchmarkReport Mode to the Phase 57 8-label taxonomy.
func EvidenceLabelForBenchmarkMode(mode string) string {
	switch strings.ToUpper(strings.TrimSpace(mode)) {
	case "SIMULATED":
		return "SIMULATED"
	case "LIVE_COMPOSE":
		return "LOCAL_INTEGRATION_TESTED"
	default:
		return "UNIT_TESTED"
	}
}

// BenchmarkReport captures storage compression, insert throughput, query latency,
// merge pressure (system.parts), and rollup reconciliation metrics.
type BenchmarkReport struct {
	Codec             string   `json:"codec"`
	AsyncInsert       bool     `json:"async_insert"`
	Rows              int      `json:"rows"`
	BytesOnDisk       uint64   `json:"bytes_on_disk"`
	UncompressedBytes uint64   `json:"uncompressed_bytes"`
	CompressionRatio  float64  `json:"compression_ratio"`
	InsertRowsPerSec  float64  `json:"insert_rows_per_sec"`
	QueryP95Ms        float64  `json:"query_p95_ms"`
	PartsCount        uint64   `json:"parts_count"`
	RollupDeltaPct    float64  `json:"rollup_delta_pct"`
	Mode              string   `json:"mode"` // "SIMULATED" or "LIVE_COMPOSE"
	EvidenceLabel     string   `json:"evidence_label"`
	Notes             []string `json:"notes,omitempty"`
}

// RollupTotals holds raw vs rolled-up totals across metrics and flows tables.
type RollupTotals struct {
	MetricsRawSum   float64
	Metrics1mSum    float64
	Metrics5mSum    float64
	Metrics1hSum    float64
	FlowsRawBytes   uint64
	Flows1mBytes    uint64
	Flows5mBytes    uint64
	FlowsRawPackets uint64
	Flows1mPackets  uint64
	Flows5mPackets  uint64
}

// RollupReconciliationResult reports percentage deltas between raw tables and rollups.
type RollupReconciliationResult struct {
	Metrics1mDeltaPct    float64
	Metrics5mDeltaPct    float64
	Metrics1hDeltaPct    float64
	Flows1mBytesDeltaPct float64
	Flows5mBytesDeltaPct float64
	Flows1mPktsDeltaPct  float64
	Flows5mPktsDeltaPct  float64
	MaxDeltaPct          float64
	WithinTolerance      bool
}

func normalizeCodec(codec string) (string, error) {
	switch strings.ToUpper(strings.TrimSpace(codec)) {
	case "ZSTD(1)":
		return "ZSTD(1)", nil
	case "LZ4":
		return "LZ4", nil
	default:
		return "", fmt.Errorf("unsupported codec %q: expected ZSTD(1) or LZ4", codec)
	}
}

func pctDelta(raw, rolled float64) float64 {
	if raw == 0 {
		if rolled == 0 {
			return 0
		}
		return 100
	}
	return math.Abs(rolled-raw) / math.Abs(raw) * 100
}

// ReconcileRollupTotals computes percentage deltas for metrics_samples -> metrics_1m/5m/1h
// and flows_raw -> flows_1m/5m and checks whether all deltas are within tolerancePct.
func ReconcileRollupTotals(totals RollupTotals, tolerancePct float64) (RollupReconciliationResult, error) {
	if tolerancePct < 0 {
		return RollupReconciliationResult{}, fmt.Errorf("tolerancePct must be non-negative, got %f", tolerancePct)
	}
	res := RollupReconciliationResult{
		Metrics1mDeltaPct:    pctDelta(totals.MetricsRawSum, totals.Metrics1mSum),
		Metrics5mDeltaPct:    pctDelta(totals.MetricsRawSum, totals.Metrics5mSum),
		Metrics1hDeltaPct:    pctDelta(totals.MetricsRawSum, totals.Metrics1hSum),
		Flows1mBytesDeltaPct: pctDelta(float64(totals.FlowsRawBytes), float64(totals.Flows1mBytes)),
		Flows5mBytesDeltaPct: pctDelta(float64(totals.FlowsRawBytes), float64(totals.Flows5mBytes)),
		Flows1mPktsDeltaPct:  pctDelta(float64(totals.FlowsRawPackets), float64(totals.Flows1mPackets)),
		Flows5mPktsDeltaPct:  pctDelta(float64(totals.FlowsRawPackets), float64(totals.Flows5mPackets)),
	}
	maxD := res.Metrics1mDeltaPct
	for _, d := range []float64{
		res.Metrics5mDeltaPct,
		res.Metrics1hDeltaPct,
		res.Flows1mBytesDeltaPct,
		res.Flows5mBytesDeltaPct,
		res.Flows1mPktsDeltaPct,
		res.Flows5mPktsDeltaPct,
	} {
		if d > maxD {
			maxD = d
		}
	}
	res.MaxDeltaPct = maxD
	res.WithinTolerance = maxD <= tolerancePct
	return res, nil
}

func validateCodecComparisonConfig(cfg CodecComparisonConfig) (string, error) {
	codec, err := normalizeCodec(cfg.Codec)
	if err != nil {
		return "", err
	}
	if cfg.Rows <= 0 {
		return "", fmt.Errorf("rows must be > 0, got %d", cfg.Rows)
	}
	if cfg.Rows > maxBenchRows {
		return "", fmt.Errorf("rows must be <= %d, got %d", maxBenchRows, cfg.Rows)
	}
	if cfg.BatchSize <= 0 {
		return "", fmt.Errorf("batch size must be > 0, got %d", cfg.BatchSize)
	}
	return codec, nil
}

// EvaluateSyntheticCompressionRatio runs an offline deterministic codec proxy comparison
// using stdlib compress/flate (BestSpeed for LZ4 proxy, DefaultCompression for ZSTD(1) proxy)
// over synthetic metrics_samples-shaped payloads so unit tests require no live ClickHouse.
func EvaluateSyntheticCompressionRatio(cfg CodecComparisonConfig) (BenchmarkReport, error) {
	codec, err := validateCodecComparisonConfig(cfg)
	if err != nil {
		return BenchmarkReport{}, err
	}

	// Build deterministic synthetic rows mirroring metrics_samples columns:
	// timestamp (8 bytes delta-ish), value (8 bytes float64), counter_value (8 bytes uint64).
	raw := make([]byte, 0, cfg.Rows*24)
	var buf [24]byte
	baseTs := int64(1796472000000)
	for i := 0; i < cfg.Rows; i++ {
		binary.LittleEndian.PutUint64(buf[0:8], uint64(baseTs+int64(i)*1000))
		val := 42.5 + 0.25*math.Sin(float64(i)/10.0)
		binary.LittleEndian.PutUint64(buf[8:16], math.Float64bits(val))
		binary.LittleEndian.PutUint64(buf[16:24], uint64(1_000_000+i*128))
		raw = append(raw, buf[:]...)
	}

	level := flate.DefaultCompression
	if codec == "LZ4" {
		level = flate.BestSpeed
	}

	start := time.Now()
	var compressed bytes.Buffer
	w, err := flate.NewWriter(&compressed, level)
	if err != nil {
		return BenchmarkReport{}, fmt.Errorf("create flate writer: %w", err)
	}
	if _, err := w.Write(raw); err != nil {
		_ = w.Close()
		return BenchmarkReport{}, fmt.Errorf("write synthetic rows: %w", err)
	}
	if err := w.Close(); err != nil {
		return BenchmarkReport{}, fmt.Errorf("close flate writer: %w", err)
	}
	elapsed := time.Since(start)
	if elapsed <= 0 {
		elapsed = time.Microsecond
	}

	uncomp := uint64(len(raw))
	comp := uint64(compressed.Len())
	if comp == 0 {
		comp = 1
	}
	ratio := float64(uncomp) / float64(comp)
	parts := uint64((cfg.Rows + cfg.BatchSize - 1) / cfg.BatchSize)

	return BenchmarkReport{
		Codec:             codec,
		AsyncInsert:       cfg.AsyncInsert,
		Rows:              cfg.Rows,
		BytesOnDisk:       comp,
		UncompressedBytes: uncomp,
		CompressionRatio:  ratio,
		InsertRowsPerSec:  float64(cfg.Rows) / elapsed.Seconds(),
		QueryP95Ms:        0,
		PartsCount:        parts,
		RollupDeltaPct:    0,
		Mode:              "SIMULATED",
		EvidenceLabel:     EvidenceLabelForBenchmarkMode("SIMULATED"),
		Notes: []string{
			"Offline proxy using stdlib compress/flate (BestSpeed ~ LZ4, DefaultCompression ~ ZSTD(1)); does not measure live ClickHouse Gorilla/Delta/T64/ZSTD(1) codecs or merge tree parts.",
		},
	}, nil
}

// RunClickHouseBenchmark executes a live ClickHouse codec, insert-mode, merge-pressure
// (system.parts), query-latency, and rollup-reconciliation benchmark against dsn.
// It creates and drops a temporary table and never modifies existing migrations.
func RunClickHouseBenchmark(ctx context.Context, dsn string, cfg CodecComparisonConfig) (BenchmarkReport, error) {
	codec, err := validateCodecComparisonConfig(cfg)
	if err != nil {
		return BenchmarkReport{}, err
	}
	if strings.TrimSpace(dsn) == "" {
		return BenchmarkReport{}, fmt.Errorf("clickhouse dsn is empty")
	}

	opts, err := clickhouse.ParseDSN(dsn)
	if err != nil {
		return BenchmarkReport{}, fmt.Errorf("parse clickhouse dsn: %w", err)
	}
	conn, err := clickhouse.Open(opts)
	if err != nil {
		return BenchmarkReport{}, fmt.Errorf("open clickhouse: %w", err)
	}
	defer func() { _ = conn.Close() }()

	if err := conn.Ping(ctx); err != nil {
		return BenchmarkReport{}, fmt.Errorf("ping clickhouse: %w", err)
	}

	tableName := fmt.Sprintf("zenvora_bench_codec_%d", time.Now().UTC().UnixNano())
	createSQL := fmt.Sprintf(`CREATE TABLE %s (
		tenant_id     UUID,
		series_id     UUID,
		timestamp     DateTime64(3, 'UTC') CODEC(Delta(8), %s),
		value         Float64 CODEC(Gorilla, %s),
		counter_value UInt64 CODEC(Delta(8), %s)
	) ENGINE = MergeTree()
	PARTITION BY toYYYYMMDD(timestamp)
	ORDER BY (tenant_id, series_id, timestamp)`, tableName, codec, codec, codec)

	if err := conn.Exec(ctx, createSQL); err != nil {
		return BenchmarkReport{}, fmt.Errorf("create benchmark table %s: %w", tableName, err)
	}
	defer func() {
		dropCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = conn.Exec(dropCtx, "DROP TABLE IF EXISTS "+tableName)
	}()

	tenantID := uuid.MustParse("00000000-0000-0000-0000-000000000001")
	seriesID := uuid.MustParse("00000000-0000-0000-0000-000000000101")
	baseTime := time.Now().UTC().Truncate(time.Hour)

	insertStart := time.Now()
	insertCtx := ctx
	if cfg.AsyncInsert {
		insertCtx = clickhouse.Context(ctx, clickhouse.WithSettings(clickhouse.Settings{
			"async_insert":          1,
			"wait_for_async_insert": 1,
		}))
	}

	inserted := 0
	for inserted < cfg.Rows {
		end := inserted + cfg.BatchSize
		if end > cfg.Rows {
			end = cfg.Rows
		}
		batch, err := conn.PrepareBatch(insertCtx, fmt.Sprintf("INSERT INTO %s (tenant_id, series_id, timestamp, value, counter_value)", tableName))
		if err != nil {
			return BenchmarkReport{}, fmt.Errorf("prepare batch: %w", err)
		}
		for i := inserted; i < end; i++ {
			ts := baseTime.Add(time.Duration(i) * time.Second)
			val := 42.5 + 0.25*math.Sin(float64(i)/10.0)
			if err := batch.Append(tenantID, seriesID, ts, val, uint64(1_000_000+i*128)); err != nil {
				return BenchmarkReport{}, fmt.Errorf("append row %d: %w", i, err)
			}
		}
		if err := batch.Send(); err != nil {
			return BenchmarkReport{}, fmt.Errorf("send batch: %w", err)
		}
		inserted = end
	}
	insertElapsed := time.Since(insertStart)
	if insertElapsed <= 0 {
		insertElapsed = time.Microsecond
	}

	var compBytes, uncompBytes, partsCount uint64
	partsQuery := `SELECT sum(data_compressed_bytes), sum(data_uncompressed_bytes), count()
		FROM system.parts
		WHERE active = 1 AND table = $1 AND database = currentDatabase()`
	if err := conn.QueryRow(ctx, partsQuery, tableName).Scan(&compBytes, &uncompBytes, &partsCount); err != nil {
		return BenchmarkReport{}, fmt.Errorf("query system.parts for %s: %w", tableName, err)
	}

	// Measure aggregation query p95 across 10 iterations.
	const queryRuns = 10
	latencies := make([]float64, 0, queryRuns)
	for i := 0; i < queryRuns; i++ {
		qStart := time.Now()
		var cnt uint64
		var avgVal float64
		q := fmt.Sprintf("SELECT count(), avg(value) FROM %s WHERE tenant_id = $1", tableName)
		if err := conn.QueryRow(ctx, q, tenantID).Scan(&cnt, &avgVal); err != nil {
			return BenchmarkReport{}, fmt.Errorf("aggregation query %d: %w", i, err)
		}
		latencies = append(latencies, float64(time.Since(qStart).Microseconds())/1000.0)
	}
	sort.Float64s(latencies)
	p95Idx := int(math.Ceil(0.95*float64(len(latencies)))) - 1
	if p95Idx < 0 {
		p95Idx = 0
	}
	if p95Idx >= len(latencies) {
		p95Idx = len(latencies) - 1
	}

	ratio := 0.0
	if compBytes > 0 {
		ratio = float64(uncompBytes) / float64(compBytes)
	}

	report := BenchmarkReport{
		Codec:             codec,
		AsyncInsert:       cfg.AsyncInsert,
		Rows:              cfg.Rows,
		BytesOnDisk:       compBytes,
		UncompressedBytes: uncompBytes,
		CompressionRatio:  ratio,
		InsertRowsPerSec:  float64(cfg.Rows) / insertElapsed.Seconds(),
		QueryP95Ms:        latencies[p95Idx],
		PartsCount:        partsCount,
		Mode:              "LIVE_COMPOSE",
		EvidenceLabel:     EvidenceLabelForBenchmarkMode("LIVE_COMPOSE"),
	}

	// Best-effort reconciliation against production tables when present.
	totals, err := queryRollupTotals(ctx, conn)
	if err != nil {
		report.Notes = append(report.Notes, fmt.Sprintf("rollup reconciliation skipped: %v", err))
	} else {
		rec, err := ReconcileRollupTotals(totals, 0.5)
		if err != nil {
			report.Notes = append(report.Notes, fmt.Sprintf("rollup reconciliation error: %v", err))
		} else {
			report.RollupDeltaPct = rec.MaxDeltaPct
			if !rec.WithinTolerance {
				report.Notes = append(report.Notes, fmt.Sprintf("rollup delta %.2f%% exceeds 0.50%% tolerance", rec.MaxDeltaPct))
			}
		}
	}

	return report, nil
}

func queryRollupTotals(ctx context.Context, conn clickhouse.Conn) (RollupTotals, error) {
	var t RollupTotals
	if err := conn.QueryRow(ctx, "SELECT coalesce(sum(value), 0) FROM metrics_samples").Scan(&t.MetricsRawSum); err != nil {
		return t, err
	}
	if err := conn.QueryRow(ctx, "SELECT coalesce(sum(avg_v * cnt_v), 0) FROM (SELECT avgMerge(avg_val) AS avg_v, countMerge(sample_count) AS cnt_v FROM metrics_1m GROUP BY tenant_id, series_id, window_start)").Scan(&t.Metrics1mSum); err != nil {
		return t, err
	}
	if err := conn.QueryRow(ctx, "SELECT coalesce(sum(avg_v * cnt_v), 0) FROM (SELECT avgMerge(avg_val) AS avg_v, countMerge(sample_count) AS cnt_v FROM metrics_5m GROUP BY tenant_id, series_id, window_start)").Scan(&t.Metrics5mSum); err != nil {
		return t, err
	}
	if err := conn.QueryRow(ctx, "SELECT coalesce(sum(avg_v * cnt_v), 0) FROM (SELECT avgMerge(avg_val) AS avg_v, countMerge(sample_count) AS cnt_v FROM metrics_1h GROUP BY tenant_id, series_id, window_start)").Scan(&t.Metrics1hSum); err != nil {
		return t, err
	}
	if err := conn.QueryRow(ctx, "SELECT coalesce(sum(bytes), 0), coalesce(sum(packets), 0) FROM flows_raw").Scan(&t.FlowsRawBytes, &t.FlowsRawPackets); err != nil {
		return t, err
	}
	if err := conn.QueryRow(ctx, "SELECT coalesce(sum(bytes), 0), coalesce(sum(packets), 0) FROM flows_1m").Scan(&t.Flows1mBytes, &t.Flows1mPackets); err != nil {
		return t, err
	}
	if err := conn.QueryRow(ctx, "SELECT coalesce(sum(bytes), 0), coalesce(sum(packets), 0) FROM flows_5m").Scan(&t.Flows5mBytes, &t.Flows5mPackets); err != nil {
		return t, err
	}
	return t, nil
}
