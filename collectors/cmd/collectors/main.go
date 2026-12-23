package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"flag"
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
	"github.com/abhimanyu840/Zenvora/collectors/internal/runtime"
	"github.com/abhimanyu840/Zenvora/collectors/internal/shard"
	"github.com/abhimanyu840/Zenvora/collectors/internal/sitebuf"
	"github.com/abhimanyu840/Zenvora/collectors/internal/snmp"
	"github.com/abhimanyu840/Zenvora/collectors/internal/snmptrap"
	"github.com/abhimanyu840/Zenvora/collectors/internal/ssh"
	"github.com/abhimanyu840/Zenvora/collectors/internal/syslog"
	"github.com/abhimanyu840/Zenvora/collectors/internal/universalpack"
	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
	"github.com/abhimanyu840/Zenvora/collectors/internal/winrm"
	"github.com/abhimanyu840/Zenvora/mapper"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials"
	_ "google.golang.org/grpc/encoding/gzip"
	"google.golang.org/protobuf/proto"
)

const (
	collectorContractVersion = "v1"
	defaultHealthListen      = "127.0.0.1:8082"
	defaultSitebufMaxBytes   = int64(64 << 20) // 64 MiB
	defaultSitebufMaxItem    = int64(4 << 20)  // 4 MiB
	defaultDrainInterval     = 2 * time.Second
	haScopeLocalOnly         = "local_only"
)

// validateCollectorStartupCompatibility verifies that the collector binary's
// wire/schema contract matches ZENVORA_EXPECTED_CONTRACT_VERSION (defaults to "v1").
// Collectors carry no direct database drivers (SEC-11), so compatibility is
// enforced at the gateway/control-plane contract boundary before dialing.
func validateCollectorStartupCompatibility(getenv func(string) string) error {
	if getenv == nil {
		getenv = os.Getenv
	}
	expected := strings.TrimSpace(getenv("ZENVORA_EXPECTED_CONTRACT_VERSION"))
	if expected == "" {
		expected = collectorContractVersion
	}
	if expected != collectorContractVersion {
		return fmt.Errorf(
			"collector contract version mismatch: binary supports %q, ZENVORA_EXPECTED_CONTRACT_VERSION requires %q (upgrade collectors binary or align contract version per docs/implementation/phase-49/upgrade-and-rollback-guide.md)",
			collectorContractVersion,
			expected,
		)
	}
	return nil
}

// [HUMAN REVIEW] Security/reliability-critical Site Collector entrypoint wiring:
// - SHARD_LEASE_ENABLED=true requires explicit SHARD_LEASE_ALLOW_LOCAL_ONLY=true (InMemoryLeaseStore).
// - /readyz exposes bounded fields only on ZENVORA_COLLECTORS_HEALTH_LISTEN (loopback default).
// - TenantID and SiteID on passive listeners are derived strictly from collector config.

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

