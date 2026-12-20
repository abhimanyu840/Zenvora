package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/autodiscovery"
	"github.com/abhimanyu840/Zenvora/collectors/internal/cloud"
	"github.com/abhimanyu840/Zenvora/collectors/internal/k8s"
	"github.com/abhimanyu840/Zenvora/collectors/internal/netflow"
	"github.com/abhimanyu840/Zenvora/collectors/internal/ratelimit"
	"github.com/abhimanyu840/Zenvora/collectors/internal/restapi"
	"github.com/abhimanyu840/Zenvora/collectors/internal/shard"
	"github.com/abhimanyu840/Zenvora/collectors/internal/sitebuf"
	"github.com/abhimanyu840/Zenvora/collectors/internal/snmp"
	"github.com/abhimanyu840/Zenvora/collectors/internal/snmptrap"
	"github.com/abhimanyu840/Zenvora/collectors/internal/ssh"
	"github.com/abhimanyu840/Zenvora/collectors/internal/syslog"
	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
	"github.com/abhimanyu840/Zenvora/collectors/internal/winrm"
	"github.com/abhimanyu840/Zenvora/mapper"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials"
	"google.golang.org/protobuf/proto"
)

// TargetSpec defines a configured agentless polling target.
type TargetSpec struct {
	Protocol     string          `json:"protocol"` // snmp, winrm, ssh, k8s, cloud, restapi, redfish
	TenantID     string          `json:"tenant_id"`
	SiteID       string          `json:"site_id"`
	TargetID     string          `json:"target_id"`
	Host         string          `json:"host"`
	Port         int             `json:"port"`
	SecretRef    string          `json:"secret_ref"`
	Version      string          `json:"version,omitempty"`
	OIDs         []string        `json:"oids,omitempty"`
	Provider     string          `json:"provider,omitempty"`
	Region       string          `json:"region,omitempty"`
	APIServer    string          `json:"api_server,omitempty"`
	UseTLS       bool            `json:"use_tls,omitempty"`
	BaseURL      string          `json:"base_url,omitempty"`
	EndpointPath string          `json:"endpoint_path,omitempty"`
	AllowPrivate bool            `json:"allow_private,omitempty"`
	AllowHTTP    bool            `json:"allow_http,omitempty"`
	Profile      *mapper.Profile `json:"profile,omitempty"`
}

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	gatewayAddr := envOrDefault("ZENVORA_GATEWAY_ADDR", "127.0.0.1:9443")
	caPath := envOrDefault("ZENVORA_TLS_CA", "deploy/certs/ca.crt")
	certPath := envOrDefault("ZENVORA_TLS_CERT", "deploy/certs/agent.crt")
	keyPath := envOrDefault("ZENVORA_TLS_KEY", "deploy/certs/agent.key")
	shardIndex := envIntOrDefault("SHARD_INDEX", 0)
	shardCount := envIntOrDefault("SHARD_COUNT", 1)
	shardMode := envOrDefault("SHARD_MODE", "modulo")
	shardSelfID := os.Getenv("SHARD_SELF_ID")
	var shardRing *shard.ConsistentHashRing
	if shardMode == "consistent_hash" {
		var peers []string
		for _, p := range strings.Split(os.Getenv("SHARD_PEERS"), ",") {
			if trimmed := strings.TrimSpace(p); trimmed != "" {
				peers = append(peers, trimmed)
			}
		}
		shardRing = shard.NewConsistentHashRing(peers, 64)
	}
	pollInterval := time.Duration(envIntOrDefault("POLL_INTERVAL_SECONDS", 30)) * time.Second

	var diskBuf *sitebuf.DiskBuffer
	if sitebufDir := strings.TrimSpace(os.Getenv("SITEBUF_DIR")); sitebufDir != "" {
		db, err := sitebuf.Open(sitebuf.Config{
			Dir:          sitebufDir,
			MaxBytes:     64 << 20, // 64 MiB
			MaxItemBytes: 4 << 20,  // 4 MiB
		})
		if err != nil {
			log.Fatalf("init sitebuf %s: %v", sitebufDir, err)
		}
		diskBuf = db
		defer func() {
			_ = diskBuf.Close()
		}()
	}

	credsProvider, err := initCredentialProvider()
	if err != nil {
		log.Fatalf("init credential provider: %v", err)
	}

	grpcConn, err := dialGatewayMTLS(gatewayAddr, caPath, certPath, keyPath)
	if err != nil {
		log.Fatalf("dial gateway %s: %v", gatewayAddr, err)
	}
	defer func() {
		_ = grpcConn.Close()
	}()

	ingestClient := ingestv1.NewIngestServiceClient(grpcConn)
	limiter := ratelimit.NewTargetLimiter(2, 4, 1*time.Second, 30*time.Second)

	snmpCol := snmp.NewCollector(credsProvider, nil)
	winrmCol := winrm.NewCollector(credsProvider, nil)
	sshCol := ssh.NewCollector(credsProvider, nil)
	k8sCol := k8s.NewCollector(credsProvider, nil)
	cloudCol := cloud.NewCollector(credsProvider, nil)
	restCol := restapi.NewCollector(credsProvider)

	syncer := restapi.NewControlPlaneSyncer(
		os.Getenv("ZENVORA_API_URL"),
		os.Getenv("ZENVORA_API_TOKEN"),
		os.Getenv("ZENVORA_TENANT_ID"),
	)
	syncInterval := time.Duration(envIntOrDefault("TARGET_SYNC_INTERVAL_SECONDS", 60)) * time.Second

	loadOwned := func() []TargetSpec {
		targets := loadTargetsFromEnv()
		if synced, err := syncer.FetchTargets(ctx); err != nil {
			log.Printf("control plane target sync failed (using env fallback): %v", err)
		} else {
			for _, st := range synced {
				p := st.Profile
				targets = append(targets, TargetSpec{
					Protocol:     "restapi",
					TenantID:     st.TenantID,
					SiteID:       st.SiteID,
					TargetID:     st.TargetID,
					SecretRef:    st.SecretRef,
					BaseURL:      st.BaseURL,
					EndpointPath: st.EndpointPath,
					AllowPrivate: st.AllowPrivate,
					Profile:      &p,
				})
			}
		}
		var owned []TargetSpec
		for _, t := range targets {
			if shard.OwnsTargetByMode(shardMode, t.TenantID, t.SiteID, t.TargetID, shardSelfID, shardIndex, shardCount, shardRing) {
				owned = append(owned, t)
			}
		}
		return owned
	}

	owned := loadOwned()
	log.Printf("collectors started (shard=%d/%d, mode=%s, owned_targets=%d, interval=%s)", shardIndex, shardCount, shardMode, len(owned), pollInterval)

	colMetrics := newCollectorMetrics()
	var ownedMu sync.RWMutex
	ownedCount := len(owned)
	healthAddr := envOrDefault("ZENVORA_COLLECTORS_HEALTH_LISTEN", ":8082")
	var healthSrv *http.Server
	if !strings.EqualFold(healthAddr, "off") {
		healthMux := buildCollectorHealthMux(func() (bool, int) {
			ownedMu.RLock()
			defer ownedMu.RUnlock()
			return grpcConn != nil, ownedCount
		}, colMetrics)
		healthSrv = &http.Server{
			Addr:              healthAddr,
			Handler:           healthMux,
			ReadHeaderTimeout: 10 * time.Second,
		}
		go func() {
			log.Printf("collectors health/metrics HTTP listening on %s", healthSrv.Addr)
			if err := healthSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Printf("collectors health/metrics HTTP error: %v", err)
			}
		}()
	}

	tenantID := os.Getenv("ZENVORA_TENANT_ID")
	siteID := os.Getenv("ZENVORA_SITE_ID")

	if envBoolOrDefault("SNMP_TRAP_ENABLED", false) {
		trapLn, err := snmptrap.NewListener(snmptrap.Config{
			Addr:     envOrDefault("SNMP_TRAP_ADDR", ":162"),
			TenantID: tenantID,
			SiteID:   siteID,
			Buffer:   diskBuf,
		})
		if err != nil {
			log.Fatalf("init snmptrap listener: %v", err)
		}
		go func() {
			if err := trapLn.Start(ctx); err != nil {
				log.Printf("snmptrap listener stopped: %v", err)
			}
		}()
		defer func() {
			_ = trapLn.Close()
		}()
	}

	if envBoolOrDefault("SYSLOG_ENABLED", false) {
		var tlsCfg *tls.Config
		tlsCert := strings.TrimSpace(os.Getenv("SYSLOG_TLS_CERT"))
		tlsKey := strings.TrimSpace(os.Getenv("SYSLOG_TLS_KEY"))
		if tlsCert != "" && tlsKey != "" {
			cert, err := tls.LoadX509KeyPair(tlsCert, tlsKey)
			if err != nil {
				log.Fatalf("load syslog tls keypair: %v", err)
			}
			tlsCfg = &tls.Config{
				Certificates: []tls.Certificate{cert},
				MinVersion:   tls.VersionTLS12,
			}
		}
		sysLn, err := syslog.NewListener(syslog.Config{
			UDPAddr:   envOrDefault("SYSLOG_UDP_ADDR", ":514"),
			TCPAddr:   os.Getenv("SYSLOG_TCP_ADDR"),
			TLSAddr:   os.Getenv("SYSLOG_TLS_ADDR"),
			TLSConfig: tlsCfg,
			TenantID:  tenantID,
			SiteID:    siteID,
			Buffer:    diskBuf,
		})
		if err != nil {
			log.Fatalf("init syslog listener: %v", err)
		}
		go func() {
			if err := sysLn.Start(ctx); err != nil {
				log.Printf("syslog listener stopped: %v", err)
			}
		}()
		defer func() {
			_ = sysLn.Close()
		}()
	}

	if envBoolOrDefault("FLOW_COLLECTOR_ENABLED", false) {
		flowLn, err := netflow.NewListener(netflow.Config{
			Addr:     envOrDefault("FLOW_COLLECTOR_ADDR", netflow.DefaultAddr),
			TenantID: tenantID,
			SiteID:   siteID,
			Aggregator: netflow.AggregatorConfig{
				MaxActiveFlows:         envIntOrDefault("FLOW_MAX_ACTIVE", netflow.DefaultMaxActiveFlows),
				FlushInterval:          time.Duration(envIntOrDefault("FLOW_FLUSH_INTERVAL_SECONDS", 10)) * time.Second,
				CollapseEphemeralPorts: envBoolOrDefault("FLOW_COLLAPSE_EPHEMERAL_PORTS", true),
			},
			OnFlush: func(flows []netflow.AggregatedFlow) {
				if len(flows) == 0 || diskBuf == nil {
					return
				}
				payload, err := json.Marshal(flows)
				if err != nil {
					log.Printf("marshal flow batch: %v", err)
					return
				}
				if err := diskBuf.Enqueue(payload); err != nil {
					log.Printf("spool flow batch to sitebuf: %v", err)
				}
			},
		})
		if err != nil {
			log.Fatalf("init netflow listener: %v", err)
		}
		go func() {
			if err := flowLn.Start(ctx); err != nil {
				log.Printf("netflow listener stopped: %v", err)
			}
		}()
		defer func() {
			_ = flowLn.Close()
		}()
	}

	if envBoolOrDefault("AUTODISCOVERY_ENABLED", false) {
		rawPolicy := strings.TrimSpace(os.Getenv("AUTODISCOVERY_POLICY_JSON"))
		if rawPolicy == "" {
			log.Printf("autodiscovery enabled but AUTODISCOVERY_POLICY_JSON is empty; scanning remains idle")
		} else {
			var adPolicy autodiscovery.Policy
			if err := json.Unmarshal([]byte(rawPolicy), &adPolicy); err != nil {
				log.Fatalf("parse AUTODISCOVERY_POLICY_JSON: %v", err)
			}
			if err := adPolicy.Validate(); err != nil {
				log.Fatalf("invalid AUTODISCOVERY_POLICY_JSON: %v", err)
			}
			adEngine := autodiscovery.NewEngine(credsProvider)
			log.Printf("autodiscovery engine ready (policy=%s, site=%s)", adPolicy.PolicyID, adPolicy.SiteID)
			go func() {
				res, err := adEngine.Run(ctx, adPolicy, nil)
				if err != nil {
					log.Printf("autodiscovery run failed: %v", err)
					return
				}
				log.Printf("autodiscovery run complete (scanned=%d, blocked_ssrf=%d, entities=%d, edges=%d)",
					res.TargetsScanned, res.TargetsBlockedSSRF, len(res.Entities), len(res.Edges))
			}()
		}
	}

	var wg sync.WaitGroup
	ticker := time.NewTicker(pollInterval)
	defer ticker.Stop()
	syncTicker := time.NewTicker(syncInterval)
	defer syncTicker.Stop()

	runPoll := func() {
		if diskBuf != nil {
			_, _ = diskBuf.Flush(ctx, func(fctx context.Context, payload []byte) error {
				var env ingestv1.Envelope
				if err := proto.Unmarshal(payload, &env); err != nil {
					return err
				}
				_, err := ingestClient.IngestBatch(fctx, &ingestv1.IngestBatchRequest{
					Envelope: &env,
					BatchId:  fmt.Sprintf("sitebuf-%d", time.Now().UnixNano()),
				})
				return err
			})
		}
		for _, t := range owned {
			t := t
			wg.Add(1)
			go func() {
				defer wg.Done()
				key := fmt.Sprintf("%s:%s:%s", t.TenantID, t.SiteID, t.TargetID)
				if err := limiter.Wait(ctx, key); err != nil {
					return
				}
				envs, err := collectOne(ctx, t, snmpCol, winrmCol, sshCol, k8sCol, cloudCol, restCol)
				if err != nil {
					colMetrics.RecordPollResult(false)
					log.Printf("collect %s (%s) failed: %v", t.TargetID, t.Protocol, err)
					return
				}
				colMetrics.RecordPollResult(true)
				sendCtx, sendCancel := context.WithTimeout(ctx, 10*time.Second)
				defer sendCancel()
				for i, env := range envs {
					if env == nil {
						continue
					}
					_, err = ingestClient.IngestBatch(sendCtx, &ingestv1.IngestBatchRequest{
						Envelope: env,
						BatchId:  fmt.Sprintf("%s-%d-%d", t.TargetID, time.Now().UnixNano(), i),
					})
					if err != nil {
						log.Printf("ship %s failed: %v", t.TargetID, err)
						if diskBuf != nil {
							if raw, mErr := proto.Marshal(env); mErr == nil {
								if bErr := diskBuf.Enqueue(raw); bErr != nil {
									log.Printf("sitebuf enqueue %s failed: %v", t.TargetID, bErr)
								}
							}
						}
					}
				}
			}()
		}
		if diskBuf != nil {
			st := diskBuf.Stats()
			colMetrics.SetSitebufStats(st.TotalBytes, int64(st.Depth), st.EvictedCount)
		}
	}

	runPoll()
	for {
		select {
		case <-ctx.Done():
			log.Printf("collectors shutting down, draining in-flight polls")
			if healthSrv != nil {
				shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
				_ = healthSrv.Shutdown(shutdownCtx)
				shutdownCancel()
			}
			done := make(chan struct{})
			go func() {
				wg.Wait()
				close(done)
			}()
			select {
			case <-done:
			case <-time.After(10 * time.Second):
				log.Printf("collectors drain timeout exceeded")
			}
			return
		case <-syncTicker.C:
			owned = loadOwned()
			ownedMu.Lock()
			ownedCount = len(owned)
			ownedMu.Unlock()
		case <-ticker.C:
			runPoll()
		}
	}
}

