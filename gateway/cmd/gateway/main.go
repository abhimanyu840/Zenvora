package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/abhimanyu840/Zenvora/gateway/internal/auth"
	"github.com/abhimanyu840/Zenvora/gateway/internal/budget"
	"github.com/abhimanyu840/Zenvora/gateway/internal/config"
	"github.com/abhimanyu840/Zenvora/gateway/internal/ingest"
	"github.com/abhimanyu840/Zenvora/gateway/internal/jsoningest"
	"github.com/abhimanyu840/Zenvora/gateway/internal/live"
	"github.com/abhimanyu840/Zenvora/gateway/internal/otlp"
	"github.com/abhimanyu840/Zenvora/gateway/internal/promwrite"
	"github.com/abhimanyu840/Zenvora/gateway/internal/sink"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/abhimanyu840/Zenvora/storage/writer"
	"github.com/jackc/pgx/v5/pgxpool"
	logsv1 "go.opentelemetry.io/proto/otlp/collector/logs/v1"
	metricsv1 "go.opentelemetry.io/proto/otlp/collector/metrics/v1"
	tracev1 "go.opentelemetry.io/proto/otlp/collector/trace/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials"
	_ "google.golang.org/grpc/encoding/gzip"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	minPGSchemaVersion = 25
	maxPGSchemaVersion = 35
)

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	profile, err := parseGatewayProfile(os.Getenv("ZENVORA_GATEWAY_PROFILE"))
	if err != nil {
		log.Fatalf("%v", err)
	}
	if isDeprecatedAlias(profile) {
		log.Printf("DEPRECATION: ZENVORA_GATEWAY_PROFILE=ingest is deprecated; use otlp, promwrite, or json")
	}

	lcfg := listenerConfig{
		listenAddr:        envOrDefault("ZENVORA_GATEWAY_LISTEN", "127.0.0.1:9443"),
		otlpGRPCAddr:      envOrDefault("ZENVORA_OTLP_GRPC_LISTEN", "127.0.0.1:4317"),
		otlpHTTPAddr:      envOrDefault("ZENVORA_OTLP_HTTP_LISTEN", "127.0.0.1:4318"),
		promwriteHTTPAddr: strings.TrimSpace(os.Getenv("ZENVORA_PROMWRITE_HTTP_LISTEN")),
		jsonHTTPAddr:      strings.TrimSpace(os.Getenv("ZENVORA_JSON_HTTP_LISTEN")),
		liveHTTPAddr:      strings.TrimSpace(os.Getenv("ZENVORA_LIVE_HTTP_LISTEN")),
		profile:           profile,
		otlpTLSEnabled:    strings.EqualFold(envOrDefault("ZENVORA_OTLP_TLS_ENABLED", "false"), "true"),
	}

	caPath := envOrDefault("ZENVORA_TLS_CA", "deploy/certs/ca.crt")
	certPath := envOrDefault("ZENVORA_TLS_CERT", "deploy/certs/gateway.crt")
	keyPath := envOrDefault("ZENVORA_TLS_KEY", "deploy/certs/gateway.key")
	queueBackend := envOrDefault("QUEUE_BACKEND", "kafka")
	brokersEnv := envOrDefault("ZENVORA_KAFKA_BROKERS", "127.0.0.1:9092")
	kafkaTopic := envOrDefault("ZENVORA_KAFKA_TOPIC", "zenvora.metrics.v1")
	chDSN := envOrDefault("ZENVORA_CH_DSN", "clickhouse://default:dev_ch_pw@127.0.0.1:9000/zenvora")
	pgAppDSN := envOrDefault("ZENVORA_PG_APP_DSN", "postgresql://zenvora_app:dev_app_pw@127.0.0.1:5432/zenvora")

	var (
		tlsCfg        *tls.Config
		otlpTLSConfig *tls.Config
	)
	if lcfg.enableAgent() || lcfg.otlpTLSEnabled {
		caPEM, err := os.ReadFile(caPath)
		if err != nil {
			log.Fatalf("read CA certificate %q: %v", caPath, err)
		}
		caPool := x509.NewCertPool()
		if !caPool.AppendCertsFromPEM(caPEM) {
			log.Fatalf("parse CA certificate %q: invalid PEM", caPath)
		}

		serverCert, err := tls.LoadX509KeyPair(certPath, keyPath)
		if err != nil {
			log.Fatalf("load gateway TLS keypair (%q, %q): %v", certPath, keyPath, err)
		}

		if lcfg.enableAgent() {
			tlsCfg = &tls.Config{
				Certificates: []tls.Certificate{serverCert},
				ClientAuth:   tls.RequireAndVerifyClientCert,
				ClientCAs:    caPool,
				MinVersion:   tls.VersionTLS12,
			}
		}
		if lcfg.otlpTLSEnabled {
			otlpTLSConfig = &tls.Config{
				Certificates: []tls.Certificate{serverCert},
				ClientAuth:   tls.VerifyClientCertIfGiven,
				ClientCAs:    caPool,
				MinVersion:   tls.VersionTLS12,
			}
		}
	}

	var tokenVerifier auth.TokenVerifier
	var pgPool *pgxpool.Pool
	if pgAppDSN != "" && lcfg.enableAnyPostgres() {
		var err error
		pgPool, err = pgxpool.New(ctx, pgAppDSN)
		if err != nil {
			log.Fatalf("initialize postgres token pool: %v", err)
		}
		defer pgPool.Close()
		if err := checkPostgresSchemaVersion(ctx, pgPool, minPGSchemaVersion, maxPGSchemaVersion); err != nil {
			log.Fatalf("postgres schema compatibility check failed: %v", err)
		}
		tokenVerifier = auth.NewPostgresTokenVerifier(pgPool)
	}
	dualAuth := auth.NewDualAuthenticator(tokenVerifier, auth.WithCacheTTLFromEnv())
	agentBudgetLimiter := budget.NewLimiter(budget.AgentFromEnv())
	httpBudgetLimiter := budget.NewLimiter(budget.FromEnv())
	otlpMaxBodyBytes := budget.MaxBodyBytesFromEnv("ZENVORA_OTLP_MAX_BODY_BYTES", budget.DefaultMaxBodyBytes)
	promwriteMaxBodyBytes := budget.MaxBodyBytesFromEnv("ZENVORA_PROMWRITE_MAX_BODY_BYTES", budget.DefaultMaxBodyBytes)
	jsonMaxBodyBytes := budget.MaxBodyBytesFromEnv("ZENVORA_JSON_MAX_BODY_BYTES", budget.DefaultMaxBodyBytes)
	var profileResolver jsoningest.ProfileResolver
	if lcfg.enableJSON() && pgPool != nil {
		profileResolver = jsoningest.NewPostgresProfileResolver(pgPool)
	}

	var (
		s            sink.Sink
		tappedSink   sink.Sink
		flowsHandler *ingest.FlowsHandler
	)
	readyBackend := "none"
	if lcfg.enableAnySink() {
		backend := strings.ToLower(strings.TrimSpace(queueBackend))
		sinkCfg := sink.Config{
			QueueBackend:  queueBackend,
			KafkaBrokers:  strings.Split(brokersEnv, ","),
			KafkaTopic:    kafkaTopic,
			ClickHouseDSN: chDSN,
			SpoolDir:      os.Getenv(sink.SpoolDirEnvVar),
		}
		if backend == "lite" || backend == "none" {
			chConn, err := writer.OpenClickHouse(ctx, chDSN)
			if err != nil {
				log.Fatalf("initialize clickhouse (%s): %v", queueBackend, err)
			}
			defer func() {
				if err := chConn.Close(); err != nil {
					log.Printf("close clickhouse error: %v", err)
				}
			}()
			sinkCfg.BatchWriter = writer.NewBatchWriter(writer.NewClickHouseInserter(chConn))
			sinkCfg.TracesWriter = writer.NewTracesWriter(writer.NewClickHouseTraceInserter(chConn))
			// Unspooled Lite /v1/flows mount removed per Q1.
		}
		var err error
		s, err = sink.NewSink(ctx, sinkCfg)
		if err != nil {
			log.Fatalf("initialize sink (%s): %v", queueBackend, err)
		}
		defer func() {
			if err := s.Close(); err != nil {
				log.Printf("close sink error: %v", err)
			}
		}()
		if flowsHandler == nil {
			if fp, ok := s.(ingest.FlowProducer); ok {
				flowsHandler = ingest.NewFlowsHandler(fp)
			}
		}
		if flowsHandler != nil {
			flowsHandler.SetAuthenticator(dualAuth)
			flowsHandler.SetMaxBodyBytes(jsonMaxBodyBytes)
		}
		readyBackend = queueBackend
	}

	liveHub := live.NewHubWithConfig(live.ConfigFromEnv())
	if lcfg.enableLive() && strings.TrimSpace(os.Getenv("ZENVORA_LIVE_INTERNAL_KEY")) == "" {
		log.Printf("live hub: ZENVORA_LIVE_INTERNAL_KEY unset; internal relay path disabled (direct auth required)")
	}

	valkeyAddr := live.ResolveValkeyAddrFromEnv()
	valkeyPassword := os.Getenv("ZENVORA_VALKEY_PASSWORD")
	var (
		valkeyPub *live.ValkeyPublisher
		valkeySub *live.ValkeySubscriber
	)
	if profile != ProfileAll && valkeyAddr != "" {
		if lcfg.enableAnySink() {
			valkeyPub = live.NewValkeyPublisher(valkeyAddr, valkeyPassword)
			defer func() {
				_ = valkeyPub.Close()
			}()
			tappedSink = live.NewRelayTapSink(s, valkeyPub)
			log.Printf("live relay: publishing samples to valkey %s (profile=%s)", valkeyAddr, profile)
		}
		if profile == ProfileLive {
			valkeySub = live.NewValkeySubscriber(valkeyAddr, valkeyPassword, func(evt live.SampleEvent) {
				ts, parseErr := time.Parse(time.RFC3339Nano, evt.Timestamp)
				if parseErr != nil {
					ts = time.Now().UTC()
				}
				liveHub.PublishEnvelope(&ingestv1.Envelope{
					TenantId: evt.TenantID,
					HostId:   evt.HostID,
					Payload: &ingestv1.Envelope_Metrics{
						Metrics: &ingestv1.MetricBatch{
							Samples: []*ingestv1.MetricSample{{
								MetricName: evt.MetricName,
								Unit:       evt.Unit,
								Value:      evt.Value,
								Timestamp:  timestamppb.New(ts),
							}},
						},
					},
				})
			})
			valkeySub.Start(ctx)
			log.Printf("live relay: subscribed to %s on valkey %s (profile=%s)", live.ValkeyChannelPattern, valkeyAddr, profile)
		}
	} else if lcfg.enableAnySink() {
		tappedSink = live.NewTapSink(s, liveHub)
	} else if profile == ProfileLive {
		log.Printf("live relay: ZENVORA_VALKEY_ADDR/ZENVORA_VALKEY_URL unset; cross-pod sample relay inactive (profile=live)")
	}

	metrics := newGatewayMetrics()
	metrics.SetLiveStatsProvider(liveHub.Stats)
	rejectLogger := newThrottledRejectLogger(defaultRejectLogInterval)
	grpcRejectCB := makeBudgetRejectCallback(metrics, rejectLogger, true)
	httpRejectCB := makeBudgetRejectCallback(metrics, rejectLogger, false)
	healthAddr := envOrDefault("ZENVORA_HEALTH_LISTEN", ":8081")
	readyFn := func() (bool, string) {
		if lcfg.enableAnySink() && s == nil {
			return false, readyBackend
		}
		if pgPool != nil {
			pingCtx, pingCancel := context.WithTimeout(ctx, 2*time.Second)
			defer pingCancel()
			if err := pgPool.Ping(pingCtx); err != nil {
				return false, readyBackend
			}
		}
		if profile == ProfileLive && valkeySub != nil && !valkeySub.Connected() {
			return false, "valkey"
		}
		if profile == ProfileLive && valkeySub != nil {
			return true, "valkey"
		}
		return true, readyBackend
	}

	var (
		grpcServers []*grpc.Server
		httpServers []*http.Server
		wg          sync.WaitGroup
		errCh       = make(chan error, 8)
	)

	startHTTP := func(srv *http.Server, label string) {
		httpServers = append(httpServers, srv)
		wg.Add(1)
		go func() {
			defer wg.Done()
			log.Printf("%s listening on %s (tls=%t, profile=%s)", label, srv.Addr, lcfg.otlpTLSEnabled, lcfg.profile)
			var serveErr error
			if lcfg.otlpTLSEnabled {
				serveErr = srv.ListenAndServeTLS("", "")
			} else {
				serveErr = srv.ListenAndServe()
			}
			if serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
				errCh <- serveErr
			}
		}()
	}

	// 1. Native agent mTLS gRPC ingest/config server (:9443).
	if lcfg.enableAgent() {
		lis, err := net.Listen("tcp", lcfg.listenAddr)
		if err != nil {
			log.Fatalf("listen %s: %v", lcfg.listenAddr, err)
		}
		grpcServer := grpc.NewServer(grpc.Creds(credentials.NewTLS(tlsCfg)))
		agentSrv := ingest.NewServer(tappedSink)
		agentSrv.SetBudgetLimiter(agentBudgetLimiter)
		agentSrv.SetRejectCallback(grpcRejectCB)
		ingestv1.RegisterIngestServiceServer(grpcServer, agentSrv)
		ingestv1.RegisterConfigServiceServer(grpcServer, config.NewServer(nil))
		grpcServers = append(grpcServers, grpcServer)

		wg.Add(1)
		go func() {
			defer wg.Done()
			log.Printf("gateway mTLS gRPC listening on %s (queue_backend=%s, profile=%s)", lcfg.listenAddr, queueBackend, lcfg.profile)
			if err := grpcServer.Serve(lis); err != nil && !errors.Is(err, grpc.ErrServerStopped) {
				errCh <- err
			}
		}()
	}

	// 2. OTLP gRPC (:4317) + per-profile HTTP ingest/live surfaces.
	var (
		otlpSrv     *otlp.Server
		promHandler *promwrite.Handler
		jsonHandler *jsoningest.Handler
	)
	if lcfg.enableOTLP() {
		otlpLis, err := net.Listen("tcp", lcfg.otlpGRPCAddr)
		if err != nil {
			log.Fatalf("listen OTLP gRPC %s: %v", lcfg.otlpGRPCAddr, err)
		}
		var otlpGRPCOpts []grpc.ServerOption
		if otlpTLSConfig != nil {
			otlpGRPCOpts = append(otlpGRPCOpts, grpc.Creds(credentials.NewTLS(otlpTLSConfig)))
		}
		otlpGRPCServer := grpc.NewServer(otlpGRPCOpts...)
		otlpSrv = otlp.NewServer(dualAuth, tappedSink)
		otlpSrv.SetBudgetLimiter(httpBudgetLimiter)
		otlpSrv.SetMaxBodyBytes(otlpMaxBodyBytes)
		otlpSrv.SetRejectCallback(httpRejectCB)
		otlpSrv.SetGRPCRejectCallback(grpcRejectCB)
		metricsv1.RegisterMetricsServiceServer(otlpGRPCServer, otlpSrv.MetricsService())
		logsv1.RegisterLogsServiceServer(otlpGRPCServer, otlpSrv.LogsService())
		tracev1.RegisterTraceServiceServer(otlpGRPCServer, otlpSrv.TracesService())
		grpcServers = append(grpcServers, otlpGRPCServer)

		wg.Add(1)
		go func() {
			defer wg.Done()
			log.Printf("gateway OTLP gRPC listening on %s (tls=%t, profile=%s)", lcfg.otlpGRPCAddr, lcfg.otlpTLSEnabled, lcfg.profile)
			if err := otlpGRPCServer.Serve(otlpLis); err != nil && !errors.Is(err, grpc.ErrServerStopped) {
				errCh <- err
			}
		}()
	}
	if lcfg.enablePromWrite() {
		promHandler = promwrite.NewHandler(dualAuth, tappedSink)
		promHandler.SetBudgetLimiter(httpBudgetLimiter)
		promHandler.SetMaxCompressedBytes(promwriteMaxBodyBytes)
		promHandler.SetRejectCallback(httpRejectCB)
	}
	if lcfg.enableJSON() {
		jsonHandler = jsoningest.NewHandler(dualAuth, tappedSink, profileResolver)
		jsonHandler.SetBudgetLimiter(httpBudgetLimiter)
		jsonHandler.SetMaxBodyBytes(jsonMaxBodyBytes)
		jsonHandler.SetRejectCallback(httpRejectCB)
	}

	specs := buildHTTPListenerSpecs(lcfg, otlpSrv, promHandler, jsonHandler, liveHub, dualAuth, readyFn, metrics)
	mountFlowsHandler(lcfg, specs, flowsHandler)
	for _, spec := range specs {
		startHTTP(&http.Server{
			Addr:              spec.addr,
			Handler:           instrumentHTTPHandler(metrics, spec.mux),
			ReadHeaderTimeout: 10 * time.Second,
			TLSConfig:         otlpTLSConfig,
		}, spec.label)
	}

	// 4. Dedicated Health & Prometheus /metrics HTTP surface (:8081 by default).
	if !strings.EqualFold(healthAddr, "off") {
		healthSrv := &http.Server{
			Addr:              healthAddr,
			Handler:           buildHealthMux(readyFn, metrics),
			ReadHeaderTimeout: 10 * time.Second,
		}
		httpServers = append(httpServers, healthSrv)
		wg.Add(1)
		go func() {
			defer wg.Done()
			log.Printf("gateway health/metrics HTTP listening on %s (profile=%s)", healthSrv.Addr, lcfg.profile)
			if serveErr := healthSrv.ListenAndServe(); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
				errCh <- serveErr
			}
		}()
	}

	select {
	case <-ctx.Done():
		log.Printf("gateway shutting down")
	case serveErr := <-errCh:
		log.Printf("gateway server error, shutting down: %v", serveErr)
		cancel()
	}

	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer shutdownCancel()
	cancel()
	shutdownServers(shutdownCtx, grpcServers, httpServers)
	if valkeySub != nil {
		valkeySub.Wait()
	}
	wg.Wait()
}