// SiteCollectorConfig is the JSON configuration file schema loaded via --config.
// Precedence: CLI flag > environment variable > JSON config file > built-in defaults.
type SiteCollectorConfig struct {
	ConfigPath string `json:"-"`

	GatewayAddr  string `json:"gateway_addr,omitempty"`
	TLSCAPath    string `json:"tls_ca_path,omitempty"`
	TLSCertPath  string `json:"tls_cert_path,omitempty"`
	TLSKeyPath   string `json:"tls_key_path,omitempty"`
	HealthListen string `json:"health_listen,omitempty"`

	TenantID string `json:"tenant_id,omitempty"`
	SiteID   string `json:"site_id,omitempty"`

	ShardIndex int    `json:"shard_index,omitempty"`
	ShardCount int    `json:"shard_count,omitempty"`
	ShardMode  string `json:"shard_mode,omitempty"`
	ShardSelf  string `json:"shard_self_id,omitempty"`
	ShardPeers string `json:"shard_peers,omitempty"`

	ShardLeaseEnabled        bool `json:"shard_lease_enabled,omitempty"`
	ShardLeaseAllowLocalOnly bool `json:"shard_lease_allow_local_only,omitempty"`
	ShardLeaseTTLSeconds     int  `json:"shard_lease_ttl_seconds,omitempty"`

	PollIntervalSeconds       int `json:"poll_interval_seconds,omitempty"`
	TargetSyncIntervalSeconds int `json:"target_sync_interval_seconds,omitempty"`
	MaxConcurrentJobs         int `json:"max_concurrent_jobs,omitempty"`

	SitebufDir          string  `json:"sitebuf_dir,omitempty"`
	SitebufEnableGzip   bool    `json:"sitebuf_enable_gzip,omitempty"`
	MaxTenantBytes      int64   `json:"sitebuf_max_tenant_bytes,omitempty"`
	MaxSourceBytes      int64   `json:"sitebuf_max_source_bytes,omitempty"`
	ControlReserveRatio float64 `json:"sitebuf_control_reserve_ratio,omitempty"`
	HighWaterRatio      float64 `json:"sitebuf_high_water_ratio,omitempty"`
	LowWaterRatio       float64 `json:"sitebuf_low_water_ratio,omitempty"`

	APIURL   string `json:"api_url,omitempty"`
	APIToken string `json:"api_token,omitempty"`

	SNMPTrapEnabled            bool                        `json:"snmp_trap_enabled,omitempty"`
	SNMPTrapAddr               string                      `json:"snmp_trap_addr,omitempty"`
	SNMPTrapDedupWindow        string                      `json:"snmp_trap_dedup_window,omitempty"`
	SNMPTrapTransportDupWindow string                      `json:"snmp_trap_transport_dup_window,omitempty"`
	SNMPTrapDedupFlushInterval string                      `json:"snmp_trap_dedup_flush_interval,omitempty"`
	SNMPTrapMaxDedupEntries    int                         `json:"snmp_trap_max_dedup_entries,omitempty"`
	SNMPTrapMappings           []universalpack.TrapMapping `json:"snmp_trap_mappings,omitempty"`

	SyslogEnabled bool   `json:"syslog_enabled,omitempty"`
	SyslogUDPAddr string `json:"syslog_udp_addr,omitempty"`
	SyslogTCPAddr string `json:"syslog_tcp_addr,omitempty"`
	SyslogTLSAddr string `json:"syslog_tls_addr,omitempty"`
	SyslogTLSCert string `json:"syslog_tls_cert,omitempty"`
	SyslogTLSKey  string `json:"syslog_tls_key,omitempty"`

	FlowCollectorEnabled        bool   `json:"flow_collector_enabled,omitempty"`
	FlowCollectorAddr           string `json:"flow_collector_addr,omitempty"`
	FlowMaxActive               int    `json:"flow_max_active,omitempty"`
	FlowFlushIntervalSeconds    int    `json:"flow_flush_interval_seconds,omitempty"`
	FlowCollapseEphemeralPorts  bool   `json:"flow_collapse_ephemeral_ports,omitempty"`
	FlowRawMode                 string `json:"flow_raw_mode,omitempty"`
	FlowRawSampleRate           uint64 `json:"flow_raw_sample_rate,omitempty"`
	FlowMaxOverflowRawPerWindow uint64 `json:"flow_max_overflow_raw_per_window,omitempty"`
	FlowLateTolerance           string `json:"flow_late_tolerance,omitempty"`

	AutodiscoveryEnabled    bool            `json:"autodiscovery_enabled,omitempty"`
	AutodiscoveryPolicyJSON json.RawMessage `json:"autodiscovery_policy_json,omitempty"`

	Targets []TargetSpec `json:"targets,omitempty"`
}

func defaultSiteCollectorConfig() *SiteCollectorConfig {
	return &SiteCollectorConfig{
		GatewayAddr:                "127.0.0.1:9443",
		TLSCAPath:                  "deploy/certs/ca.crt",
		TLSCertPath:                "deploy/certs/agent.crt",
		TLSKeyPath:                 "deploy/certs/agent.key",
		HealthListen:               defaultHealthListen,
		ShardIndex:                 0,
		ShardCount:                 1,
		ShardMode:                  "modulo",
		ShardLeaseTTLSeconds:       int(shard.DefaultLeaseTTL / time.Second),
		PollIntervalSeconds:        30,
		TargetSyncIntervalSeconds:  60,
		MaxConcurrentJobs:          runtime.DefaultMaxConcurrentJobs,
		SNMPTrapAddr:               snmptrap.DefaultAddr,
		SNMPTrapDedupWindow:        snmptrap.DefaultDedupWindow.String(),
		SyslogUDPAddr:              ":514",
		FlowCollectorAddr:          netflow.DefaultAddr,
		FlowMaxActive:              netflow.DefaultMaxActiveFlows,
		FlowFlushIntervalSeconds:   10,
		FlowCollapseEphemeralPorts: true,
		FlowRawMode:                string(netflow.RawModeNone),
	}
}