func collectOne(
	ctx context.Context,
	t TargetSpec,
	snmpCol *snmp.Collector,
	winrmCol *winrm.Collector,
	sshCol *ssh.Collector,
	k8sCol *k8s.Collector,
	cloudCol *cloud.Collector,
	restCol *restapi.Collector,
) ([]*ingestv1.Envelope, error) {
	switch strings.ToLower(strings.TrimSpace(t.Protocol)) {
	case "snmp":
		env, err := snmpCol.Collect(ctx, snmp.Target{
			TenantID:  t.TenantID,
			SiteID:    t.SiteID,
			TargetID:  t.TargetID,
			Host:      t.Host,
			Port:      uint16(t.Port),
			Version:   t.Version,
			SecretRef: t.SecretRef,
			OIDs:      t.OIDs,
		})
		return []*ingestv1.Envelope{env}, err
	case "winrm":
		env, err := winrmCol.Collect(ctx, winrm.Target{
			TenantID:  t.TenantID,
			SiteID:    t.SiteID,
			TargetID:  t.TargetID,
			Host:      t.Host,
			Port:      t.Port,
			UseTLS:    t.UseTLS,
			SecretRef: t.SecretRef,
		})
		return []*ingestv1.Envelope{env}, err
	case "ssh":
		env, err := sshCol.Collect(ctx, ssh.Target{
			TenantID:  t.TenantID,
			SiteID:    t.SiteID,
			TargetID:  t.TargetID,
			Host:      t.Host,
			Port:      t.Port,
			SecretRef: t.SecretRef,
		})
		return []*ingestv1.Envelope{env}, err
	case "k8s":
		env, err := k8sCol.Collect(ctx, k8s.Target{
			TenantID:  t.TenantID,
			SiteID:    t.SiteID,
			TargetID:  t.TargetID,
			APIServer: t.APIServer,
			SecretRef: t.SecretRef,
		})
		return []*ingestv1.Envelope{env}, err
	case "cloud":
		env, err := cloudCol.Collect(ctx, cloud.Target{
			TenantID:  t.TenantID,
			SiteID:    t.SiteID,
			TargetID:  t.TargetID,
			Provider:  t.Provider,
			Region:    t.Region,
			SecretRef: t.SecretRef,
		})
		return []*ingestv1.Envelope{env}, err
	case "restapi", "redfish":
		if t.Profile == nil {
			return nil, fmt.Errorf("restapi target %s requires mapping profile", t.TargetID)
		}
		return restCol.Collect(ctx, restapi.Target{
			TenantID:     t.TenantID,
			SiteID:       t.SiteID,
			TargetID:     t.TargetID,
			BaseURL:      t.BaseURL,
			EndpointPath: t.EndpointPath,
			SecretRef:    t.SecretRef,
			AllowPrivate: t.AllowPrivate,
			AllowHTTP:    t.AllowHTTP,
			Profile:      *t.Profile,
		})
	default:
		return nil, fmt.Errorf("unknown protocol %q", t.Protocol)
	}
}

