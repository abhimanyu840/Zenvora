package clickhouse_test

import (
	"io/fs"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/abhimanyu840/Zenvora/storage"
	ch "github.com/abhimanyu840/Zenvora/storage/clickhouse"
)

func TestRewriteReplicatedDDL(t *testing.T) {
	const cluster = "zenvora_ha"

	wrapped, err := ch.WrapReplicatedFS(storage.ClickHouseMigrations, "clickhouse/migrations", cluster)
	if err != nil {
		t.Fatalf("WrapReplicatedFS failed: %v", err)
	}

	expectedFiles := []string{
		"00001_init_telemetry.sql",
		"00002_logs_events.sql",
		"00003_flows.sql",
		"00004_otel_traces.sql",
	}

	expectedTables := map[string][]string{
		"00001_init_telemetry.sql": {
			"CREATE TABLE IF NOT EXISTS metrics_series ON CLUSTER zenvora_ha",
			"ENGINE = ReplicatedReplacingMergeTree('/clickhouse/tables/{cluster}/{shard}/{database}/metrics_series', '{replica}', updated_at)",
			"CREATE TABLE IF NOT EXISTS metrics_samples ON CLUSTER zenvora_ha",
			"ENGINE = ReplicatedMergeTree('/clickhouse/tables/{cluster}/{shard}/{database}/metrics_samples', '{replica}')",
			"CREATE TABLE IF NOT EXISTS metrics_1m ON CLUSTER zenvora_ha",
			"ENGINE = ReplicatedAggregatingMergeTree('/clickhouse/tables/{cluster}/{shard}/{database}/metrics_1m', '{replica}')",
			"CREATE TABLE IF NOT EXISTS metrics_5m ON CLUSTER zenvora_ha",
			"ENGINE = ReplicatedAggregatingMergeTree('/clickhouse/tables/{cluster}/{shard}/{database}/metrics_5m', '{replica}')",
			"CREATE TABLE IF NOT EXISTS metrics_1h ON CLUSTER zenvora_ha",
			"ENGINE = ReplicatedAggregatingMergeTree('/clickhouse/tables/{cluster}/{shard}/{database}/metrics_1h', '{replica}')",
			"CREATE MATERIALIZED VIEW IF NOT EXISTS mv_metrics_samples_to_1m ON CLUSTER zenvora_ha",
			"CREATE MATERIALIZED VIEW IF NOT EXISTS mv_metrics_1m_to_5m ON CLUSTER zenvora_ha",
			"CREATE MATERIALIZED VIEW IF NOT EXISTS mv_metrics_5m_to_1h ON CLUSTER zenvora_ha",
			"CODEC(Gorilla, ZSTD(1))",
			"TTL toDateTime(timestamp) + INTERVAL 30 DAY DELETE;",
		},
		"00002_logs_events.sql": {
			"CREATE TABLE IF NOT EXISTS logs ON CLUSTER zenvora_ha",
			"ENGINE = ReplicatedMergeTree('/clickhouse/tables/{cluster}/{shard}/{database}/logs', '{replica}')",
			"CREATE TABLE IF NOT EXISTS events ON CLUSTER zenvora_ha",
			"ENGINE = ReplicatedMergeTree('/clickhouse/tables/{cluster}/{shard}/{database}/events', '{replica}')",
		},
		"00003_flows.sql": {
			"CREATE TABLE IF NOT EXISTS flows_raw ON CLUSTER zenvora_ha",
			"ENGINE = ReplicatedMergeTree('/clickhouse/tables/{cluster}/{shard}/{database}/flows_raw', '{replica}')",
			"CREATE TABLE IF NOT EXISTS flows_1m ON CLUSTER zenvora_ha",
			"ENGINE = ReplicatedSummingMergeTree('/clickhouse/tables/{cluster}/{shard}/{database}/flows_1m', '{replica}')",
			"CREATE TABLE IF NOT EXISTS flows_5m ON CLUSTER zenvora_ha",
			"ENGINE = ReplicatedSummingMergeTree('/clickhouse/tables/{cluster}/{shard}/{database}/flows_5m', '{replica}')",
			"CREATE MATERIALIZED VIEW IF NOT EXISTS mv_flows_raw_to_1m ON CLUSTER zenvora_ha",
			"CREATE MATERIALIZED VIEW IF NOT EXISTS mv_flows_raw_to_5m ON CLUSTER zenvora_ha",
		},
		"00004_otel_traces.sql": {
			"CREATE TABLE IF NOT EXISTS otel_traces ON CLUSTER zenvora_ha",
			"ENGINE = ReplicatedMergeTree('/clickhouse/tables/{cluster}/{shard}/{database}/otel_traces', '{replica}')",
			"INDEX idx_trace_id trace_id TYPE bloom_filter(0.01) GRANULARITY 1",
		},
	}

	mvCount := 0
	for _, file := range expectedFiles {
		t.Run(file, func(t *testing.T) {
			path := "clickhouse/migrations/" + file
			gotBytes, err := fs.ReadFile(wrapped, path)
			if err != nil {
				t.Fatalf("read wrapped %s: %v", path, err)
			}
			got := string(gotBytes)

			for _, want := range expectedTables[file] {
				if !strings.Contains(got, want) {
					t.Errorf("%s missing expected fragment:\n  want: %s\n  got:\n%s", file, want, got)
				}
			}

			// Down section must remain untouched (no ON CLUSTER injected after -- +goose Down).
			if idx := strings.Index(got, "-- +goose Down"); idx != -1 {
				if strings.Contains(got[idx:], "ON CLUSTER") {
					t.Errorf("%s Down section must remain untouched, found ON CLUSTER", file)
				}
			}

			// Idempotency: rewriting a second time produces identical output.
			twice, err := ch.RewriteReplicatedDDL(got, cluster)
			if err != nil {
				t.Fatalf("second RewriteReplicatedDDL(%s) failed: %v", file, err)
			}
			if twice != got {
				t.Errorf("%s rewrite is not idempotent", file)
			}

			mvCount += strings.Count(got, "CREATE MATERIALIZED VIEW IF NOT EXISTS ")
		})
	}

	if mvCount != 5 {
		t.Errorf("expected 5 materialized views across 00001..00004, got %d", mvCount)
	}
}