// loadConfig resolves configuration with precedence: flag > env > file > defaults.
func loadConfig(args []string, getenv func(string) string) (*SiteCollectorConfig, error) {
	if getenv == nil {
		getenv = os.Getenv
	}
	cfg := defaultSiteCollectorConfig()

	fs := flag.NewFlagSet("zenvora-site-collector", flag.ContinueOnError)
	var (
		configFlag       string
		gatewayFlag      string
		healthListenFlag string
		tenantIDFlag     string
		siteIDFlag       string
		sitebufDirFlag   string
		sitebufGzipFlag  bool
		shardSelfFlag    string
		shardModeFlag    string
		shardIndexFlag   int
		shardCountFlag   int
		pollIntervalFlag int
		leaseEnabledFlag bool
		leaseLocalFlag   bool
	)
	fs.StringVar(&configFlag, "config", "", "Path to JSON Site Collector config file")
	fs.StringVar(&gatewayFlag, "gateway-addr", "", "Gateway mTLS gRPC address")
	fs.StringVar(&healthListenFlag, "health-listen", "", "Health/readiness/metrics HTTP listen address (or \"off\")")
	fs.StringVar(&tenantIDFlag, "tenant-id", "", "Collector tenant ID")
	fs.StringVar(&siteIDFlag, "site-id", "", "Collector site ID")
	fs.StringVar(&sitebufDirFlag, "sitebuf-dir", "", "Path to on-disk sitebuf directory")
	fs.BoolVar(&sitebufGzipFlag, "sitebuf-gzip", false, "Enable gzip compression for sitebuf and gRPC IngestBatch")
	fs.StringVar(&shardSelfFlag, "shard-self-id", "", "Logical node ID for consistent hashing / lease ownership")
	fs.StringVar(&shardModeFlag, "shard-mode", "", "Sharding mode (modulo or consistent_hash)")
	fs.IntVar(&shardIndexFlag, "shard-index", 0, "Shard index for modulo sharding")
	fs.IntVar(&shardCountFlag, "shard-count", 1, "Total shard count for modulo sharding")
	fs.IntVar(&pollIntervalFlag, "poll-interval-seconds", 0, "Polling interval in seconds")
	fs.BoolVar(&leaseEnabledFlag, "shard-lease-enabled", false, "Enable local-only shard lease fencing")
	fs.BoolVar(&leaseLocalFlag, "shard-lease-allow-local-only", false, "Acknowledge InMemoryLeaseStore local-only scope")

	if err := fs.Parse(args); err != nil {
		return nil, err
	}

	setFlags := make(map[string]bool)
	fs.Visit(func(f *flag.Flag) {
		setFlags[f.Name] = true
	})

	// 1. Load JSON config file if provided (via --config or ZENVORA_COLLECTOR_CONFIG).
	cfgPath := strings.TrimSpace(configFlag)
	if cfgPath == "" {
		cfgPath = strings.TrimSpace(getenv("ZENVORA_COLLECTOR_CONFIG"))
	}
	if cfgPath != "" {
		raw, err := os.ReadFile(cfgPath)
		if err != nil {
			return nil, fmt.Errorf("read config %q: %w", cfgPath, err)
		}
		if err := json.Unmarshal(raw, cfg); err != nil {
			return nil, fmt.Errorf("parse JSON config %q: %w", cfgPath, err)
		}
		cfg.ConfigPath = cfgPath
	}

	// 2. Apply environment variable overrides (env > file).
	applyEnvStr(getenv, "ZENVORA_GATEWAY_ADDR", &cfg.GatewayAddr)
	applyEnvStr(getenv, "ZENVORA_TLS_CA", &cfg.TLSCAPath)
	applyEnvStr(getenv, "ZENVORA_TLS_CERT", &cfg.TLSCertPath)
	applyEnvStr(getenv, "ZENVORA_TLS_KEY", &cfg.TLSKeyPath)
	applyEnvStr(getenv, "ZENVORA_COLLECTORS_HEALTH_LISTEN", &cfg.HealthListen)
	applyEnvStr(getenv, "ZENVORA_TENANT_ID", &cfg.TenantID)
	applyEnvStr(getenv, "ZENVORA_SITE_ID", &cfg.SiteID)
	applyEnvStr(getenv, "ZENVORA_API_URL", &cfg.APIURL)
	applyEnvStr(getenv, "ZENVORA_API_TOKEN", &cfg.APIToken)

	applyEnvInt(getenv, "SHARD_INDEX", &cfg.ShardIndex)
	applyEnvInt(getenv, "SHARD_COUNT", &cfg.ShardCount)
	applyEnvStr(getenv, "SHARD_MODE", &cfg.ShardMode)
	applyEnvStr(getenv, "SHARD_SELF_ID", &cfg.ShardSelf)
	applyEnvStr(getenv, "SHARD_PEERS", &cfg.ShardPeers)

	applyEnvBool(getenv, "SHARD_LEASE_ENABLED", &cfg.ShardLeaseEnabled)
	applyEnvBool(getenv, "SHARD_LEASE_ALLOW_LOCAL_ONLY", &cfg.ShardLeaseAllowLocalOnly)
	applyEnvInt(getenv, "SHARD_LEASE_TTL_SECONDS", &cfg.ShardLeaseTTLSeconds)

	applyEnvInt(getenv, "POLL_INTERVAL_SECONDS", &cfg.PollIntervalSeconds)
	applyEnvInt(getenv, "TARGET_SYNC_INTERVAL_SECONDS", &cfg.TargetSyncIntervalSeconds)
	applyEnvInt(getenv, "COLLECTOR_MAX_CONCURRENT_JOBS", &cfg.MaxConcurrentJobs)

	applyEnvStr(getenv, "SITEBUF_DIR", &cfg.SitebufDir)
	applyEnvBool(getenv, "SITEBUF_ENABLE_GZIP", &cfg.SitebufEnableGzip)
	applyEnvInt64(getenv, "SITEBUF_MAX_TENANT_BYTES", &cfg.MaxTenantBytes)
	applyEnvInt64(getenv, "SITEBUF_MAX_SOURCE_BYTES", &cfg.MaxSourceBytes)
	applyEnvFloat64(getenv, "SITEBUF_CONTROL_RESERVE_RATIO", &cfg.ControlReserveRatio)
	applyEnvFloat64(getenv, "SITEBUF_HIGH_WATER_RATIO", &cfg.HighWaterRatio)
	applyEnvFloat64(getenv, "SITEBUF_LOW_WATER_RATIO", &cfg.LowWaterRatio)

	applyEnvBool(getenv, "SNMP_TRAP_ENABLED", &cfg.SNMPTrapEnabled)
	applyEnvStr(getenv, "SNMP_TRAP_ADDR", &cfg.SNMPTrapAddr)
	applyEnvStr(getenv, "SNMP_TRAP_DEDUP_WINDOW", &cfg.SNMPTrapDedupWindow)
	applyEnvStr(getenv, "SNMP_TRAP_TRANSPORT_DUP_WINDOW", &cfg.SNMPTrapTransportDupWindow)
	applyEnvStr(getenv, "SNMP_TRAP_DEDUP_FLUSH_INTERVAL", &cfg.SNMPTrapDedupFlushInterval)
	applyEnvInt(getenv, "SNMP_TRAP_MAX_DEDUP_ENTRIES", &cfg.SNMPTrapMaxDedupEntries)
	if rawMappings := strings.TrimSpace(getenv("SNMP_TRAP_MAPPINGS_JSON")); rawMappings != "" {
		var mappings []universalpack.TrapMapping
		if err := json.Unmarshal([]byte(rawMappings), &mappings); err != nil {
			return nil, fmt.Errorf("parse SNMP_TRAP_MAPPINGS_JSON: %w", err)
		}
		cfg.SNMPTrapMappings = mappings
	}

	applyEnvBool(getenv, "SYSLOG_ENABLED", &cfg.SyslogEnabled)
	applyEnvStr(getenv, "SYSLOG_UDP_ADDR", &cfg.SyslogUDPAddr)
	applyEnvStr(getenv, "SYSLOG_TCP_ADDR", &cfg.SyslogTCPAddr)
	applyEnvStr(getenv, "SYSLOG_TLS_ADDR", &cfg.SyslogTLSAddr)
	applyEnvStr(getenv, "SYSLOG_TLS_CERT", &cfg.SyslogTLSCert)
	applyEnvStr(getenv, "SYSLOG_TLS_KEY", &cfg.SyslogTLSKey)

	applyEnvBool(getenv, "FLOW_COLLECTOR_ENABLED", &cfg.FlowCollectorEnabled)
	applyEnvStr(getenv, "FLOW_COLLECTOR_ADDR", &cfg.FlowCollectorAddr)
	applyEnvInt(getenv, "FLOW_MAX_ACTIVE", &cfg.FlowMaxActive)
	applyEnvInt(getenv, "FLOW_FLUSH_INTERVAL_SECONDS", &cfg.FlowFlushIntervalSeconds)
	applyEnvBool(getenv, "FLOW_COLLAPSE_EPHEMERAL_PORTS", &cfg.FlowCollapseEphemeralPorts)
	applyEnvStr(getenv, "FLOW_RAW_MODE", &cfg.FlowRawMode)
	applyEnvUint64(getenv, "FLOW_RAW_SAMPLE_RATE", &cfg.FlowRawSampleRate)
	applyEnvUint64(getenv, "FLOW_MAX_OVERFLOW_RAW_PER_WINDOW", &cfg.FlowMaxOverflowRawPerWindow)
	applyEnvStr(getenv, "FLOW_LATE_TOLERANCE", &cfg.FlowLateTolerance)

	applyEnvBool(getenv, "AUTODISCOVERY_ENABLED", &cfg.AutodiscoveryEnabled)
	if rawPolicy := strings.TrimSpace(getenv("AUTODISCOVERY_POLICY_JSON")); rawPolicy != "" {
		cfg.AutodiscoveryPolicyJSON = json.RawMessage(rawPolicy)
	}
	if rawTargets := strings.TrimSpace(getenv("COLLECTOR_TARGETS_JSON")); rawTargets != "" {
		var specs []TargetSpec
		if err := json.Unmarshal([]byte(rawTargets), &specs); err != nil {
			log.Printf("invalid COLLECTOR_TARGETS_JSON: %v", err)
		} else {
			cfg.Targets = specs
		}
	}

	// 3. Apply explicit CLI flag overrides (flag > env > file > defaults).
	if setFlags["gateway-addr"] {
		cfg.GatewayAddr = gatewayFlag
	}
	if setFlags["health-listen"] {
		cfg.HealthListen = healthListenFlag
	}
	if setFlags["tenant-id"] {
		cfg.TenantID = tenantIDFlag
	}
	if setFlags["site-id"] {
		cfg.SiteID = siteIDFlag
	}
	if setFlags["sitebuf-dir"] {
		cfg.SitebufDir = sitebufDirFlag
	}
	if setFlags["sitebuf-gzip"] {
		cfg.SitebufEnableGzip = sitebufGzipFlag
	}
	if setFlags["shard-self-id"] {
		cfg.ShardSelf = shardSelfFlag
	}
	if setFlags["shard-mode"] {
		cfg.ShardMode = shardModeFlag
	}
	if setFlags["shard-index"] {
		cfg.ShardIndex = shardIndexFlag
	}
	if setFlags["shard-count"] {
		cfg.ShardCount = shardCountFlag
	}
	if setFlags["poll-interval-seconds"] {
		cfg.PollIntervalSeconds = pollIntervalFlag
	}
	if setFlags["shard-lease-enabled"] {
		cfg.ShardLeaseEnabled = leaseEnabledFlag
	}
	if setFlags["shard-lease-allow-local-only"] {
		cfg.ShardLeaseAllowLocalOnly = leaseLocalFlag
	}

	// Normalize non-positive defaults after merging.
	if cfg.ShardCount <= 0 {
		cfg.ShardCount = 1
	}
	if cfg.PollIntervalSeconds <= 0 {
		cfg.PollIntervalSeconds = 30
	}
	if cfg.TargetSyncIntervalSeconds <= 0 {
		cfg.TargetSyncIntervalSeconds = 60
	}
	if cfg.MaxConcurrentJobs <= 0 {
		cfg.MaxConcurrentJobs = runtime.DefaultMaxConcurrentJobs
	}
	if cfg.ShardLeaseTTLSeconds <= 0 {
		cfg.ShardLeaseTTLSeconds = int(shard.DefaultLeaseTTL / time.Second)
	}
	if cfg.FlowMaxActive <= 0 {
		cfg.FlowMaxActive = netflow.DefaultMaxActiveFlows
	}
	if cfg.FlowFlushIntervalSeconds <= 0 {
		cfg.FlowFlushIntervalSeconds = 10
	}
	if strings.TrimSpace(cfg.HealthListen) == "" {
		cfg.HealthListen = defaultHealthListen
	}
	if strings.TrimSpace(cfg.FlowRawMode) == "" {
		cfg.FlowRawMode = string(netflow.RawModeNone)
	}

	return cfg, nil
}

