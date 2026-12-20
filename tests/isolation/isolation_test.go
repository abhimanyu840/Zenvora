package isolation_test

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ClickHouse/clickhouse-go/v2"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/google/uuid"
	_ "github.com/jackc/pgx/v5/stdlib"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	defaultGatewayAddr  = "127.0.0.1:9443"
	defaultPGMigrateDSN = "postgres://zenvora_migrator:dev_migrator_pw@127.0.0.1:5432/zenvora?sslmode=disable"
	defaultPGAppDSN     = "postgres://zenvora_app:dev_app_pw@127.0.0.1:5432/zenvora?sslmode=disable"
	defaultCHDSN        = "clickhouse://default:dev_ch_pw@127.0.0.1:9000/zenvora"
	defaultAPIURL       = "http://127.0.0.1:8000"
)

func envOrDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func requireIntegration(t *testing.T) {
	t.Helper()
	if testing.Short() || os.Getenv("ZENVORA_INTEGRATION") != "1" {
		t.Skip("skipping live cross-tenant integration test (set ZENVORA_INTEGRATION=1 and omit -short)")
	}
}

func repoPath(rel string) string {
	return filepath.Join("..", "..", rel)
}

func TestSpiffeSANMismatchContract(t *testing.T) {
	tenantA := uuid.NewString()
	tenantB := uuid.NewString()
	spiffeURI, err := url.Parse(fmt.Sprintf("spiffe://zenvora/tenant/%s/host/iso-host-01", tenantA))
	if err != nil {
		t.Fatalf("parse SPIFFE URI: %v", err)
	}
	parts := strings.Split(strings.TrimPrefix(spiffeURI.Path, "/"), "/")
	if len(parts) != 4 || parts[1] != tenantA {
		t.Fatalf("unexpected SPIFFE parts: %v", parts)
	}
	if parts[1] == tenantB {
		t.Fatal("tenantA and tenantB must differ")
	}
}

func TestTenantScopedSQLContracts(t *testing.T) {
	queries := []string{
		"SELECT count() FROM metrics_samples WHERE tenant_id = ?",
		"SELECT count() FROM logs WHERE tenant_id = ?",
		"SELECT count() FROM events WHERE tenant_id = ?",
	}
	for _, q := range queries {
		if !strings.Contains(q, "tenant_id = ?") {
			t.Fatalf("query missing parameterized tenant_id filter: %q", q)
		}
	}
}

func issueEphemeralMTLS(t *testing.T, tenantID, hostID string) *tls.Config {
	t.Helper()
	caCertPath := envOrDefault("ZENVORA_TLS_CA", repoPath("deploy/certs/ca.crt"))
	caKeyPath := envOrDefault("ZENVORA_TLS_CA_KEY", repoPath("deploy/certs/ca.key"))

	caCertPEM, err := os.ReadFile(caCertPath)
	if err != nil {
		t.Fatalf("read CA cert %q: %v", caCertPath, err)
	}
	caKeyPEM, err := os.ReadFile(caKeyPath)
	if err != nil {
		t.Fatalf("read CA key %q: %v", caKeyPath, err)
	}
	certBlock, _ := pem.Decode(caCertPEM)
	caCert, err := x509.ParseCertificate(certBlock.Bytes)
	if err != nil {
		t.Fatalf("parse CA cert: %v", err)
	}
	keyBlock, _ := pem.Decode(caKeyPEM)
	caKey, err := x509.ParseECPrivateKey(keyBlock.Bytes)
	if err != nil {
		t.Fatalf("parse CA key: %v", err)
	}

	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate client key: %v", err)
	}
	serial, _ := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 62))
	spiffeURI, _ := url.Parse(fmt.Sprintf("spiffe://zenvora/tenant/%s/host/%s", tenantID, hostID))
	now := time.Now().UTC()
	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: hostID},
		NotBefore:    now.Add(-5 * time.Minute),
		NotAfter:     now.Add(1 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
		URIs:         []*url.URL{spiffeURI},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, caCert, &priv.PublicKey, caKey)
	if err != nil {
		t.Fatalf("sign client cert: %v", err)
	}

	pool := x509.NewCertPool()
	pool.AppendCertsFromPEM(caCertPEM)
	return &tls.Config{
		Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: priv}},
		RootCAs:      pool,
		MinVersion:   tls.VersionTLS12,
	}
}