func TestRewriteReplicatedDDL_UnknownEngineFailsClosed(t *testing.T) {
	badSQL := `-- +goose Up
CREATE TABLE IF NOT EXISTS mystery_tbl
(
    id UInt64
)
ENGINE = CollapsingMergeTree(sign)
ORDER BY id;
`
	if _, err := ch.RewriteReplicatedDDL(badSQL, "zenvora_ha"); err == nil {
		t.Fatal("expected error for unsupported MergeTree engine variant, got nil")
	}

	badClusterSQL := `-- +goose Up
CREATE TABLE IF NOT EXISTS ok_tbl (id UInt64) ENGINE = MergeTree() ORDER BY id;
`
	if _, err := ch.RewriteReplicatedDDL(badClusterSQL, "bad;cluster"); err == nil {
		t.Fatal("expected error for invalid cluster name, got nil")
	}
}

func TestWrapReplicatedFS_UnreviewedMigrationFailsClosed(t *testing.T) {
	fsys := fstest.MapFS{
		"clickhouse/migrations/00001_init_telemetry.sql": {
			Data: []byte("-- +goose Up\nCREATE TABLE IF NOT EXISTS t (id UInt64) ENGINE = MergeTree() ORDER BY id;\n"),
		},
		"clickhouse/migrations/00005_future.sql": {
			Data: []byte("-- +goose Up\nCREATE TABLE IF NOT EXISTS t2 (id UInt64) ENGINE = MergeTree() ORDER BY id;\n"),
		},
	}

	if _, err := ch.WrapReplicatedFS(fsys, "clickhouse/migrations", "zenvora_ha"); err == nil {
		t.Fatal("expected error for unreviewed migration 00005_future.sql, got nil")
	}
}