// initLeaseManager validates the local-only lease gate and returns a LeaseManager when enabled.
func initLeaseManager(cfg *SiteCollectorConfig) (*shard.LeaseManager, string, error) {
	if !cfg.ShardLeaseEnabled {
		return nil, "", nil
	}
	if !cfg.ShardLeaseAllowLocalOnly {
		return nil, "", errors.New("SHARD_LEASE_ENABLED=true requires SHARD_LEASE_ALLOW_LOCAL_ONLY=true (Phase 55 ships InMemoryLeaseStore with ha_scope=local_only only)")
	}
	selfID := strings.TrimSpace(cfg.ShardSelf)
	if selfID == "" {
		host, err := os.Hostname()
		if err != nil || host == "" {
			host = "site-collector-local"
		}
		selfID = host
	}
	store := shard.NewInMemoryLeaseStore(nil)
	lm, err := shard.NewLeaseManager(shard.LeaseManagerConfig{
		Store:    store,
		SelfID:   selfID,
		LeaseTTL: time.Duration(cfg.ShardLeaseTTLSeconds) * time.Second,
		OnFenced: func(key string, epoch uint64, reason error) {
			log.Printf("lease manager self-fenced (key=%s, epoch=%d, reason=%v)", key, epoch, reason)
		},
	})
	if err != nil {
		return nil, "", err
	}
	return lm, haScopeLocalOnly, nil
}