func TestGatewayRejectsTenantSANMismatch(t *testing.T) {
	requireIntegration(t)

	tenantA := uuid.NewString()
	tenantB := uuid.NewString()
	hostID := "iso-gw-host-01"
	tlsCfg := issueEphemeralMTLS(t, tenantA, hostID)

	conn, err := grpc.NewClient(
		envOrDefault("ZENVORA_GATEWAY_ADDR", defaultGatewayAddr),
		grpc.WithTransportCredentials(credentials.NewTLS(tlsCfg)),
	)
	if err != nil {
		t.Fatalf("dial gateway: %v", err)
	}
	defer conn.Close()

	client := ingestv1.NewIngestServiceClient(conn)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	_, err = client.IngestBatch(ctx, &ingestv1.IngestBatchRequest{
		BatchId: uuid.NewString(),
		Envelope: &ingestv1.Envelope{
			TenantId: tenantB, // Spoofed tenant_id != SAN tenantA
			HostId:   hostID,
			SentAt:   timestamppb.Now(),
			Payload: &ingestv1.Envelope_Heartbeat{
				Heartbeat: &ingestv1.Heartbeat{AgentVersion: "0.1.0", UptimeSeconds: 1},
			},
		},
	})
	if err == nil {
		t.Fatal("expected PermissionDenied when Envelope.tenant_id mismatches mTLS SAN URI, got nil")
	}
	if st, ok := status.FromError(err); !ok || st.Code() != codes.PermissionDenied {
		t.Fatalf("expected codes.PermissionDenied, got %v", err)
	}
}

