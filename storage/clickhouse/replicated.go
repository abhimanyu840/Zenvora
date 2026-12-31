package clickhouse

import (
	"fmt"
	"io/fs"
	"path"
	"regexp"
	"strings"
	"testing/fstest"
)

// AllowedReplicatedMigrations enumerates the ClickHouse migrations explicitly
// reviewed for Replicated*MergeTree + ON CLUSTER rewriting. WrapReplicatedFS
// fails closed if another migration file is added without updating this map.
var AllowedReplicatedMigrations = map[string]struct{}{
	"00001_init_telemetry.sql": {},
	"00002_logs_events.sql":    {},
	"00003_flows.sql":          {},
	"00004_otel_traces.sql":    {},
}

var (
	clusterNameRegexp = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

	gooseDownRegexp = regexp.MustCompile(`(?im)^[ \t]*--[ \t]*\+goose[ \t]+Down\b`)

	// Matches a CREATE TABLE IF NOT EXISTS [db.]<table> statement up to its terminating semicolon.
	createTableStmtRegexp = regexp.MustCompile(
		`(?is)(CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+(?:[A-Za-z_][A-Za-z0-9_]*\.)?[A-Za-z_][A-Za-z0-9_]*)(\s+ON\s+CLUSTER\s+[A-Za-z_][A-Za-z0-9_]*)?(.*?;)`,
	)
	tableNameExtractRegexp = regexp.MustCompile(
		`(?i)CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+(?:[A-Za-z_][A-Za-z0-9_]*\.)?([A-Za-z_][A-Za-z0-9_]*)`,
	)

	// Matches CREATE MATERIALIZED VIEW IF NOT EXISTS [db.]<mv> with optional ON CLUSTER.
	createMVRegexp = regexp.MustCompile(
		`(?i)(CREATE\s+MATERIALIZED\s+VIEW\s+IF\s+NOT\s+EXISTS\s+(?:[A-Za-z_][A-Za-z0-9_]*\.)?[A-Za-z_][A-Za-z0-9_]*)(\s+ON\s+CLUSTER\s+[A-Za-z_][A-Za-z0-9_]*)?`,
	)

	// Matches ENGINE = <EngineName>(<args>) inside a CREATE TABLE body.
	engineClauseRegexp = regexp.MustCompile(`(?i)\bENGINE\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)`)
	colIdentRegexp     = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
)