func ingestSendOptions(enableGzip bool) []grpc.CallOption {
	if enableGzip {
		return []grpc.CallOption{grpc.UseCompressor("gzip")}
	}
	return nil
}

func parseDurationOrSeconds(raw string, fallback time.Duration) time.Duration {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return fallback
	}
	if d, err := time.ParseDuration(raw); err == nil && d > 0 {
		return d
	}
	if secs, err := strconv.Atoi(raw); err == nil && secs > 0 {
		return time.Duration(secs) * time.Second
	}
	return fallback
}

func main() {
	if err := validateCollectorStartupCompatibility(os.Getenv); err != nil {
		log.Fatalf("startup compatibility check failed: %v", err)
	}
	log.Printf("collectors startup compatibility verified (contract_version=%s)", collectorContractVersion)

	cfg, err := loadConfig(os.Args[1:], os.Getenv)
	if err != nil {
		log.Fatalf("load config: %v", err)
	}

	leaseMgr, haScope, err := initLeaseManager(cfg)
	if err != nil {
		log.Fatalf("init shard lease manager: %v", err)
	}

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	var shardRing *shard.ConsistentHashRing
	if cfg.ShardMode == "consistent_hash" {
		var peers []string
		for _, p := range strings.Split(cfg.ShardPeers, ",") {
			if trimmed := strings.TrimSpace(p); trimmed != "" {
				peers = append(peers, trimmed)
			}
		}
		shardRing = shard.NewConsistentHashRing(peers, 64)
	}
	pollInterval := time.Duration(cfg.PollIntervalSeconds) * time.Second
	syncInterval := time.Duration(cfg.TargetSyncIntervalSeconds) * time.Second

	var diskBuf *sitebuf.DiskBuffer
	if sitebufDir := strings.TrimSpace(cfg.SitebufDir); sitebufDir != "" {
		db, err := sitebuf.Open(sitebuf.Config{
			Dir:                 sitebufDir,
			MaxBytes:            defaultSitebufMaxBytes,
			MaxItemBytes:        defaultSitebufMaxItem,
			MaxTenantBytes:      cfg.MaxTenantBytes,
			MaxSourceBytes:      cfg.MaxSourceBytes,
			ControlReserveRatio: cfg.ControlReserveRatio,
			HighWaterRatio:      cfg.HighWaterRatio,
			LowWaterRatio:       cfg.LowWaterRatio,
			EnableGzip:          cfg.SitebufEnableGzip,
		})
		if err != nil {
			log.Fatalf("init sitebuf %s: %v", sitebufDir, err)
		}
		diskBuf = db
		defer func() {
			_ = diskBuf.Close()
		}()
	}

	if leaseMgr != nil {
		leaseKey := fmt.Sprintf("shard:%s:%s:%d", cfg.TenantID, cfg.SiteID, cfg.ShardIndex)
		if _, err := leaseMgr.AcquireOrRenew(ctx, leaseKey); err != nil {
			log.Fatalf("acquire shard lease %s: %v", leaseKey, err)
		}
		leaseMgr.Start(ctx)
		defer leaseMgr.Stop()
	}

	credsProvider, err := initCredentialProvider()
	if err != nil {
		log.Fatalf("init credential provider: %v", err)
	}

	grpcConn, err := dialGatewayMTLS(cfg.GatewayAddr, cfg.TLSCAPath, cfg.TLSCertPath, cfg.TLSKeyPath)
	if err != nil {
		log.Fatalf("dial gateway %s: %v", cfg.GatewayAddr, err)
	}
	defer func() {
		_ = grpcConn.Close()
	}()

	ingestClient := ingestv1.NewIngestServiceClient(grpcConn)
	sendOpts := ingestSendOptions(cfg.SitebufEnableGzip)
	limiter := ratelimit.NewTargetLimiter(2, 4, 1*time.Second, 30*time.Second)
	pollRunner := runtime.NewRunner(runtime.RunnerConfig{
		MaxConcurrentJobs: cfg.MaxConcurrentJobs,
		TargetTimeout:     runtime.DefaultTargetTimeout,
		FailureThreshold:  runtime.DefaultFailureThreshold,
		Cooldown:          runtime.DefaultCooldown,
		Limiter:           limiter,
	})

	snmpCol := snmp.NewCollector(credsProvider, nil)
	winrmCol := winrm.NewCollector(credsProvider, nil)
	sshCol := ssh.NewCollector(credsProvider, nil)
	k8sCol := k8s.NewCollector(credsProvider, nil)
	cloudCol := cloud.NewCollector(credsProvider, nil)
	restCol := restapi.NewCollector(credsProvider)

	syncer := restapi.NewControlPlaneSyncer(
		cfg.APIURL,
		cfg.APIToken,
		cfg.TenantID,
	)

	loadOwned := func() []TargetSpec {
		targets := append([]TargetSpec(nil), cfg.Targets...)
		if synced, err := syncer.FetchTargets(ctx); err != nil {
			log.Printf("control plane target sync failed (using configured fallback): %v", err)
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
			if shard.OwnsTargetByMode(cfg.ShardMode, t.TenantID, t.SiteID, t.TargetID, cfg.ShardSelf, cfg.ShardIndex, cfg.ShardCount, shardRing) {
				owned = append(owned, t)
			}
		}
		return owned
	}

	owned := loadOwned()
	log.Printf("collectors started (shard=%d/%d, mode=%s, owned_targets=%d, interval=%s, ha_scope=%s, gzip=%t)",
		cfg.ShardIndex, cfg.ShardCount, cfg.ShardMode, len(owned), pollInterval, haScope, cfg.SitebufEnableGzip)

	colMetrics := newCollectorMetrics()
	var ownedMu sync.RWMutex
	ownedCount := len(owned)
	healthAddr := cfg.HealthListen
	var healthSrv *http.Server
	if !strings.EqualFold(healthAddr, "off") {
		healthMux := buildCollectorHealthMuxWithState(func() CollectorReadyState {
			ownedMu.RLock()
			count := ownedCount
			ownedMu.RUnlock()
			fenced := leaseMgr != nil && leaseMgr.IsFenced()
			bufHealthy := true
			if diskBuf != nil {
				bufHealthy = !diskBuf.IsBackpressured()
			}
			return CollectorReadyState{
				Ready:          grpcConn != nil,
				OwnedTargets:   count,
				Fenced:         fenced,
				SitebufHealthy: bufHealthy,
				HAScope:        haScope,
			}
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

	var trapLn *snmptrap.Listener
	if cfg.SNMPTrapEnabled {
		ln, err := snmptrap.NewListener(snmptrap.Config{
			Addr:               cfg.SNMPTrapAddr,
			TenantID:           cfg.TenantID,
			SiteID:             cfg.SiteID,
			DedupWindow:        parseDurationOrSeconds(cfg.SNMPTrapDedupWindow, snmptrap.DefaultDedupWindow),
			TransportDupWindow: parseDurationOrSeconds(cfg.SNMPTrapTransportDupWindow, snmptrap.DefaultTransportDupWindow),
			DedupFlushInterval: parseDurationOrSeconds(cfg.SNMPTrapDedupFlushInterval, snmptrap.DefaultDedupFlushInterval),
			MaxDedupEntries:    cfg.SNMPTrapMaxDedupEntries,
			Mappings:           cfg.SNMPTrapMappings,
			Buffer:             diskBuf,
		})
		if err != nil {
			log.Fatalf("init snmptrap listener: %v", err)
		}
		trapLn = ln
		go func() {
			if err := trapLn.Start(ctx); err != nil {
				log.Printf("snmptrap listener stopped: %v", err)
			}
		}()
		defer func() {
			_ = trapLn.Close()
		}()
	}

	var sysLn *syslog.Listener
	if cfg.SyslogEnabled {
		var tlsCfg *tls.Config
		tlsCert := strings.TrimSpace(cfg.SyslogTLSCert)
		tlsKey := strings.TrimSpace(cfg.SyslogTLSKey)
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
		ln, err := syslog.NewListener(syslog.Config{
			UDPAddr:   cfg.SyslogUDPAddr,
			TCPAddr:   cfg.SyslogTCPAddr,
			TLSAddr:   cfg.SyslogTLSAddr,
			TLSConfig: tlsCfg,
			TenantID:  cfg.TenantID,
			SiteID:    cfg.SiteID,
			Buffer:    diskBuf,
		})
		if err != nil {
			log.Fatalf("init syslog listener: %v", err)
		}
		sysLn = ln
		go func() {
			if err := sysLn.Start(ctx); err != nil {
				log.Printf("syslog listener stopped: %v", err)
			}
		}()
		defer func() {
			_ = sysLn.Close()
		}()
	}

	var flowLn *netflow.Listener
	if cfg.FlowCollectorEnabled {
		ln, err := netflow.NewListener(netflow.Config{
			Addr:     cfg.FlowCollectorAddr,
			TenantID: cfg.TenantID,
			SiteID:   cfg.SiteID,
			Aggregator: netflow.AggregatorConfig{
				MaxActiveFlows:          cfg.FlowMaxActive,
				FlushInterval:           time.Duration(cfg.FlowFlushIntervalSeconds) * time.Second,
				CollapseEphemeralPorts:  cfg.FlowCollapseEphemeralPorts,
				RawMode:                 netflow.RawFlowMode(cfg.FlowRawMode),
				RawSampleRate:           cfg.FlowRawSampleRate,
				MaxOverflowRawPerWindow: cfg.FlowMaxOverflowRawPerWindow,
				LateTolerance:           parseDurationOrSeconds(cfg.FlowLateTolerance, netflow.DefaultLateTolerance),
			},
			OnFlush: func(flows []netflow.AggregatedFlow) {
				if len(flows) == 0 || diskBuf == nil {
					return
				}
				if leaseMgr != nil && leaseMgr.IsFenced() {
					leaseMgr.RecordStaleEpochDrop()
					return
				}
				envs, err := netflow.FlowBatchToEnvelope(cfg.TenantID, cfg.SiteID, flows, netflow.DefaultFlowChunkBytes)
				if err != nil {
					log.Printf("encode flow batch envelope: %v", err)
					return
				}
				for _, env := range envs {
					raw, mErr := proto.Marshal(env)
					if mErr != nil {
						log.Printf("marshal flow envelope: %v", mErr)
						continue
					}
					err = diskBuf.EnqueueWithMeta(sitebuf.RecordMeta{
						TenantID: cfg.TenantID,
						SourceID: cfg.SiteID,
						Priority: sitebuf.PriorityBulk,
					}, raw)
					if err != nil {
						log.Printf("spool flow envelope to sitebuf: %v", err)
					}
				}
			},
		})
		if err != nil {
			log.Fatalf("init netflow listener: %v", err)
		}
		flowLn = ln
		go func() {
			if err := flowLn.Start(ctx); err != nil {
				log.Printf("netflow listener stopped: %v", err)
			}
		}()
		defer func() {
			_ = flowLn.Close()
		}()
	}

	if cfg.AutodiscoveryEnabled {
		rawPolicy := strings.TrimSpace(string(cfg.AutodiscoveryPolicyJSON))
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

	// Dedicated background sitebuf drainer goroutine using FlushWithRetry, gated by LeaseManager.IsFenced().
	var drainerWG sync.WaitGroup
	if diskBuf != nil {
		drainerWG.Add(1)
		go func() {
			defer drainerWG.Done()
			drainTicker := time.NewTicker(defaultDrainInterval)
			defer drainTicker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-drainTicker.C:
					if leaseMgr != nil && leaseMgr.IsFenced() {
						continue
					}
					_, _ = diskBuf.FlushWithRetry(ctx, func(fctx context.Context, payload []byte) error {
						if leaseMgr != nil && leaseMgr.IsFenced() {
							return shard.ErrFenced
						}
						var env ingestv1.Envelope
						if err := proto.Unmarshal(payload, &env); err != nil {
							return err
						}
						_, err := ingestClient.IngestBatch(fctx, &ingestv1.IngestBatchRequest{
							Envelope: &env,
							BatchId:  fmt.Sprintf("sitebuf-%d", time.Now().UnixNano()),
						}, sendOpts...)
						return err
					}, sitebuf.RetryConfig{})
					st := diskBuf.Stats()
					colMetrics.SetSitebufStats(st.TotalBytes, int64(st.Depth), st.EvictedCount)
				}
			}
		}()
	}

	var wg sync.WaitGroup
	ticker := time.NewTicker(pollInterval)
	defer ticker.Stop()
	syncTicker := time.NewTicker(syncInterval)
	defer syncTicker.Stop()

	runPoll := func() {
		if leaseMgr != nil && leaseMgr.IsFenced() {
			return
		}
		if len(owned) == 0 {
			return
		}
		jobs := make([]runtime.TargetJob, 0, len(owned))
		for _, t := range owned {
			t := t
			jobs = append(jobs, runtime.TargetJob{
				Key: runtime.TargetKey{
					TenantID: t.TenantID,
					SiteID:   t.SiteID,
					TargetID: t.TargetID,
					Protocol: t.Protocol,
				},
				SecretRef: t.SecretRef,
				Run: func(jobCtx context.Context) error {
					if leaseMgr != nil && leaseMgr.IsFenced() {
						return shard.ErrFenced
					}
					envs, err := collectOne(jobCtx, t, snmpCol, winrmCol, sshCol, k8sCol, cloudCol, restCol)
					if err != nil {
						colMetrics.RecordPollResult(false)
						log.Printf("collect %s (%s) failed: %v", t.TargetID, t.Protocol, err)
						return err
					}
					colMetrics.RecordPollResult(true)
					sendCtx, sendCancel := context.WithTimeout(jobCtx, 10*time.Second)
					defer sendCancel()
					for i, env := range envs {
						if env == nil {
							continue
						}
						_, err = ingestClient.IngestBatch(sendCtx, &ingestv1.IngestBatchRequest{
							Envelope: env,
							BatchId:  fmt.Sprintf("%s-%d-%d", t.TargetID, time.Now().UnixNano(), i),
						}, sendOpts...)
						if err != nil {
							log.Printf("ship %s failed: %v", t.TargetID, err)
							if diskBuf != nil {
								if raw, mErr := proto.Marshal(env); mErr == nil {
									bErr := diskBuf.EnqueueWithMeta(sitebuf.RecordMeta{
										TenantID: t.TenantID,
										SourceID: t.SiteID,
										Priority: sitebuf.PriorityBulk,
									}, raw)
									if bErr != nil {
										log.Printf("sitebuf enqueue %s failed: %v", t.TargetID, bErr)
									}
								}
							}
						}
					}
					return nil
				},
			})
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			_ = pollRunner.ExecuteBatch(ctx, jobs)
		}()
		if diskBuf != nil {
			st := diskBuf.Stats()
			colMetrics.SetSitebufStats(st.TotalBytes, int64(st.Depth), st.EvictedCount)
		}
	}

	runPoll()
	for {
		select {
		case <-ctx.Done():
			log.Printf("collectors shutting down, draining in-flight polls and passive listeners")
			if leaseMgr != nil {
				releaseCtx, releaseCancel := context.WithTimeout(context.Background(), 10*time.Second)
				if err := leaseMgr.GracefulRelease(releaseCtx, func(_ context.Context) error {
					if flowLn != nil {
						_ = flowLn.Close()
					}
					if trapLn != nil {
						_ = trapLn.Close()
					}
					return nil
				}); err != nil {
					log.Printf("lease graceful release warning: %v", err)
				}
				releaseCancel()
			}
			if healthSrv != nil {
				shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
				_ = healthSrv.Shutdown(shutdownCtx)
				shutdownCancel()
			}
			done := make(chan struct{})
			go func() {
				wg.Wait()
				drainerWG.Wait()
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

func applyEnvStr(getenv func(string) string, key string, dst *string) {
	if v := strings.TrimSpace(getenv(key)); v != "" {
		*dst = v
	}
}

func applyEnvInt(getenv func(string) string, key string, dst *int) {
	v := strings.TrimSpace(getenv(key))
	if v == "" {
		return
	}
	if n, err := strconv.Atoi(v); err == nil {
		*dst = n
	}
}

func applyEnvInt64(getenv func(string) string, key string, dst *int64) {
	v := strings.TrimSpace(getenv(key))
	if v == "" {
		return
	}
	if n, err := strconv.ParseInt(v, 10, 64); err == nil {
		*dst = n
	}
}

func applyEnvUint64(getenv func(string) string, key string, dst *uint64) {
	v := strings.TrimSpace(getenv(key))
	if v == "" {
		return
	}
	if n, err := strconv.ParseUint(v, 10, 64); err == nil {
		*dst = n
	}
}

func applyEnvFloat64(getenv func(string) string, key string, dst *float64) {
	v := strings.TrimSpace(getenv(key))
	if v == "" {
		return
	}
	if f, err := strconv.ParseFloat(v, 64); err == nil {
		*dst = f
	}
}

func applyEnvBool(getenv func(string) string, key string, dst *bool) {
	v := strings.TrimSpace(getenv(key))
	if v == "" {
		return
	}
	if b, err := strconv.ParseBool(v); err == nil {
		*dst = b
	}
}

func envOrDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}