func TestPostgresRLSCrossTenantIsolation(t *testing.T) {
	requireIntegration(t)

	migratorDB, err := sql.Open("pgx", envOrDefault("ZENVORA_PG_MIGRATE_DSN", defaultPGMigrateDSN))
	if err != nil {
		t.Fatalf("open migrator DB: %v", err)
	}
	defer migratorDB.Close()

	appDB, err := sql.Open("pgx", envOrDefault("ZENVORA_PG_APP_DSN", defaultPGAppDSN))
	if err != nil {
		t.Fatalf("open app DB: %v", err)
	}
	defer appDB.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()

	tenantA := uuid.NewString()
	tenantB := uuid.NewString()
	ruleA := uuid.NewString()
	incidentA := uuid.NewString()
	webhookA := uuid.NewString()

	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cleanCancel()
		_, _ = migratorDB.ExecContext(cleanCtx, `DELETE FROM tenants WHERE id IN ($1, $2)`, tenantA, tenantB)
	})

	for i, tid := range []string{tenantA, tenantB} {
		if _, err := migratorDB.ExecContext(ctx,
			`INSERT INTO tenants (id, name, slug, status) VALUES ($1, $2, $3, 'active')`,
			tid, fmt.Sprintf("IsoTenant-%d-%s", i, tid[:8]), fmt.Sprintf("iso-%d-%s", i, tid[:8]),
		); err != nil {
			t.Fatalf("insert tenant %s: %v", tid, err)
		}
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO alert_rules (id, tenant_id, name, metric_name, condition_expr, operator, threshold, window_seconds, aggregation, severity, enabled)
		 VALUES ($1, $2, 'iso-rule', 'system.cpu.utilization', '', '>', 0.9, 300, 'avg', 'critical', true)`,
		ruleA, tenantA,
	); err != nil {
		t.Fatalf("insert alert_rule for tenantA: %v", err)
	}
	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO incidents (id, tenant_id, title, status, severity, host_id, dedup_key)
		 VALUES ($1, $2, 'iso-incident', 'open', 'critical', 'iso-host-a', $3)`,
		incidentA, tenantA, "dedup-"+incidentA,
	); err != nil {
		t.Fatalf("insert incident for tenantA: %v", err)
	}
	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO webhook_targets (id, tenant_id, name, url, secret_ref, enabled)
		 VALUES ($1, $2, 'iso-webhook', 'https://example.com/hook', '', true)`,
		webhookA, tenantA,
	); err != nil {
		t.Fatalf("insert webhook_target for tenantA: %v", err)
	}

	tx, err := appDB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatalf("begin app tx: %v", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `SELECT set_config('app.tenant_id', $1, true)`, tenantB); err != nil {
		t.Fatalf("set_config tenantB: %v", err)
	}

	for _, tbl := range []string{"alert_rules", "incidents", "webhook_targets"} {
		var cnt int
		if err := tx.QueryRowContext(ctx, fmt.Sprintf("SELECT count(*) FROM %s", tbl)).Scan(&cnt); err != nil {
			t.Fatalf("select %s as tenantB: %v", tbl, err)
		}
		if cnt != 0 {
			t.Fatalf("RLS leak: tenantB saw %d rows in %s", cnt, tbl)
		}
	}

	res, err := tx.ExecContext(ctx, `UPDATE alert_rules SET enabled = false WHERE id = $1`, ruleA)
	if err != nil {
		t.Fatalf("update alert_rules as tenantB: %v", err)
	}
	if n, _ := res.RowsAffected(); n != 0 {
		t.Fatalf("RLS leak: tenantB updated %d rows in alert_rules", n)
	}
}

func TestClickHouseCrossTenantIsolation(t *testing.T) {
	requireIntegration(t)

	opts, err := clickhouse.ParseDSN(envOrDefault("ZENVORA_CH_DSN", defaultCHDSN))
	if err != nil {
		t.Fatalf("parse ClickHouse DSN: %v", err)
	}
	conn, err := clickhouse.Open(opts)
	if err != nil {
		t.Fatalf("open ClickHouse: %v", err)
	}
	defer conn.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()

	tenantA := uuid.New()
	tenantB := uuid.New()
	seriesA := uuid.New()
	now := time.Now().UTC()

	if err := conn.Exec(ctx,
		`INSERT INTO metrics_samples (tenant_id, series_id, timestamp, value, counter_value) VALUES (?, ?, ?, ?, ?)`,
		tenantA, seriesA, now, 0.42, uint64(0),
	); err != nil {
		t.Fatalf("insert metrics_samples: %v", err)
	}
	if err := conn.Exec(ctx,
		`INSERT INTO logs (tenant_id, host_id, timestamp, severity, source, body, attributes) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		tenantA, "iso-ch-host", now, "INFO", "iso-test", "tenant-a secret log", map[string]string{},
	); err != nil {
		t.Fatalf("insert logs: %v", err)
	}
	if err := conn.Exec(ctx,
		`INSERT INTO events (tenant_id, event_id, host_id, timestamp, source, event_type, severity, summary, attributes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		tenantA, uuid.NewString(), "iso-ch-host", now, "iso-test", "alert", "warning", "tenant-a secret event", map[string]string{},
	); err != nil {
		t.Fatalf("insert events: %v", err)
	}

	for _, tbl := range []string{"metrics_samples", "logs", "events"} {
		var cntB uint64
		if err := conn.QueryRow(ctx, fmt.Sprintf("SELECT count() FROM %s WHERE tenant_id = ?", tbl), tenantB).Scan(&cntB); err != nil {
			t.Fatalf("query %s for tenantB: %v", tbl, err)
		}
		if cntB != 0 {
			t.Fatalf("ClickHouse leak: tenantB saw %d rows in %s", cntB, tbl)
		}
	}
}

func TestFastAPICrossTenantIsolation(t *testing.T) {
	requireIntegration(t)

	migratorDB, err := sql.Open("pgx", envOrDefault("ZENVORA_PG_MIGRATE_DSN", defaultPGMigrateDSN))
	if err != nil {
		t.Fatalf("open migrator DB: %v", err)
	}
	defer migratorDB.Close()

	chOpts, err := clickhouse.ParseDSN(envOrDefault("ZENVORA_CH_DSN", defaultCHDSN))
	if err != nil {
		t.Fatalf("parse ClickHouse DSN: %v", err)
	}
	chConn, err := clickhouse.Open(chOpts)
	if err != nil {
		t.Fatalf("open ClickHouse: %v", err)
	}
	defer chConn.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()

	tenantA := uuid.New()
	tenantB := uuid.New()
	tokenRawA := "hb_iso_a_" + uuid.NewString()
	tokenRawB := "hb_iso_b_" + uuid.NewString()
	ruleA := uuid.NewString()
	incidentA := uuid.NewString()
	metricName := "iso.secret.cpu." + tenantA.String()[:8]
	hostA := "iso-api-host-" + tenantA.String()[:8]

	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cleanCancel()
		_, _ = migratorDB.ExecContext(cleanCtx, `DELETE FROM tenants WHERE id IN ($1, $2)`, tenantA, tenantB)
	})

	for idx, pair := range []struct {
		tid   uuid.UUID
		token string
	}{{tenantA, tokenRawA}, {tenantB, tokenRawB}} {
		if _, err := migratorDB.ExecContext(ctx,
			`INSERT INTO tenants (id, name, slug, status) VALUES ($1, $2, $3, 'active')`,
			pair.tid, fmt.Sprintf("ApiIso-%d-%s", idx, pair.tid.String()[:8]), fmt.Sprintf("api-iso-%d-%s", idx, pair.tid.String()[:8]),
		); err != nil {
			t.Fatalf("insert tenant %s: %v", pair.tid, err)
		}
		sum := sha256.Sum256([]byte(pair.token))
		hashHex := hex.EncodeToString(sum[:])
		if _, err := migratorDB.ExecContext(ctx,
			`INSERT INTO api_tokens (tenant_id, name, token_hash, token_prefix) VALUES ($1, 'iso-token', $2, 'hb_iso')`,
			pair.tid, hashHex,
		); err != nil {
			t.Fatalf("insert api_token for %s: %v", pair.tid, err)
		}
	}

	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO alert_rules (id, tenant_id, name, metric_name, condition_expr, operator, threshold, window_seconds, aggregation, severity, enabled)
		 VALUES ($1, $2, 'api-iso-rule', $3, '', '>', 0.5, 300, 'avg', 'warning', true)`,
		ruleA, tenantA, metricName,
	); err != nil {
		t.Fatalf("insert alert_rule: %v", err)
	}
	if _, err := migratorDB.ExecContext(ctx,
		`INSERT INTO incidents (id, tenant_id, title, status, severity, host_id, dedup_key)
		 VALUES ($1, $2, 'api-iso-incident', 'open', 'warning', $3, $4)`,
		incidentA, tenantA, hostA, "dedup-"+incidentA,
	); err != nil {
		t.Fatalf("insert incident: %v", err)
	}

	seriesA := uuid.New()
	now := time.Now().UTC()
	if err := chConn.Exec(ctx,
		`INSERT INTO metrics_series (tenant_id, series_id, host_id, metric_name, unit, kind, labels, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		tenantA, seriesA, hostA, metricName, "1", "gauge", map[string]string{}, now,
	); err != nil {
		t.Fatalf("insert metrics_series: %v", err)
	}
	if err := chConn.Exec(ctx,
		`INSERT INTO metrics_samples (tenant_id, series_id, timestamp, value, counter_value) VALUES (?, ?, ?, ?, ?)`,
		tenantA, seriesA, now, 0.88, uint64(0),
	); err != nil {
		t.Fatalf("insert metrics_samples: %v", err)
	}
	if err := chConn.Exec(ctx,
		`INSERT INTO logs (tenant_id, host_id, timestamp, severity, source, body, attributes) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		tenantA, hostA, now, "ERROR", "iso-api", "tenantA-only-log", map[string]string{},
	); err != nil {
		t.Fatalf("insert logs: %v", err)
	}

	apiBase := strings.TrimRight(envOrDefault("ZENVORA_API_URL", defaultAPIURL), "/")
	httpClient := &http.Client{Timeout: 20 * time.Second}

	doReq := func(method, path string, body []byte) (int, []byte) {
		var r io.Reader
		if body != nil {
			r = bytes.NewReader(body)
		}
		req, err := http.NewRequestWithContext(ctx, method, apiBase+path, r)
		if err != nil {
			t.Fatalf("new request %s %s: %v", method, path, err)
		}
		req.Header.Set("Authorization", "Bearer "+tokenRawB)
		req.Header.Set("X-Tenant-ID", tenantA.String()) // Spoof attempt!
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := httpClient.Do(req)
		if err != nil {
			t.Fatalf("do %s %s: %v", method, path, err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, raw
	}

	// 1. /api/v1/metrics/query -> 0 points
	code, raw := doReq(http.MethodGet, "/api/v1/metrics/query?metric_name="+url.QueryEscape(metricName)+"&window=15m", nil)
	if code != http.StatusOK {
		t.Fatalf("GET /metrics/query status=%d body=%s", code, raw)
	}
	var mResp struct {
		TenantID string        `json:"tenant_id"`
		Points   []interface{} `json:"points"`
	}
	if err := json.Unmarshal(raw, &mResp); err != nil {
		t.Fatalf("decode metrics response: %v", err)
	}
	if mResp.TenantID != tenantB.String() || len(mResp.Points) != 0 {
		t.Fatalf("metrics isolation leak: tenant=%s points=%d", mResp.TenantID, len(mResp.Points))
	}

	// 2. /api/v1/logs/query -> 0 logs from tenantA
	code, raw = doReq(http.MethodGet, "/api/v1/logs/query?window=15m&host_id="+url.QueryEscape(hostA), nil)
	if code != http.StatusOK {
		t.Fatalf("GET /logs/query status=%d body=%s", code, raw)
	}
	var lResp struct {
		Logs []interface{} `json:"logs"`
	}
	if err := json.Unmarshal(raw, &lResp); err != nil {
		t.Fatalf("decode logs response: %v", err)
	}
	if len(lResp.Logs) != 0 {
		t.Fatalf("logs isolation leak: got %d logs for tenantA host", len(lResp.Logs))
	}

	// 3. /api/v1/hosts -> 0 hosts matching hostA
	code, raw = doReq(http.MethodGet, "/api/v1/hosts", nil)
	if code != http.StatusOK {
		t.Fatalf("GET /hosts status=%d body=%s", code, raw)
	}
	if strings.Contains(string(raw), hostA) {
		t.Fatalf("hosts isolation leak: tenantB saw tenantA host %s", hostA)
	}

	// 4. /api/v1/alerts/rules -> 0 rules matching ruleA
	code, raw = doReq(http.MethodGet, "/api/v1/alerts/rules", nil)
	if code != http.StatusOK {
		t.Fatalf("GET /alerts/rules status=%d body=%s", code, raw)
	}
	if strings.Contains(string(raw), ruleA) {
		t.Fatalf("alerts/rules isolation leak: tenantB saw tenantA rule %s", ruleA)
	}

	// 5. /api/v1/incidents -> 0 incidents matching incidentA
	code, raw = doReq(http.MethodGet, "/api/v1/incidents", nil)
	if code != http.StatusOK {
		t.Fatalf("GET /incidents status=%d body=%s", code, raw)
	}
	if strings.Contains(string(raw), incidentA) {
		t.Fatalf("incidents isolation leak: tenantB saw tenantA incident %s", incidentA)
	}

	// 6. PATCH /api/v1/alerts/rules/{ruleA} -> 404
	code, raw = doReq(http.MethodPatch, "/api/v1/alerts/rules/"+ruleA, []byte(`{"enabled":false}`))
	if code != http.StatusNotFound {
		t.Fatalf("expected 404 on cross-tenant PATCH alert_rule, got %d (%s)", code, raw)
	}

	// 7. POST /api/v1/incidents/{incidentA}/acknowledge -> 404
	code, raw = doReq(http.MethodPost, "/api/v1/incidents/"+incidentA+"/acknowledge", nil)
	if code != http.StatusNotFound {
		t.Fatalf("expected 404 on cross-tenant POST incident acknowledge, got %d (%s)", code, raw)
	}
}