// mountFlowsHandler registers POST /v1/flows only on the OTLP HTTP listener when
// flowsHandler is non-nil and OTLP is enabled. It never falls back to specs[0]
// when OTLP is disabled or no matching listener address exists.
func mountFlowsHandler(lcfg listenerConfig, specs []httpListenerSpec, flowsHandler *ingest.FlowsHandler) {
	if flowsHandler == nil || !lcfg.enableOTLP() {
		return
	}
	for i := range specs {
		if specs[i].addr == lcfg.otlpHTTPAddr {
			flowsHandler.RegisterHTTP(specs[i].mux)
			return
		}
	}
}

func envOrDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func shouldSkipSchemaCheck(getenv func(string) string) bool {
	if getenv == nil {
		getenv = os.Getenv
	}
	v := strings.ToLower(strings.TrimSpace(getenv("ZENVORA_SKIP_SCHEMA_CHECK")))
	return v == "1" || v == "true" || v == "yes"
}

func evaluatePostgresSchemaVersion(current, minVersion, maxVersion int) error {
	if current <= 0 {
		return fmt.Errorf(
			"postgres schema version is missing or uninitialized (goose_db_version=%d; expected %d..%d): run `migrate up --target postgres` before starting gateway",
			current, minVersion, maxVersion,
		)
	}
	if current < minVersion {
		return fmt.Errorf(
			"postgres schema version %d is behind minimum supported version %d (supported range %d..%d): run `migrate up --target postgres` before starting gateway",
			current, minVersion, minVersion, maxVersion,
		)
	}
	if current > maxVersion {
		return fmt.Errorf(
			"postgres schema version %d is ahead of maximum supported version %d (supported range %d..%d): upgrade gateway binary or follow docs/implementation/phase-49/upgrade-and-rollback-guide.md",
			current, maxVersion, minVersion, maxVersion,
		)
	}
	return nil
}

// checkPostgresSchemaVersion validates that PostgreSQL goose_db_version falls
// within [minVersion, maxVersion]. It is a no-op when pgPool is nil or when
// ZENVORA_SKIP_SCHEMA_CHECK=true.
func checkPostgresSchemaVersion(ctx context.Context, pgPool *pgxpool.Pool, minVersion, maxVersion int) error {
	if pgPool == nil || shouldSkipSchemaCheck(os.Getenv) {
		return nil
	}
	queryCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()

	var current int
	err := pgPool.QueryRow(
		queryCtx,
		"SELECT COALESCE(MAX(version_id), 0) FROM goose_db_version WHERE is_applied = true",
	).Scan(&current)
	if err != nil {
		return fmt.Errorf("query postgres goose_db_version: %w (run `migrate up --target postgres` or set ZENVORA_SKIP_SCHEMA_CHECK=true)", err)
	}
	if err := evaluatePostgresSchemaVersion(current, minVersion, maxVersion); err != nil {
		return err
	}
	log.Printf("gateway postgres schema compatibility verified (goose_db_version=%d, range=%d..%d)", current, minVersion, maxVersion)
	return nil
}
