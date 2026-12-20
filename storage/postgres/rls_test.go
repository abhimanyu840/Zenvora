package postgres_test

import (
	"context"
	"database/sql"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	_ "github.com/jackc/pgx/v5/stdlib"
)

const (
	defaultPGMigrateDSN = "postgres://zenvora_migrator:dev_migrator_pw@127.0.0.1:5432/zenvora?sslmode=disable"
	defaultPGAppDSN     = "postgres://zenvora_app:dev_app_pw@127.0.0.1:5432/zenvora?sslmode=disable"
)

func openPostgres(t *testing.T, envKey, fallback string) *sql.DB {
	t.Helper()

	dsn := os.Getenv(envKey)
	if dsn == "" {
		if testing.Short() {
			t.Skipf("skipping PostgreSQL integration test in -short mode without %s", envKey)
		}
		dsn = fallback
	}

	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatalf("open postgres (%s): %v", envKey, err)
	}
	t.Cleanup(func() { _ = db.Close() })

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		t.Fatalf("ping postgres (%s): %v", envKey, err)
	}
	return db
}

func TestPGVectorHNSWExists(t *testing.T) {
	db := openPostgres(t, "ZENVORA_PG_MIGRATE_DSN", defaultPGMigrateDSN)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	var extCount int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM pg_extension WHERE extname = 'vector'`).Scan(&extCount); err != nil {
		t.Fatalf("query pg_extension: %v", err)
	}
	if extCount != 1 {
		t.Fatalf("expected vector extension to be installed, got count=%d", extCount)
	}

	var idxCount int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM pg_indexes WHERE tablename = 'rag_documents' AND indexname = 'idx_rag_documents_hnsw'`).Scan(&idxCount); err != nil {
		t.Fatalf("query pg_indexes: %v", err)
	}
	if idxCount != 1 {
		t.Fatalf("expected idx_rag_documents_hnsw index on rag_documents, got count=%d", idxCount)
	}
}