// RewriteReplicatedDDL rewrites ClickHouse Up-migration DDL for HA replicated
// deployments. It injects `ON CLUSTER <clusterName>` into `CREATE TABLE` and
// `CREATE MATERIALIZED VIEW` statements and rewrites the four supported
// MergeTree engines into their `Replicated*MergeTree` equivalents using
// `{cluster}`, `{shard}`, `{database}`, and `{replica}` Keeper macros.
//
// Any unrecognized MergeTree engine variant causes an error (fail closed).
// Statements after `-- +goose Down` are returned untouched. Already-replicated
// engines and existing `ON CLUSTER` clauses are left unchanged (idempotent).
//
// Note: Goose's `goose_db_version` tracking table remains local to the
// ClickHouse replica targeted by the migrator. Operators running HA migrations
// should always target a single consistent replica ordinal (e.g. replica 0).
func RewriteReplicatedDDL(sql string, clusterName string) (string, error) {
	clusterName = strings.TrimSpace(clusterName)
	if !clusterNameRegexp.MatchString(clusterName) {
		return "", fmt.Errorf("invalid ClickHouse cluster name %q: must match %s", clusterName, clusterNameRegexp.String())
	}

	upSQL := sql
	downSQL := ""
	if loc := gooseDownRegexp.FindStringIndex(sql); loc != nil {
		upSQL = sql[:loc[0]]
		downSQL = sql[loc[0]:]
	}

	// 1. Rewrite CREATE TABLE statements (inject ON CLUSTER + rewrite ENGINE).
	var rewriteErr error
	upSQL = createTableStmtRegexp.ReplaceAllStringFunc(upSQL, func(stmt string) string {
		if rewriteErr != nil {
			return stmt
		}
		parts := createTableStmtRegexp.FindStringSubmatch(stmt)
		if len(parts) != 4 {
			return stmt
		}
		header, existingCluster, body := parts[1], parts[2], parts[3]

		nameMatch := tableNameExtractRegexp.FindStringSubmatch(header)
		if len(nameMatch) != 2 {
			rewriteErr = fmt.Errorf("could not extract table name from statement header: %q", header)
			return stmt
		}
		tableName := nameMatch[1]

		clusterClause := existingCluster
		if strings.TrimSpace(clusterClause) == "" {
			clusterClause = " ON CLUSTER " + clusterName
		}

		var engineMatched bool
		body = engineClauseRegexp.ReplaceAllStringFunc(body, func(clause string) string {
			if rewriteErr != nil {
				return clause
			}
			em := engineClauseRegexp.FindStringSubmatch(clause)
			if len(em) != 3 {
				return clause
			}
			engine := em[1]
			args := strings.TrimSpace(em[2])

			if strings.HasPrefix(strings.ToLower(engine), "replicated") {
				engineMatched = true
				return clause
			}

			if !strings.Contains(strings.ToLower(engine), "mergetree") {
				return clause
			}

			engineMatched = true
			zkPath := fmt.Sprintf("'/clickhouse/tables/{cluster}/{shard}/{database}/%s'", tableName)

			switch strings.ToLower(engine) {
			case "mergetree":
				if args != "" {
					rewriteErr = fmt.Errorf("unsupported MergeTree(%s) variant on table %q", args, tableName)
					return clause
				}
				return fmt.Sprintf("ENGINE = ReplicatedMergeTree(%s, '{replica}')", zkPath)
			case "replacingmergetree":
				if args == "" || !colIdentRegexp.MatchString(args) {
					rewriteErr = fmt.Errorf("unsupported ReplacingMergeTree(%s) variant on table %q", args, tableName)
					return clause
				}
				return fmt.Sprintf("ENGINE = ReplicatedReplacingMergeTree(%s, '{replica}', %s)", zkPath, args)
			case "aggregatingmergetree":
				if args != "" {
					rewriteErr = fmt.Errorf("unsupported AggregatingMergeTree(%s) variant on table %q", args, tableName)
					return clause
				}
				return fmt.Sprintf("ENGINE = ReplicatedAggregatingMergeTree(%s, '{replica}')", zkPath)
			case "summingmergetree":
				if args != "" {
					rewriteErr = fmt.Errorf("unsupported SummingMergeTree(%s) variant on table %q", args, tableName)
					return clause
				}
				return fmt.Sprintf("ENGINE = ReplicatedSummingMergeTree(%s, '{replica}')", zkPath)
			default:
				rewriteErr = fmt.Errorf("unsupported ClickHouse MergeTree engine variant %q on table %q", engine, tableName)
				return clause
			}
		})
		if rewriteErr != nil {
			return stmt
		}
		if !engineMatched {
			return stmt
		}
		return header + clusterClause + body
	})
	if rewriteErr != nil {
		return "", rewriteErr
	}

	// 2. Inject ON CLUSTER into CREATE MATERIALIZED VIEW statements.
	upSQL = createMVRegexp.ReplaceAllStringFunc(upSQL, func(mv string) string {
		parts := createMVRegexp.FindStringSubmatch(mv)
		if len(parts) != 3 {
			return mv
		}
		header, existingCluster := parts[1], parts[2]
		if strings.TrimSpace(existingCluster) != "" {
			return mv
		}
		return header + " ON CLUSTER " + clusterName
	})

	return upSQL + downSQL, nil
}

// WrapReplicatedFS returns an in-memory fstest.MapFS containing the ClickHouse
// migrations from fsys/dir rewritten via RewriteReplicatedDDL. It is strictly
// scoped to AllowedReplicatedMigrations (00001..00004) and fails closed if an
// unexpected SQL migration file is present.
func WrapReplicatedFS(fsys fs.FS, dir string, clusterName string) (fs.FS, error) {
	entries, err := fs.ReadDir(fsys, dir)
	if err != nil {
		return nil, fmt.Errorf("read ClickHouse migrations dir %q: %w", dir, err)
	}

	out := make(fstest.MapFS, len(entries))
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if !strings.HasSuffix(strings.ToLower(name), ".sql") {
			continue
		}
		if _, ok := AllowedReplicatedMigrations[name]; !ok {
			return nil, fmt.Errorf("unreviewed ClickHouse migration %q is not in AllowedReplicatedMigrations (00001..00004)", name)
		}

		fullPath := path.Join(dir, name)
		raw, err := fs.ReadFile(fsys, fullPath)
		if err != nil {
			return nil, fmt.Errorf("read migration %q: %w", fullPath, err)
		}

		rewritten, err := RewriteReplicatedDDL(string(raw), clusterName)
		if err != nil {
			return nil, fmt.Errorf("rewrite migration %q: %w", name, err)
		}

		out[fullPath] = &fstest.MapFile{
			Data: []byte(rewritten),
			Mode: 0o644,
		}
	}

	if len(out) == 0 {
		return nil, fmt.Errorf("no SQL migrations found in %q", dir)
	}

	return out, nil
}
