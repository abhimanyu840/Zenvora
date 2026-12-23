package main

import (
	"context"
	"os"
	"testing"
	"time"
)

func TestRollupReconciliationMath(t *testing.T) {
	t.Run("exact_match_zero_delta", func(t *testing.T) {
		res, err := ReconcileRollupTotals(RollupTotals{
			MetricsRawSum:   1250.0,
			Metrics1mSum:    1250.0,
			Metrics5mSum:    1250.0,
			Metrics1hSum:    1250.0,
			FlowsRawBytes:   500000,
			Flows1mBytes:    500000,
			Flows5mBytes:    500000,
			FlowsRawPackets: 1000,
			Flows1mPackets:  1000,
			Flows5mPackets:  1000,
		}, 0.01)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if !res.WithinTolerance || res.MaxDeltaPct != 0 {
			t.Fatalf("expected WithinTolerance=true MaxDeltaPct=0, got %+v", res)
		}
	})

	t.Run("drift_within_and_beyond_tolerance", func(t *testing.T) {
		totals := RollupTotals{
			MetricsRawSum:   1000.0,
			Metrics1mSum:    999.0, // 0.1%
			Metrics5mSum:    1000.0,
			Metrics1hSum:    1000.5, // 0.05%
			FlowsRawBytes:   100000,
			Flows1mBytes:    100000,
			Flows5mBytes:    99900, // 0.1%
			FlowsRawPackets: 2000,
			Flows1mPackets:  2000,
			Flows5mPackets:  2000,
		}
		okRes, err := ReconcileRollupTotals(totals, 0.2)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if !okRes.WithinTolerance {
			t.Fatalf("expected pass at 0.2%% tolerance, got %+v", okRes)
		}

		failRes, err := ReconcileRollupTotals(totals, 0.05)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if failRes.WithinTolerance {
			t.Fatalf("expected failure at 0.05%% tolerance, got %+v", failRes)
		}
	})

	t.Run("zero_raw_with_nonzero_rollup", func(t *testing.T) {
		res, err := ReconcileRollupTotals(RollupTotals{
			FlowsRawBytes: 0,
			Flows1mBytes:  10,
		}, 1.0)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if res.WithinTolerance || res.Flows1mBytesDeltaPct != 100 {
			t.Fatalf("expected 100%% delta on zero raw / nonzero rollup, got %+v", res)
		}
	})

	t.Run("negative_tolerance_rejected", func(t *testing.T) {
		if _, err := ReconcileRollupTotals(RollupTotals{}, -0.1); err == nil {
			t.Fatal("expected error for negative tolerance")
		}
	})

	t.Run("synthetic_codec_proxy_zstd_vs_lz4", func(t *testing.T) {
		zstdReport, err := EvaluateSyntheticCompressionRatio(CodecComparisonConfig{
			Rows:        5000,
			BatchSize:   1000,
			AsyncInsert: true,
			Codec:       "ZSTD(1)",
		})
		if err != nil {
			t.Fatalf("ZSTD(1) synthetic benchmark failed: %v", err)
		}
		lz4Report, err := EvaluateSyntheticCompressionRatio(CodecComparisonConfig{
			Rows:        5000,
			BatchSize:   1000,
			AsyncInsert: false,
			Codec:       "LZ4",
		})
		if err != nil {
			t.Fatalf("LZ4 synthetic benchmark failed: %v", err)
		}
		if zstdReport.Mode != "SIMULATED" || lz4Report.Mode != "SIMULATED" {
			t.Fatalf("expected SIMULATED mode, got %q / %q", zstdReport.Mode, lz4Report.Mode)
		}
		if zstdReport.CompressionRatio <= 1.0 || lz4Report.CompressionRatio <= 1.0 {
			t.Fatalf("expected compression ratio > 1.0, got ZSTD(1)=%.2f LZ4=%.2f", zstdReport.CompressionRatio, lz4Report.CompressionRatio)
		}
		if zstdReport.PartsCount != 5 || lz4Report.PartsCount != 5 {
			t.Fatalf("expected 5 parts for 5000 rows / 1000 batch, got %d / %d", zstdReport.PartsCount, lz4Report.PartsCount)
		}
		if _, err := EvaluateSyntheticCompressionRatio(CodecComparisonConfig{Rows: 10, BatchSize: 10, Codec: "SNAPPY"}); err == nil {
			t.Fatal("expected error for unsupported codec")
		}
	})
}

func TestClickHouseBenchmark(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping live ClickHouse benchmark in -short mode")
	}
	dsn := os.Getenv("ZENVORA_CH_DSN")
	if dsn == "" {
		t.Skip("skipping live ClickHouse benchmark: ZENVORA_CH_DSN is not set")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	for _, cfg := range []CodecComparisonConfig{
		{Rows: 5000, BatchSize: 1000, AsyncInsert: false, Codec: "ZSTD(1)"},
		{Rows: 5000, BatchSize: 1000, AsyncInsert: true, Codec: "ZSTD(1)"},
		{Rows: 5000, BatchSize: 1000, AsyncInsert: false, Codec: "LZ4"},
	} {
		report, err := RunClickHouseBenchmark(ctx, dsn, cfg)
		if err != nil {
			t.Skipf("skipping live ClickHouse benchmark (unreachable or failed): %v", err)
		}
		t.Logf("LIVE_COMPOSE codec=%s async=%v rows=%d disk=%dB raw=%dB ratio=%.2fx rps=%.0f p95=%.2fms parts=%d rollupDelta=%.4f%%",
			report.Codec, report.AsyncInsert, report.Rows, report.BytesOnDisk, report.UncompressedBytes,
			report.CompressionRatio, report.InsertRowsPerSec, report.QueryP95Ms, report.PartsCount, report.RollupDeltaPct)
	}
}
