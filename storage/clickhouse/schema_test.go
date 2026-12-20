package clickhouse_test

import (
	"context"
	"database/sql"
	"os"
	"strings"
	"testing"
	"time"

	_ "github.com/ClickHouse/clickhouse-go/v2"
	"github.com/google/uuid"
)

const defaultCHDSN = "clickhouse://default:dev_ch_pw@127.0.0.1:9000/zenvora"

func openClickHouse(t *testing.T) *sql.DB {
	t.Helper()

	dsn := os.Getenv("ZENVORA_CH_DSN")
	if dsn == "" {
		if testing.Short() {
			t.Skip("skipping ClickHouse integration test in -short mode without ZENVORA_CH_DSN")
		}
		dsn = defaultCHDSN
	}

	db, err := sql.Open("clickhouse", dsn)
	if err != nil {
		t.Fatalf("open clickhouse: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		t.Fatalf("ping clickhouse: %v", err)
	}
	return db
}

func TestClickHouseCodecs(t *testing.T) {
	db := openClickHouse(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	rows, err := db.QueryContext(ctx, `
		SELECT table, name, type, compression_codec
		FROM system.columns
		WHERE database = currentDatabase()
		  AND table IN ('metrics_series', 'metrics_samples')
	`)
	if err != nil {
		t.Fatalf("query system.columns: %v", err)
	}
	defer rows.Close()

	type colMeta struct {
		typ   string
		codec string
	}
	cols := make(map[string]colMeta)
	for rows.Next() {
		var table, name, typ, codec string
		if err := rows.Scan(&table, &name, &typ, &codec); err != nil {
			t.Fatalf("scan system.columns: %v", err)
		}
		cols[table+"."+name] = colMeta{typ: typ, codec: codec}
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("rows err: %v", err)
	}

	assertCodec := func(key string, wantSubstrings ...string) {
		t.Helper()
		meta, ok := cols[key]
		if !ok {
			t.Fatalf("missing column %s", key)
		}
		for _, want := range wantSubstrings {
			if !strings.Contains(meta.codec, want) {
				t.Errorf("column %s codec = %q, want substring %q", key, meta.codec, want)
			}
		}
	}

	assertCodec("metrics_samples.value", "Gorilla", "ZSTD(1)")
	assertCodec("metrics_samples.timestamp", "Delta(8)", "ZSTD(1)")
	assertCodec("metrics_samples.counter_value", "Delta(8)", "ZSTD(1)")

	for _, idCol := range []string{"metrics_series.series_id", "metrics_series.host_id", "metrics_samples.series_id"} {
		meta, ok := cols[idCol]
		if !ok {
			t.Fatalf("missing column %s", idCol)
		}
		if strings.Contains(meta.typ, "LowCardinality") {
			t.Errorf("column %s type = %q, must NOT use LowCardinality", idCol, meta.typ)
		}
	}
}

func TestClickHouseSchemaAndRollups(t *testing.T) {
	db := openClickHouse(t)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	tenantID := uuid.NewString()
	seriesID := uuid.NewString()
	now := time.Now().UTC().Truncate(time.Minute)

	if _, err := db.ExecContext(ctx, `
		INSERT INTO metrics_series (tenant_id, series_id, host_id, metric_name, unit, kind, labels)
		VALUES ($1, $2, $3, $4, $5, $6, map('env', 'test'))
	`, tenantID, seriesID, "host-test-01", "cpu.utilization", "percent", "gauge"); err != nil {
		t.Fatalf("insert metrics_series: %v", err)
	}

	samples := []struct {
		ts    time.Time
		val   float64
		count uint64
	}{
		{ts: now.Add(5 * time.Second), val: 10.0, count: 100},
		{ts: now.Add(15 * time.Second), val: 30.0, count: 200},
	}

	for _, s := range samples {
		if _, err := db.ExecContext(ctx, `
			INSERT INTO metrics_samples (tenant_id, series_id, timestamp, value, counter_value)
			VALUES ($1, $2, $3, $4, $5)
		`, tenantID, seriesID, s.ts, s.val, s.count); err != nil {
			t.Fatalf("insert metrics_samples: %v", err)
		}
	}

	for _, table := range []string{"metrics_1m", "metrics_5m", "metrics_1h"} {
		var minV, maxV, avgV float64
		var cnt uint64
		query := "SELECT minMerge(min_val), maxMerge(max_val), avgMerge(avg_val), countMerge(sample_count) FROM " + table + " WHERE tenant_id = $1 AND series_id = $2"
		if err := db.QueryRowContext(ctx, query, tenantID, seriesID).Scan(&minV, &maxV, &avgV, &cnt); err != nil {
			t.Fatalf("query %s: %v", table, err)
		}
		if cnt != 2 || minV != 10.0 || maxV != 30.0 || avgV != 20.0 {
			t.Errorf("%s rollup got min=%v max=%v avg=%v count=%d, want min=10 max=30 avg=20 count=2", table, minV, maxV, avgV, cnt)
		}
	}
}