func TestRLSBlocksUnsetTenant(t *testing.T) {
	appDB := openPostgres(t, "ZENVORA_PG_APP_DSN", defaultPGAppDSN)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var count int
	if err := appDB.QueryRowContext(ctx, `SELECT count(*) FROM entities`).Scan(&count); err != nil {
		t.Fatalf("select entities without app.tenant_id: %v", err)
	}
	if count != 0 {
		t.Fatalf("expected 0 rows when app.tenant_id is unset, got %d", count)
	}

	tx, err := appDB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatalf("begin tx: %v", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `SELECT set_config('app.tenant_id', $1, true)`, ""); err != nil {
		t.Fatalf("set empty app.tenant_id: %v", err)
	}

	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM entities`).Scan(&count); err != nil {
		t.Fatalf("select entities with empty app.tenant_id: %v", err)
	}
	if count != 0 {
		t.Fatalf("expected 0 rows when app.tenant_id is empty, got %d", count)
	}

	_, err = tx.ExecContext(
		ctx,
		`INSERT INTO entities (id, tenant_id, entity_type, external_id, name) VALUES ($1, $2, $3, $4, $5)`,
		uuid.NewString(), uuid.NewString(), "host", "unset-host", "unset-host",
	)
	if err == nil {
		t.Fatal("expected RLS error on INSERT when app.tenant_id is empty, got nil")
	}
}

func TestRLSCrossTenantIsolation(t *testing.T) {
	migratorDB := openPostgres(t, "ZENVORA_PG_MIGRATE_DSN", defaultPGMigrateDSN)
	appDB := openPostgres(t, "ZENVORA_PG_APP_DSN", defaultPGAppDSN)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	tenantA := uuid.NewString()
	tenantB := uuid.NewString()
	entityA := uuid.NewString()
	entityB := uuid.NewString()

	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cleanCancel()
		_, _ = migratorDB.ExecContext(cleanCtx, `DELETE FROM tenants WHERE id IN ($1, $2)`, tenantA, tenantB)
	})

	if _, err := migratorDB.ExecContext(ctx, `INSERT INTO tenants (id, name, slug) VALUES ($1, $2, $3), ($4, $5, $6)`,
		tenantA, "Tenant A", "tenant-a-"+tenantA[:8],
		tenantB, "Tenant B", "tenant-b-"+tenantB[:8],
	); err != nil {
		t.Fatalf("migrator insert tenants: %v", err)
	}

	if _, err := migratorDB.ExecContext(ctx, `INSERT INTO entities (id, tenant_id, entity_type, external_id, name) VALUES ($1, $2, 'host', 'ext-a', 'Host A'), ($3, $4, 'host', 'ext-b', 'Host B')`,
		entityA, tenantA, entityB, tenantB,
	); err != nil {
		t.Fatalf("migrator insert entities: %v", err)
	}

	tx, err := appDB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatalf("begin app tx: %v", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `SELECT set_config('app.tenant_id', $1, true)`, tenantA); err != nil {
		t.Fatalf("set_config tenantA: %v", err)
	}

	var visibleCount int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM entities WHERE id = $1`, entityA).Scan(&visibleCount); err != nil {
		t.Fatalf("select tenantA entity: %v", err)
	}
	if visibleCount != 1 {
		t.Fatalf("expected Tenant A to see its own entity, got count=%d", visibleCount)
	}

	var leakedCount int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM entities WHERE id = $1`, entityB).Scan(&leakedCount); err != nil {
		t.Fatalf("select tenantB entity: %v", err)
	}
	if leakedCount != 0 {
		t.Fatalf("cross-tenant leak: Tenant A saw %d rows belonging to Tenant B", leakedCount)
	}

	res, err := tx.ExecContext(ctx, `UPDATE entities SET name = 'pwned' WHERE id = $1`, entityB)
	if err != nil {
		t.Fatalf("update tenantB entity: %v", err)
	}
	if n, _ := res.RowsAffected(); n != 0 {
		t.Fatalf("cross-tenant UPDATE affected %d rows, want 0", n)
	}

	res, err = tx.ExecContext(ctx, `DELETE FROM entities WHERE id = $1`, entityB)
	if err != nil {
		t.Fatalf("delete tenantB entity: %v", err)
	}
	if n, _ := res.RowsAffected(); n != 0 {
		t.Fatalf("cross-tenant DELETE affected %d rows, want 0", n)
	}

	_, err = tx.ExecContext(ctx, `INSERT INTO entities (id, tenant_id, entity_type, external_id, name) VALUES ($1, $2, 'host', 'spoof', 'Spoof')`,
		uuid.NewString(), tenantB,
	)
	if err == nil {
		t.Fatal("expected RLS error when Tenant A attempts to INSERT with Tenant B's tenant_id, got nil")
	}
}

func TestRLSPhase4TopologyCorrelation(t *testing.T) {
	migratorDB := openPostgres(t, "ZENVORA_PG_MIGRATE_DSN", defaultPGMigrateDSN)
	appDB := openPostgres(t, "ZENVORA_PG_APP_DSN", defaultPGAppDSN)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	// 1. Unset / empty app.tenant_id must return 0 rows and reject INSERTs.
	for _, table := range []string{"incident_alerts", "connector_watermarks"} {
		var count int
		if err := appDB.QueryRowContext(ctx, `SELECT count(*) FROM `+table).Scan(&count); err != nil {
			t.Fatalf("select %s without app.tenant_id: %v", table, err)
		}
		if count != 0 {
			t.Fatalf("expected 0 rows in %s when app.tenant_id is unset, got %d", table, count)
		}
	}

	unsetTx, err := appDB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatalf("begin unset tx: %v", err)
	}
	if _, err := unsetTx.ExecContext(ctx, `SELECT set_config('app.tenant_id', $1, true)`, ""); err != nil {
		_ = unsetTx.Rollback()
		t.Fatalf("set empty app.tenant_id: %v", err)
	}
	if _, err := unsetTx.ExecContext(
		ctx,
		`INSERT INTO connector_watermarks (id, tenant_id, connector_kind, connector_name) VALUES ($1, $2, 'servicenow', 'unset-sn')`,
		uuid.NewString(), uuid.NewString(),
	); err == nil {
		_ = unsetTx.Rollback()
		t.Fatal("expected RLS error on connector_watermarks INSERT when app.tenant_id is empty, got nil")
	}
	_ = unsetTx.Rollback()

	unsetAlertTx, err := appDB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatalf("begin unset alert tx: %v", err)
	}
	if _, err := unsetAlertTx.ExecContext(ctx, `SELECT set_config('app.tenant_id', $1, true)`, ""); err != nil {
		_ = unsetAlertTx.Rollback()
		t.Fatalf("set empty app.tenant_id for incident_alerts: %v", err)
	}
	if _, err := unsetAlertTx.ExecContext(
		ctx,
		`INSERT INTO incident_alerts (id, tenant_id, incident_id, host_id, metric_name) VALUES ($1, $2, $3, 'host-unset', 'cpu.usage')`,
		uuid.NewString(), uuid.NewString(), uuid.NewString(),
	); err == nil {
		_ = unsetAlertTx.Rollback()
		t.Fatal("expected RLS error on incident_alerts INSERT when app.tenant_id is empty, got nil")
	}
	_ = unsetAlertTx.Rollback()

	// 2. Cross-tenant isolation between Tenant A and Tenant B.
	tenantA := uuid.NewString()
	tenantB := uuid.NewString()
	incidentA := uuid.NewString()
	incidentB := uuid.NewString()
	alertA := uuid.NewString()
	alertB := uuid.NewString()
	wmA := uuid.NewString()
	wmB := uuid.NewString()

	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cleanCancel()
		_, _ = migratorDB.ExecContext(cleanCtx, `DELETE FROM tenants WHERE id IN ($1, $2)`, tenantA, tenantB)
	})

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO tenants (id, name, slug) VALUES ($1, $2, $3), ($4, $5, $6)`,
		tenantA, "Phase4 Tenant A", "p4-tenant-a-"+tenantA[:8],
		tenantB, "Phase4 Tenant B", "p4-tenant-b-"+tenantB[:8],
	); err != nil {
		t.Fatalf("migrator insert tenants: %v", err)
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO incidents (id, tenant_id, title, status, severity) VALUES ($1, $2, 'Inc A', 'open', 'warning'), ($3, $4, 'Inc B', 'open', 'critical')`,
		incidentA, tenantA, incidentB, tenantB,
	); err != nil {
		t.Fatalf("migrator insert incidents: %v", err)
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO incident_alerts (id, tenant_id, incident_id, host_id, metric_name, severity) VALUES ($1, $2, $3, 'host-a', 'cpu.usage', 'warning'), ($4, $5, $6, 'host-b', 'cpu.usage', 'critical')`,
		alertA, tenantA, incidentA, alertB, tenantB, incidentB,
	); err != nil {
		t.Fatalf("migrator insert incident_alerts: %v", err)
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO connector_watermarks (id, tenant_id, connector_kind, connector_name, records_synced) VALUES ($1, $2, 'servicenow', 'sn-a', 3), ($3, $4, 'servicenow', 'sn-b', 5)`,
		wmA, tenantA, wmB, tenantB,
	); err != nil {
		t.Fatalf("migrator insert connector_watermarks: %v", err)
	}

	tx, err := appDB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatalf("begin app tx: %v", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `SELECT set_config('app.tenant_id', $1, true)`, tenantA); err != nil {
		t.Fatalf("set_config tenantA: %v", err)
	}

	var ownAlerts, leakedAlerts int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM incident_alerts WHERE id = $1`, alertA).Scan(&ownAlerts); err != nil {
		t.Fatalf("select tenantA incident_alert: %v", err)
	}
	if ownAlerts != 1 {
		t.Fatalf("expected Tenant A to see 1 own incident_alert, got %d", ownAlerts)
	}
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM incident_alerts WHERE id = $1`, alertB).Scan(&leakedAlerts); err != nil {
		t.Fatalf("select tenantB incident_alert: %v", err)
	}
	if leakedAlerts != 0 {
		t.Fatalf("cross-tenant leak: Tenant A saw %d incident_alerts from Tenant B", leakedAlerts)
	}

	var ownWMs, leakedWMs int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM connector_watermarks WHERE id = $1`, wmA).Scan(&ownWMs); err != nil {
		t.Fatalf("select tenantA connector_watermark: %v", err)
	}
	if ownWMs != 1 {
		t.Fatalf("expected Tenant A to see 1 own connector_watermark, got %d", ownWMs)
	}
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM connector_watermarks WHERE id = $1`, wmB).Scan(&leakedWMs); err != nil {
		t.Fatalf("select tenantB connector_watermark: %v", err)
	}
	if leakedWMs != 0 {
		t.Fatalf("cross-tenant leak: Tenant A saw %d connector_watermarks from Tenant B", leakedWMs)
	}

	res, err := tx.ExecContext(ctx, `UPDATE incident_alerts SET host_id = 'pwned' WHERE id = $1`, alertB)
	if err != nil {
		t.Fatalf("update tenantB incident_alert: %v", err)
	}
	if n, _ := res.RowsAffected(); n != 0 {
		t.Fatalf("cross-tenant UPDATE on incident_alerts affected %d rows, want 0", n)
	}

	res, err = tx.ExecContext(ctx, `DELETE FROM connector_watermarks WHERE id = $1`, wmB)
	if err != nil {
		t.Fatalf("delete tenantB connector_watermark: %v", err)
	}
	if n, _ := res.RowsAffected(); n != 0 {
		t.Fatalf("cross-tenant DELETE on connector_watermarks affected %d rows, want 0", n)
	}

	if _, err := tx.ExecContext(ctx,
		`INSERT INTO connector_watermarks (id, tenant_id, connector_kind, connector_name) VALUES ($1, $2, 'servicenow', 'spoof-sn')`,
		uuid.NewString(), tenantB,
	); err == nil {
		t.Fatal("expected RLS error when Tenant A attempts to INSERT connector_watermarks for Tenant B, got nil")
	}

	if _, err := tx.ExecContext(ctx,
		`INSERT INTO incident_alerts (id, tenant_id, incident_id, host_id, metric_name) VALUES ($1, $2, $3, 'spoof-host', 'cpu.usage')`,
		uuid.NewString(), tenantB, incidentB,
	); err == nil {
		t.Fatal("expected RLS error when Tenant A attempts to INSERT incident_alerts for Tenant B, got nil")
	}
}

func TestPhase5RLSBlocksCrossTenant(t *testing.T) {
	migratorDB := openPostgres(t, "ZENVORA_PG_MIGRATE_DSN", defaultPGMigrateDSN)
	appDB := openPostgres(t, "ZENVORA_PG_APP_DSN", defaultPGAppDSN)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	phase5Tables := []string{
		"rca_results",
		"entity_source_records",
		"entity_merge_links",
		"entity_resolution_candidates",
		"sso_providers",
	}

	// 1. Unset app.tenant_id must return 0 rows on all 5 Phase 5 tables.
	for _, table := range phase5Tables {
		var count int
		if err := appDB.QueryRowContext(ctx, `SELECT count(*) FROM `+table).Scan(&count); err != nil {
			t.Fatalf("select %s without app.tenant_id: %v", table, err)
		}
		if count != 0 {
			t.Fatalf("expected 0 rows in %s when app.tenant_id is unset, got %d", table, count)
		}
	}

	// Empty app.tenant_id must reject INSERTs.
	unsetTx, err := appDB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatalf("begin unset tx: %v", err)
	}
	if _, err := unsetTx.ExecContext(ctx, `SELECT set_config('app.tenant_id', $1, true)`, ""); err != nil {
		_ = unsetTx.Rollback()
		t.Fatalf("set empty app.tenant_id: %v", err)
	}
	if _, err := unsetTx.ExecContext(
		ctx,
		`INSERT INTO sso_providers (id, tenant_id, protocol, name, issuer) VALUES ($1, $2, 'oidc', 'unset-sso', 'https://idp.example.com')`,
		uuid.NewString(), uuid.NewString(),
	); err == nil {
		_ = unsetTx.Rollback()
		t.Fatal("expected RLS error on sso_providers INSERT when app.tenant_id is empty, got nil")
	}
	_ = unsetTx.Rollback()

	// 2. Seed Tenant A and Tenant B rows across all 5 tables.
	tenantA := uuid.NewString()
	tenantB := uuid.NewString()
	entityA1, entityA2 := uuid.NewString(), uuid.NewString()
	entityB1, entityB2 := uuid.NewString(), uuid.NewString()
	incidentA, incidentB := uuid.NewString(), uuid.NewString()

	rcaA, rcaB := uuid.NewString(), uuid.NewString()
	srcA, srcB := uuid.NewString(), uuid.NewString()
	linkA, linkB := uuid.NewString(), uuid.NewString()
	candA, candB := uuid.NewString(), uuid.NewString()
	ssoA, ssoB := uuid.NewString(), uuid.NewString()

	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cleanCancel()
		_, _ = migratorDB.ExecContext(cleanCtx, `DELETE FROM tenants WHERE id IN ($1, $2)`, tenantA, tenantB)
	})

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO tenants (id, name, slug) VALUES ($1, $2, $3), ($4, $5, $6)`,
		tenantA, "Phase5 Tenant A", "p5-tenant-a-"+tenantA[:8],
		tenantB, "Phase5 Tenant B", "p5-tenant-b-"+tenantB[:8],
	); err != nil {
		t.Fatalf("migrator insert tenants: %v", err)
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO entities (id, tenant_id, entity_type, external_id, name) VALUES
		 ($1, $2, 'host', 'p5-a1', 'host-a1'),
		 ($3, $2, 'host', 'p5-a2', 'host-a2'),
		 ($4, $5, 'host', 'p5-b1', 'host-b1'),
		 ($6, $5, 'host', 'p5-b2', 'host-b2')`,
		entityA1, tenantA, entityA2, entityB1, tenantB, entityB2,
	); err != nil {
		t.Fatalf("migrator insert entities: %v", err)
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO incidents (id, tenant_id, title, status, severity) VALUES
		 ($1, $2, 'P5 Inc A', 'open', 'critical'),
		 ($3, $4, 'P5 Inc B', 'open', 'critical')`,
		incidentA, tenantA, incidentB, tenantB,
	); err != nil {
		t.Fatalf("migrator insert incidents: %v", err)
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO rca_results (id, tenant_id, incident_id, root_cause_entity_id) VALUES ($1, $2, $3, $4), ($5, $6, $7, $8)`,
		rcaA, tenantA, incidentA, entityA1,
		rcaB, tenantB, incidentB, entityB1,
	); err != nil {
		t.Fatalf("migrator insert rca_results: %v", err)
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO entity_source_records (id, tenant_id, entity_id, source_system, external_id, name) VALUES
		 ($1, $2, $3, 'dynatrace', 'HOST-A1', 'host-a1'),
		 ($4, $5, $6, 'dynatrace', 'HOST-B1', 'host-b1')`,
		srcA, tenantA, entityA1,
		srcB, tenantB, entityB1,
	); err != nil {
		t.Fatalf("migrator insert entity_source_records: %v", err)
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO entity_merge_links (id, tenant_id, canonical_entity_id, merged_entity_id, source_system, confidence) VALUES
		 ($1, $2, $3, $4, 'dynatrace', 0.95),
		 ($5, $6, $7, $8, 'dynatrace', 0.95)`,
		linkA, tenantA, entityA1, entityA2,
		linkB, tenantB, entityB1, entityB2,
	); err != nil {
		t.Fatalf("migrator insert entity_merge_links: %v", err)
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO entity_resolution_candidates (id, tenant_id, source_entity_id, target_entity_id, confidence) VALUES
		 ($1, $2, $3, $4, 0.72),
		 ($5, $6, $7, $8, 0.72)`,
		candA, tenantA, entityA1, entityA2,
		candB, tenantB, entityB1, entityB2,
	); err != nil {
		t.Fatalf("migrator insert entity_resolution_candidates: %v", err)
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO sso_providers (id, tenant_id, protocol, name, issuer) VALUES
		 ($1, $2, 'oidc', 'idp-a', 'https://idp-a.example.com'),
		 ($3, $4, 'oidc', 'idp-b', 'https://idp-b.example.com')`,
		ssoA, tenantA, ssoB, tenantB,
	); err != nil {
		t.Fatalf("migrator insert sso_providers: %v", err)
	}

	// 3. Query as appDB under Tenant A and assert isolation across all 5 tables.
	tx, err := appDB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatalf("begin app tx: %v", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `SELECT set_config('app.tenant_id', $1, true)`, tenantA); err != nil {
		t.Fatalf("set_config tenantA: %v", err)
	}

	checks := []struct {
		table string
		ownID string
		other string
	}{
		{"rca_results", rcaA, rcaB},
		{"entity_source_records", srcA, srcB},
		{"entity_merge_links", linkA, linkB},
		{"entity_resolution_candidates", candA, candB},
		{"sso_providers", ssoA, ssoB},
	}

	for _, c := range checks {
		var ownCount, leakedCount int
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM `+c.table+` WHERE id = $1`, c.ownID).Scan(&ownCount); err != nil {
			t.Fatalf("select own %s: %v", c.table, err)
		}
		if ownCount != 1 {
			t.Fatalf("expected Tenant A to see 1 own row in %s, got %d", c.table, ownCount)
		}
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM `+c.table+` WHERE id = $1`, c.other).Scan(&leakedCount); err != nil {
			t.Fatalf("select other %s: %v", c.table, err)
		}
		if leakedCount != 0 {
			t.Fatalf("cross-tenant leak in %s: Tenant A saw %d Tenant B rows", c.table, leakedCount)
		}
	}

	res, err := tx.ExecContext(ctx, `UPDATE sso_providers SET name = 'pwned' WHERE id = $1`, ssoB)
	if err != nil {
		t.Fatalf("update tenantB sso_providers: %v", err)
	}
	if n, _ := res.RowsAffected(); n != 0 {
		t.Fatalf("cross-tenant UPDATE on sso_providers affected %d rows, want 0", n)
	}

	res, err = tx.ExecContext(ctx, `DELETE FROM rca_results WHERE id = $1`, rcaB)
	if err != nil {
		t.Fatalf("delete tenantB rca_results: %v", err)
	}
	if n, _ := res.RowsAffected(); n != 0 {
		t.Fatalf("cross-tenant DELETE on rca_results affected %d rows, want 0", n)
	}

	if _, err := tx.ExecContext(ctx,
		`INSERT INTO sso_providers (id, tenant_id, protocol, name, issuer) VALUES ($1, $2, 'oidc', 'spoof', 'https://spoof.example.com')`,
		uuid.NewString(), tenantB,
	); err == nil {
		t.Fatal("expected RLS error when Tenant A attempts to INSERT sso_providers for Tenant B, got nil")
	}
}

func TestAuditLogsImmutableTrigger(t *testing.T) {
	migratorDB := openPostgres(t, "ZENVORA_PG_MIGRATE_DSN", defaultPGMigrateDSN)
	appDB := openPostgres(t, "ZENVORA_PG_APP_DSN", defaultPGAppDSN)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	tenantID := uuid.NewString()
	auditID := uuid.NewString()

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO tenants (id, name, slug) VALUES ($1, $2, $3)`,
		tenantID, "Audit Imm Tenant", "audit-imm-"+tenantID[:8],
	); err != nil {
		t.Fatalf("migrator insert tenant: %v", err)
	}

	// Insert audit_logs row as zenvora_app under app.tenant_id.
	tx, err := appDB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatalf("begin app tx: %v", err)
	}
	if _, err := tx.ExecContext(ctx, `SELECT set_config('app.tenant_id', $1, true)`, tenantID); err != nil {
		_ = tx.Rollback()
		t.Fatalf("set_config tenantID: %v", err)
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO audit_logs (id, tenant_id, action, resource_type, resource_id, metadata) VALUES ($1, $2, 'test.audit.create', 'test_resource', 'res-1', '{"ok":true}'::jsonb)`,
		auditID, tenantID,
	); err != nil {
		_ = tx.Rollback()
		t.Fatalf("app insert audit_logs: %v", err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit app audit_logs insert: %v", err)
	}

	// 1. UPDATE and DELETE as zenvora_app must fail.
	appMutTx, err := appDB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatalf("begin appMutTx: %v", err)
	}
	if _, err := appMutTx.ExecContext(ctx, `SELECT set_config('app.tenant_id', $1, true)`, tenantID); err != nil {
		_ = appMutTx.Rollback()
		t.Fatalf("set_config appMutTx: %v", err)
	}
	if _, err := appMutTx.ExecContext(ctx, `UPDATE audit_logs SET action = 'tampered' WHERE id = $1`, auditID); err == nil {
		_ = appMutTx.Rollback()
		t.Fatal("expected UPDATE on audit_logs as zenvora_app to fail, got nil")
	}
	_ = appMutTx.Rollback()

	appDelTx, err := appDB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatalf("begin appDelTx: %v", err)
	}
	if _, err := appDelTx.ExecContext(ctx, `SELECT set_config('app.tenant_id', $1, true)`, tenantID); err != nil {
		_ = appDelTx.Rollback()
		t.Fatalf("set_config appDelTx: %v", err)
	}
	if _, err := appDelTx.ExecContext(ctx, `DELETE FROM audit_logs WHERE id = $1`, auditID); err == nil {
		_ = appDelTx.Rollback()
		t.Fatal("expected DELETE on audit_logs as zenvora_app to fail, got nil")
	}
	_ = appDelTx.Rollback()

	// 2. UPDATE and DELETE even as zenvora_migrator (table owner) must be rejected by trg_audit_logs_immutable.
	if _, err := migratorDB.ExecContext(ctx, `UPDATE audit_logs SET action = 'tampered' WHERE id = $1`, auditID); err == nil {
		t.Fatal("expected UPDATE on audit_logs as migrator to fail via trg_audit_logs_immutable, got nil")
	}
	if _, err := migratorDB.ExecContext(ctx, `DELETE FROM audit_logs WHERE id = $1`, auditID); err == nil {
		t.Fatal("expected DELETE on audit_logs as migrator to fail via trg_audit_logs_immutable, got nil")
	}
}

func TestUniversalTelemetryRLS(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	migratorDB := openPostgres(t, "ZENVORA_PG_MIGRATE_DSN", defaultPGMigrateDSN)
	appDB := openPostgres(t, "ZENVORA_PG_APP_DSN", defaultPGAppDSN)

	tenantA := uuid.NewString()
	tenantB := uuid.NewString()
	profileA := uuid.NewString()
	profileB := uuid.NewString()
	targetB := uuid.NewString()
	endpointB := uuid.NewString()

	for _, tid := range []string{tenantA, tenantB} {
		if _, err := migratorDB.ExecContext(ctx, `INSERT INTO tenants (id, name, slug) VALUES ($1, $2, $3)`, tid, "Tenant "+tid[:8], "slug-"+tid[:8]); err != nil {
			t.Fatalf("insert tenant %s: %v", tid, err)
		}
	}
	t.Cleanup(func() {
		_, _ = migratorDB.ExecContext(context.Background(), `DELETE FROM tenants WHERE id IN ($1, $2)`, tenantA, tenantB)
	})

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO telemetry_mapping_profiles (id, tenant_id, name, vendor_family) VALUES ($1, $2, 'prof-a', 'custom_json'), ($3, $4, 'prof-b', 'redfish')`,
		profileA, tenantA, profileB, tenantB,
	); err != nil {
		t.Fatalf("insert profiles: %v", err)
	}
	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO telemetry_poll_targets (id, tenant_id, site_id, target_id, profile_id, base_url) VALUES ($1, $2, 'dc1', 'array-b', $3, 'https://10.0.0.10')`,
		targetB, tenantB, profileB,
	); err != nil {
		t.Fatalf("insert targetB: %v", err)
	}
	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO json_ingest_endpoints (id, tenant_id, slug, profile_id) VALUES ($1, $2, 'ops-center-b', $3)`,
		endpointB, tenantB, profileB,
	); err != nil {
		t.Fatalf("insert endpointB: %v", err)
	}

	tx, err := appDB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatalf("begin app tx: %v", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `SELECT set_config('app.tenant_id', $1, true)`, tenantA); err != nil {
		t.Fatalf("set_config tenantA: %v", err)
	}

	var count int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM telemetry_mapping_profiles`).Scan(&count); err != nil {
		t.Fatalf("select profiles as tenantA: %v", err)
	}
	if count != 1 {
		t.Fatalf("expected 1 profile visible to tenantA, got %d", count)
	}

	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM telemetry_poll_targets`).Scan(&count); err != nil {
		t.Fatalf("select targets as tenantA: %v", err)
	}
	if count != 0 {
		t.Fatalf("expected 0 targets visible to tenantA, got %d", count)
	}

	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM json_ingest_endpoints`).Scan(&count); err != nil {
		t.Fatalf("select endpoints as tenantA: %v", err)
	}
	if count != 0 {
		t.Fatalf("expected 0 json endpoints visible to tenantA, got %d", count)
	}

	res, err := tx.ExecContext(ctx, `UPDATE telemetry_mapping_profiles SET description = 'hijacked' WHERE id = $1`, profileB)
	if err != nil {
		t.Fatalf("cross-tenant update exec: %v", err)
	}
	if affected, _ := res.RowsAffected(); affected != 0 {
		t.Fatalf("expected 0 rows affected on cross-tenant update, got %d", affected)
	}
}

func TestSaasConnectionsRLS(t *testing.T) {
	migratorDB := openPostgres(t, "ZENVORA_PG_MIGRATE_DSN", defaultPGMigrateDSN)
	appDB := openPostgres(t, "ZENVORA_PG_APP_DSN", defaultPGAppDSN)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	saasTables := []string{
		"data_source_connections",
		"connector_configs",
		"agent_enrollment_tokens",
		"ai_engine_configs",
	}

	// 1. Unset app.tenant_id must return 0 rows on all 4 Phase 8 tables.
	for _, table := range saasTables {
		var count int
		if err := appDB.QueryRowContext(ctx, `SELECT count(*) FROM `+table).Scan(&count); err != nil {
			t.Fatalf("select %s without app.tenant_id: %v", table, err)
		}
		if count != 0 {
			t.Fatalf("expected 0 rows in %s when app.tenant_id is unset, got %d", table, count)
		}
	}

	// Empty app.tenant_id must reject INSERTs.
	unsetTx, err := appDB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatalf("begin unset tx: %v", err)
	}
	if _, err := unsetTx.ExecContext(ctx, `SELECT set_config('app.tenant_id', $1, true)`, ""); err != nil {
		_ = unsetTx.Rollback()
		t.Fatalf("set empty app.tenant_id: %v", err)
	}
	if _, err := unsetTx.ExecContext(
		ctx,
		`INSERT INTO data_source_connections (id, tenant_id, kind, name, endpoint_url) VALUES ($1, $2, 'clickhouse', 'unset-ch', 'http://10.0.0.5:8123')`,
		uuid.NewString(), uuid.NewString(),
	); err == nil {
		_ = unsetTx.Rollback()
		t.Fatal("expected RLS error on data_source_connections INSERT when app.tenant_id is empty, got nil")
	}
	_ = unsetTx.Rollback()

	// 2. Seed Tenant A and Tenant B rows across all 4 tables.
	tenantA := uuid.NewString()
	tenantB := uuid.NewString()
	dsA, dsB := uuid.NewString(), uuid.NewString()
	connA, connB := uuid.NewString(), uuid.NewString()
	tokA, tokB := uuid.NewString(), uuid.NewString()
	tokRevoked, tokExpired := uuid.NewString(), uuid.NewString()
	aiA, aiB := uuid.NewString(), uuid.NewString()

	hashA := "hash-a-" + uuid.NewString()
	hashB := "hash-b-" + uuid.NewString()
	hashRevoked := "hash-revoked-" + uuid.NewString()
	hashExpired := "hash-expired-" + uuid.NewString()

	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cleanCancel()
		_, _ = migratorDB.ExecContext(cleanCtx, `DELETE FROM tenants WHERE id IN ($1, $2)`, tenantA, tenantB)
	})

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO tenants (id, name, slug) VALUES ($1, $2, $3), ($4, $5, $6)`,
		tenantA, "Phase8 Tenant A", "p8-tenant-a-"+tenantA[:8],
		tenantB, "Phase8 Tenant B", "p8-tenant-b-"+tenantB[:8],
	); err != nil {
		t.Fatalf("migrator insert tenants: %v", err)
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO data_source_connections (id, tenant_id, kind, name, endpoint_url, secret_ref) VALUES
		 ($1, $2, 'clickhouse', 'ch-a', 'https://ch-a.example.com:8443', 'prod/ch'),
		 ($3, $4, 'clickhouse', 'ch-b', 'https://ch-b.example.com:8443', 'prod/ch')`,
		dsA, tenantA, dsB, tenantB,
	); err != nil {
		t.Fatalf("migrator insert data_source_connections: %v", err)
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO connector_configs (id, tenant_id, kind, name, base_url, secret_ref) VALUES
		 ($1, $2, 'servicenow', 'sn-a', 'https://sn-a.example.com', 'prod/sn'),
		 ($3, $4, 'servicenow', 'sn-b', 'https://sn-b.example.com', 'prod/sn')`,
		connA, tenantA, connB, tenantB,
	); err != nil {
		t.Fatalf("migrator insert connector_configs: %v", err)
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO agent_enrollment_tokens (id, tenant_id, token_hash, os_target, expires_at) VALUES
		 ($1, $2, $3, 'linux_amd64', now() + interval '15 minutes'),
		 ($4, $5, $6, 'windows_amd64', now() + interval '15 minutes')`,
		tokA, tenantA, hashA, tokB, tenantB, hashB,
	); err != nil {
		t.Fatalf("migrator insert agent_enrollment_tokens: %v", err)
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO agent_enrollment_tokens (id, tenant_id, token_hash, os_target, expires_at, revoked_at) VALUES
		 ($1, $2, $3, 'linux_amd64', now() + interval '15 minutes', now())`,
		tokRevoked, tenantA, hashRevoked,
	); err != nil {
		t.Fatalf("migrator insert revoked token: %v", err)
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO agent_enrollment_tokens (id, tenant_id, token_hash, os_target, created_at, expires_at) VALUES
		 ($1, $2, $3, 'linux_arm64', now() - interval '2 hours', now() - interval '1 hour')`,
		tokExpired, tenantA, hashExpired,
	); err != nil {
		t.Fatalf("migrator insert expired token: %v", err)
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO ai_engine_configs (id, tenant_id, provider, endpoint_url, model_name) VALUES
		 ($1, $2, 'vllm', 'https://llm-a.example.com', 'llama3'),
		 ($3, $4, 'ollama', 'https://llm-b.example.com', 'qwen2')`,
		aiA, tenantA, aiB, tenantB,
	); err != nil {
		t.Fatalf("migrator insert ai_engine_configs: %v", err)
	}

	// 3. Query as appDB under Tenant A and assert cross-tenant isolation.
	tx, err := appDB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatalf("begin app tx: %v", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `SELECT set_config('app.tenant_id', $1, true)`, tenantA); err != nil {
		t.Fatalf("set_config tenantA: %v", err)
	}

	checks := []struct {
		table string
		ownID string
		other string
	}{
		{"data_source_connections", dsA, dsB},
		{"connector_configs", connA, connB},
		{"agent_enrollment_tokens", tokA, tokB},
		{"ai_engine_configs", aiA, aiB},
	}

	for _, c := range checks {
		var ownCount, leakedCount int
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM `+c.table+` WHERE id = $1`, c.ownID).Scan(&ownCount); err != nil {
			t.Fatalf("select own %s: %v", c.table, err)
		}
		if ownCount != 1 {
			t.Fatalf("expected Tenant A to see 1 own row in %s, got %d", c.table, ownCount)
		}
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM `+c.table+` WHERE id = $1`, c.other).Scan(&leakedCount); err != nil {
			t.Fatalf("select other %s: %v", c.table, err)
		}
		if leakedCount != 0 {
			t.Fatalf("cross-tenant leak in %s: Tenant A saw %d Tenant B rows", c.table, leakedCount)
		}
	}

	res, err := tx.ExecContext(ctx, `UPDATE data_source_connections SET name = 'pwned' WHERE id = $1`, dsB)
	if err != nil {
		t.Fatalf("update tenantB data_source_connections: %v", err)
	}
	if n, _ := res.RowsAffected(); n != 0 {
		t.Fatalf("cross-tenant UPDATE on data_source_connections affected %d rows, want 0", n)
	}

	res, err = tx.ExecContext(ctx, `DELETE FROM connector_configs WHERE id = $1`, connB)
	if err != nil {
		t.Fatalf("delete tenantB connector_configs: %v", err)
	}
	if n, _ := res.RowsAffected(); n != 0 {
		t.Fatalf("cross-tenant DELETE on connector_configs affected %d rows, want 0", n)
	}

	if _, err := tx.ExecContext(ctx,
		`INSERT INTO ai_engine_configs (id, tenant_id, provider) VALUES ($1, $2, 'template')`,
		uuid.NewString(), tenantB,
	); err == nil {
		t.Fatal("expected RLS error when Tenant A attempts to INSERT ai_engine_configs for Tenant B, got nil")
	}
	_ = tx.Rollback()

	// 4. Verify atomic single-use consume_enrollment_token behavior via appDB.
	var claimedID, claimedTenant, claimedOS string
	var claimedExp, claimedUsed time.Time
	if err := appDB.QueryRowContext(ctx,
		`SELECT token_id, tenant_id, os_target, expires_at, used_at FROM consume_enrollment_token($1, $2)`,
		hashA, "host-a-01",
	).Scan(&claimedID, &claimedTenant, &claimedOS, &claimedExp, &claimedUsed); err != nil {
		t.Fatalf("consume valid token: %v", err)
	}
	if claimedID != tokA || claimedTenant != tenantA || claimedOS != "linux_amd64" {
		t.Fatalf("unexpected claimed token metadata: id=%s tenant=%s os=%s", claimedID, claimedTenant, claimedOS)
	}

	// Second consume of the same token must return sql.ErrNoRows.
	var dummy string
	if err := appDB.QueryRowContext(ctx,
		`SELECT token_id FROM consume_enrollment_token($1, $2)`,
		hashA, "host-a-02",
	).Scan(&dummy); err != sql.ErrNoRows {
		t.Fatalf("expected sql.ErrNoRows on replay of consumed token, got %v", err)
	}

	// Revoked and expired tokens must also return sql.ErrNoRows.
	if err := appDB.QueryRowContext(ctx,
		`SELECT token_id FROM consume_enrollment_token($1, $2)`,
		hashRevoked, "host-revoked",
	).Scan(&dummy); err != sql.ErrNoRows {
		t.Fatalf("expected sql.ErrNoRows on revoked token, got %v", err)
	}
	if err := appDB.QueryRowContext(ctx,
		`SELECT token_id FROM consume_enrollment_token($1, $2)`,
		hashExpired, "host-expired",
	).Scan(&dummy); err != sql.ErrNoRows {
		t.Fatalf("expected sql.ErrNoRows on expired token, got %v", err)
	}
}