func initCredentialProvider() (vault.CredentialProvider, error) {
	if addr := strings.TrimSpace(os.Getenv("VAULT_ADDR")); addr != "" {
		token := os.Getenv("VAULT_TOKEN")
		mount := envOrDefault("VAULT_KV_MOUNT", "secret")
		return vault.NewVaultKV2Provider(addr, token, mount)
	}
	return vault.NewStaticDevProvider(nil), nil
}

func dialGatewayMTLS(addr, caPath, certPath, keyPath string) (*grpc.ClientConn, error) {
	caPEM, err := os.ReadFile(caPath)
	if err != nil {
		return nil, fmt.Errorf("read CA %q: %w", caPath, err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(caPEM) {
		return nil, fmt.Errorf("parse CA %q", caPath)
	}
	cert, err := tls.LoadX509KeyPair(certPath, keyPath)
	if err != nil {
		return nil, fmt.Errorf("load client keypair: %w", err)
	}
	tlsCfg := &tls.Config{
		Certificates: []tls.Certificate{cert},
		RootCAs:      pool,
		MinVersion:   tls.VersionTLS12,
	}
	return grpc.NewClient(addr, grpc.WithTransportCredentials(credentials.NewTLS(tlsCfg)))
}

func loadTargetsFromEnv() []TargetSpec {
	raw := strings.TrimSpace(os.Getenv("COLLECTOR_TARGETS_JSON"))
	if raw == "" {
		return nil
	}
	var specs []TargetSpec
	if err := json.Unmarshal([]byte(raw), &specs); err != nil {
		log.Printf("invalid COLLECTOR_TARGETS_JSON: %v", err)
		return nil
	}
	return specs
}

func envOrDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envIntOrDefault(key string, fallback int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return fallback
	}
	return n
}

func envBoolOrDefault(key string, fallback bool) bool {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		return fallback
	}
	return b
}
