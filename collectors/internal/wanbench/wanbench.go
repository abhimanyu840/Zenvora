package wanbench

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/netflow"
	"github.com/abhimanyu840/Zenvora/collectors/internal/sitebuf"
	"github.com/abhimanyu840/Zenvora/collectors/internal/snmptrap"
	"github.com/abhimanyu840/Zenvora/collectors/internal/universalpack"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/gosnmp/gosnmp"
	"google.golang.org/protobuf/proto"
)

const (
	// DefaultFlows is the pinned NetFlow corpus size for Phase 57 WAN proofs.
	DefaultFlows = 100000
	// DefaultTraps is the pinned SNMP trap corpus size for Phase 57 WAN proofs.
	DefaultTraps = 10000
	// DefaultClearRecoveryPairs is the pinned paired down/clear trap count.
	DefaultClearRecoveryPairs = 1000
	// DefaultSeed is the pinned deterministic PRNG seed.
	DefaultSeed int64 = 20261224
	// DefaultSitebufMaxBytes caps the temporary on-disk sitebuf size (64 MiB).
	DefaultSitebufMaxBytes int64 = 64 << 20
	// DefaultSimulatedRTT is the default in-process WAN round-trip time.
	DefaultSimulatedRTT = 50 * time.Millisecond
	// DefaultSimulatedLossPct is the default in-process WAN packet/batch drop rate.
	DefaultSimulatedLossPct = 0.05

	maxBenchFlows = 1_000_000
	maxBenchTraps = 500_000

	EvidenceContractTested = "CONTRACT_TESTED"
	EvidenceSimulated      = "SIMULATED"
	OutcomePass            = "PASS"
	OutcomeFail            = "FAIL"

	benchTenantID = "bench-tenant"
	benchSiteID   = "bench-site-01"
	trapDownOID   = "1.3.6.1.4.1.9999.1.1"
	trapClearOID  = "1.3.6.1.4.1.9999.1.2"
)

// Config configures a deterministic WAN efficiency benchmark run.
type Config struct {
	Flows               int
	Traps               int
	ClearRecoveryPairs  int
	Seed                int64
	Gzip                bool
	SimulateWAN         bool
	SimulatedRTT        time.Duration
	SimulatedLossRate   float64
	SitebufMaxBytes     int64
	MaxActiveFlows      int
	MaxChunkBytes       int
	SimulatedRetryBase  time.Duration
	SimulatedMaxAttempt int
}

// DefaultConfig returns the pinned Phase 57 benchmark configuration.
func DefaultConfig() Config {
	return Config{
		Flows:               DefaultFlows,
		Traps:               DefaultTraps,
		ClearRecoveryPairs:  DefaultClearRecoveryPairs,
		Seed:                DefaultSeed,
		Gzip:                true,
		SimulateWAN:         false,
		SimulatedRTT:        DefaultSimulatedRTT,
		SimulatedLossRate:   DefaultSimulatedLossPct,
		SitebufMaxBytes:     DefaultSitebufMaxBytes,
		MaxActiveFlows:      netflow.DefaultMaxActiveFlows,
		MaxChunkBytes:       netflow.DefaultFlowChunkBytes,
		SimulatedRetryBase:  5 * time.Millisecond,
		SimulatedMaxAttempt: 10,
	}
}

// BufferStatsSnapshot is the JSON-serializable snapshot of sitebuf.BufferStats.
type BufferStatsSnapshot struct {
	Depth              int              `json:"depth"`
	TotalBytes         int64            `json:"total_bytes"`
	OldestRecordAgeMs  float64          `json:"oldest_record_age_ms"`
	ReplayRate         float64          `json:"replay_rate"`
	DroppedRecords     uint64           `json:"dropped_records"`
	EvictedCount       uint64           `json:"evicted_count"`
	GlobalFullNoVictim uint64           `json:"global_full_no_victim"`
	CorruptRecords     uint64           `json:"corrupt_records"`
	Backpressured      bool             `json:"backpressured"`
	TenantBytes        map[string]int64 `json:"tenant_bytes,omitempty"`
	SourceBytes        map[string]int64 `json:"source_bytes,omitempty"`
}

// Report contains the complete secret-free WAN efficiency proof metrics.
type Report struct {
	SchemaVersion string `json:"schema_version"`
	GeneratedAt   string `json:"generated_at"`
	EvidenceLabel string `json:"evidence_label"`
	Outcome       string `json:"outcome"`
	FailureReason string `json:"failure_reason,omitempty"`

	// Corpus parameters
	Seed        int64 `json:"seed"`
	FlowsIn     int   `json:"flows_in"`
	TrapsIn     int   `json:"traps_in"`
	GzipEnabled bool  `json:"gzip_enabled"`
	SimulateWAN bool  `json:"simulate_wan"`

	// NetFlow / flowagg counters
	FlowRecordsIn          uint64 `json:"flow_records_in"`
	FlowRecordsOut         uint64 `json:"flow_records_out"`
	FlowOverflowed         uint64 `json:"flow_overflowed"`
	FlowCollapsedPorts     uint64 `json:"flow_collapsed_ports"`
	FlowEnvelopes          int    `json:"flow_envelopes"`
	FlowDecodedEvents      int    `json:"flow_decoded_events"`
	MaxAggregationDelayMs  float64 `json:"max_aggregation_delay_ms"`

	// Byte sizes (NetFlow path)
	RawJSONBytes            int64 `json:"raw_json_bytes"`
	FlowaggHeuristicBytesIn uint64 `json:"flowagg_heuristic_bytes_in"`
	FlowaggHeuristicBytesOut uint64 `json:"flowagg_heuristic_bytes_out"`
	ProtobufBytes           int64 `json:"protobuf_bytes"`
	SitebufFlowBytes        int64 `json:"sitebuf_flow_bytes"`

	// 3 decomposed ratios + end-to-end ratio
	TupleCollapseRatio    float64 `json:"tuple_collapse_ratio"`
	EncodingOverheadRatio float64 `json:"encoding_overhead_ratio"`
	GzipCompressionRatio  float64 `json:"gzip_compression_ratio"`
	EndToEndRatio         float64 `json:"end_to_end_ratio"`

	// SNMP trap / clear-recovery counters
	TrapsSent                     int    `json:"traps_sent"`
	TrapsReceived                 uint64 `json:"traps_received"`
	TrapsEnqueued                 uint64 `json:"traps_enqueued"`
	TrapsDroppedRateLimit         uint64 `json:"traps_dropped_rate_limit"`
	TrapsDroppedQueue             uint64 `json:"traps_dropped_queue"`
	TrapsTransportDupSuppressed   uint64 `json:"traps_transport_dup_suppressed"`
	TrapsRepeatedAggregated       uint64 `json:"traps_repeated_aggregated"`
	TrapsClearBypassed            uint64 `json:"traps_clear_bypassed"`
	ClearRecoveryPairsIn          int    `json:"clear_recovery_pairs_in"`
	ClearRecoveryPairsOut         int    `json:"clear_recovery_pairs_out"`
	SitebufTrapBytes              int64  `json:"sitebuf_trap_bytes"`
	TrapDecodedEvents             int    `json:"trap_decoded_events"`

	// WAN simulation / replay stats
	SimulatedRTTMs     float64 `json:"simulated_rtt_ms"`
	SimulatedLossPct   float64 `json:"simulated_loss_pct"`
	ReplayAttempts     uint64  `json:"replay_attempts"`
	ReplayInjectedLoss uint64  `json:"replay_injected_loss"`
	ReplayRetries      uint64  `json:"replay_retries"`
	ReplayEnvelopesOK  int     `json:"replay_envelopes_ok"`
	ReplayElapsedMs    float64 `json:"replay_elapsed_ms"`

	// sitebuf stats captured immediately after spooling (before Flush)
	BufferStats BufferStatsSnapshot `json:"buffer_stats"`
	// sitebuf stats captured after Flush completes
	BufferStatsAfterFlush BufferStatsSnapshot `json:"buffer_stats_after_flush"`

	// Notes on scope
	NetemStatus string `json:"netem_status"`
}

// Run executes the deterministic end-to-end WAN efficiency benchmark using the
// production netflow -> flowagg -> netflow.FlowBatchToEnvelope -> proto.Marshal
// -> sitebuf -> FlushWithRetry -> proto.Unmarshal path, plus SNMP trap
// clear/recovery preservation verification.
func Run(ctx context.Context, cfg Config) (*Report, error) {
	if cfg.Flows <= 0 {
		return nil, errors.New("wanbench: flows must be > 0")
	}
	if cfg.Flows > maxBenchFlows {
		return nil, fmt.Errorf("wanbench: flows must be <= %d, got %d", maxBenchFlows, cfg.Flows)
	}
	if cfg.Traps < 0 {
		return nil, errors.New("wanbench: traps must be >= 0")
	}
	if cfg.Traps > maxBenchTraps {
		return nil, fmt.Errorf("wanbench: traps must be <= %d, got %d", maxBenchTraps, cfg.Traps)
	}
	if cfg.ClearRecoveryPairs < 0 {
		return nil, errors.New("wanbench: clear_recovery_pairs must be >= 0")
	}
	if cfg.ClearRecoveryPairs*2 > cfg.Traps {
		cfg.ClearRecoveryPairs = cfg.Traps / 2
	}
	if cfg.SitebufMaxBytes <= 0 {
		cfg.SitebufMaxBytes = DefaultSitebufMaxBytes
	}
	if cfg.MaxActiveFlows <= 0 {
		cfg.MaxActiveFlows = netflow.DefaultMaxActiveFlows
	}
	if cfg.MaxChunkBytes <= 0 {
		cfg.MaxChunkBytes = netflow.DefaultFlowChunkBytes
	}
	if cfg.SimulatedRTT < 0 {
		cfg.SimulatedRTT = 0
	}
	if cfg.SimulatedLossRate < 0 {
		cfg.SimulatedLossRate = 0
	}
	if cfg.SimulatedLossRate > 0.5 {
		cfg.SimulatedLossRate = 0.5
	}
	if cfg.SimulatedRetryBase <= 0 {
		cfg.SimulatedRetryBase = 5 * time.Millisecond
	}
	if cfg.SimulatedMaxAttempt <= 0 {
		cfg.SimulatedMaxAttempt = 10
	}

	evidence := EvidenceContractTested
	if cfg.SimulateWAN {
		evidence = EvidenceSimulated
	}

	rep := &Report{
		SchemaVersion:        "v1",
		GeneratedAt:          time.Now().UTC().Format(time.RFC3339),
		EvidenceLabel:        evidence,
		Outcome:              OutcomePass,
		Seed:                 cfg.Seed,
		FlowsIn:              cfg.Flows,
		TrapsIn:              cfg.Traps,
		GzipEnabled:          cfg.Gzip,
		SimulateWAN:          cfg.SimulateWAN,
		ClearRecoveryPairsIn: cfg.ClearRecoveryPairs,
		NetemStatus:          "DEFERRED_TO_REAL_SERVER_VALIDATION",
	}
	if cfg.SimulateWAN {
		rep.SimulatedRTTMs = float64(cfg.SimulatedRTT) / float64(time.Millisecond)
		rep.SimulatedLossPct = cfg.SimulatedLossRate * 100.0
	}

	// 1. Open bounded temporary sitebuf (cleaned up unconditionally).
	tmpDir, err := os.MkdirTemp("", "zenvora-wanbench-*")
	if err != nil {
		return nil, fmt.Errorf("wanbench: create temp dir: %w", err)
	}
	defer func() {
		_ = os.RemoveAll(tmpDir)
	}()

	flowBufDir := filepath.Join(tmpDir, "flowbuf")
	flowBuf, err := sitebuf.Open(sitebuf.Config{
		Dir:          flowBufDir,
		MaxBytes:     cfg.SitebufMaxBytes,
		MaxItemBytes: sitebuf.DefaultMaxItemBytes,
		EnableGzip:   cfg.Gzip,
	})
	if err != nil {
		return nil, fmt.Errorf("wanbench: open flow sitebuf: %w", err)
	}
	defer func() { _ = flowBuf.Close() }()

	// 2. Generate deterministic NetFlow corpus.
	rng := rand.New(rand.NewPCG(uint64(cfg.Seed), uint64(cfg.Seed)^0x9e3779b97f4a7c15))
	baseTime := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	records := generateFlowCorpus(rng, cfg.Flows, baseTime)

	rawJSON, err := json.Marshal(records)
	if err != nil {
		return nil, fmt.Errorf("wanbench: marshal raw flow JSON: %w", err)
	}
	rep.RawJSONBytes = int64(len(rawJSON))

	// 3. Aggregate through production netflow.Aggregator.
	agg := netflow.NewAggregator(netflow.AggregatorConfig{
		MaxActiveFlows:         cfg.MaxActiveFlows,
		FlushInterval:          netflow.DefaultFlushInterval,
		CollapseEphemeralPorts: true,
		RawMode:                netflow.RawModeNone,
	})
	aggStart := time.Now()
	for _, rec := range records {
		agg.Add(rec)
	}
	flushed := agg.Flush()
	aggElapsed := time.Since(aggStart)
	rep.MaxAggregationDelayMs = float64(aggElapsed.Microseconds()) / 1000.0

	aggStats := agg.Stats()
	rep.FlowRecordsIn = aggStats.RecordsIn.Load()
	rep.FlowRecordsOut = aggStats.RecordsOut.Load()
	rep.FlowOverflowed = aggStats.Overflowed.Load()
	rep.FlowCollapsedPorts = aggStats.CollapsedPorts.Load()
	rep.FlowaggHeuristicBytesIn = aggStats.RawBytesIn.Load()
	rep.FlowaggHeuristicBytesOut = aggStats.AggregatedBytesOut.Load()

	// 4. Encode via shared production netflow.FlowBatchToEnvelope -> proto.Marshal -> sitebuf.
	envs, err := netflow.FlowBatchToEnvelope(benchTenantID, benchSiteID, flushed, cfg.MaxChunkBytes)
	if err != nil {
		return nil, fmt.Errorf("wanbench: FlowBatchToEnvelope: %w", err)
	}
	rep.FlowEnvelopes = len(envs)

	var protoBytes int64
	for _, env := range envs {
		raw, mErr := proto.Marshal(env)
		if mErr != nil {
			return nil, fmt.Errorf("wanbench: marshal flow envelope: %w", mErr)
		}
		protoBytes += int64(len(raw))
		if err := flowBuf.EnqueueWithMeta(sitebuf.RecordMeta{
			TenantID: benchTenantID,
			SourceID: benchSiteID,
			Priority: sitebuf.PriorityBulk,
		}, raw); err != nil {
			return nil, fmt.Errorf("wanbench: enqueue flow envelope: %w", err)
		}
	}
	rep.ProtobufBytes = protoBytes

	preStats := flowBuf.Stats()
	rep.SitebufFlowBytes = preStats.TotalBytes
	rep.BufferStats = snapshotStats(preStats)

	// 5. Compute the 3 decomposed ratios + end-to-end ratio.
	if rep.FlowRecordsOut > 0 {
		rep.TupleCollapseRatio = float64(rep.FlowRecordsIn) / float64(rep.FlowRecordsOut)
	}
	if rep.FlowaggHeuristicBytesOut > 0 {
		rep.EncodingOverheadRatio = float64(rep.ProtobufBytes) / float64(rep.FlowaggHeuristicBytesOut)
	}
	if rep.SitebufFlowBytes > 0 {
		rep.GzipCompressionRatio = float64(rep.ProtobufBytes) / float64(rep.SitebufFlowBytes)
		rep.EndToEndRatio = float64(rep.RawJSONBytes) / float64(rep.SitebufFlowBytes)
	}

	// 6. Replay flow sitebuf through FlushWithRetry (with optional in-process WAN impairment).
	wanRNG := rand.New(rand.NewPCG(uint64(cfg.Seed)^0x57414e, 0x123456789abcdef))
	var (
		flowDecoded int
		attempts    uint64
		injected    uint64
		retries     uint64
		seenAttempt bool
	)
	replayStart := time.Now()
	sendFn := func(sendCtx context.Context, payload []byte) error {
		attempts++
		if cfg.SimulateWAN {
			if seenAttempt {
				retries++
			}
			if cfg.SimulatedRTT > 0 {
				t := time.NewTimer(cfg.SimulatedRTT)
				select {
				case <-sendCtx.Done():
					t.Stop()
					return sendCtx.Err()
				case <-t.C:
				}
			}
			if cfg.SimulatedLossRate > 0 && wanRNG.Float64() < cfg.SimulatedLossRate {
				injected++
				seenAttempt = true
				return errors.New("wanbench: simulated WAN packet loss")
			}
			seenAttempt = false
		}

		var env ingestv1.Envelope
		if err := proto.Unmarshal(payload, &env); err != nil {
			return fmt.Errorf("wanbench: proto.Unmarshal flow envelope: %w", err)
		}
		if env.TenantId != benchTenantID || env.CollectionMethod != "netflow" {
			return fmt.Errorf("wanbench: unexpected flow envelope header tenant=%q method=%q", env.TenantId, env.CollectionMethod)
		}
		evBatch := env.GetEvents()
		if evBatch == nil {
			return errors.New("wanbench: flow envelope missing EventBatch")
		}
		flowDecoded += len(evBatch.Events)
		return nil
	}

	retryCfg := sitebuf.RetryConfig{
		BaseBackoff: cfg.SimulatedRetryBase,
		MaxBackoff:  cfg.SimulatedRetryBase * 8,
		MaxAttempts: cfg.SimulatedMaxAttempt,
	}
	sent, err := flowBuf.FlushWithRetry(ctx, sendFn, retryCfg)
	if err != nil {
		rep.Outcome = OutcomeFail
		rep.FailureReason = fmt.Sprintf("flow replay failed: %v", err)
		return rep, fmt.Errorf("wanbench: flow FlushWithRetry: %w", err)
	}
	rep.ReplayElapsedMs = float64(time.Since(replayStart).Microseconds()) / 1000.0
	rep.ReplayAttempts = attempts
	rep.ReplayInjectedLoss = injected
	rep.ReplayRetries = retries
	rep.ReplayEnvelopesOK = sent
	rep.FlowDecodedEvents = flowDecoded
	rep.BufferStatsAfterFlush = snapshotStats(flowBuf.Stats())

	if flowDecoded != len(flushed) {
		rep.Outcome = OutcomeFail
		rep.FailureReason = fmt.Sprintf("flow decode mismatch: decoded=%d expected=%d", flowDecoded, len(flushed))
		return rep, nil
	}

	// 7. Run SNMP trap corpus including paired clear/recovery transitions.
	if cfg.Traps > 0 {
		trapBufDir := filepath.Join(tmpDir, "trapbuf")
		if err := runTrapBenchmark(ctx, cfg, trapBufDir, rep); err != nil {
			rep.Outcome = OutcomeFail
			rep.FailureReason = fmt.Sprintf("trap benchmark failed: %v", err)
			return rep, err
		}
		if rep.ClearRecoveryPairsOut != rep.ClearRecoveryPairsIn {
			rep.Outcome = OutcomeFail
			rep.FailureReason = fmt.Sprintf("clear/recovery drop detected: in=%d out=%d", rep.ClearRecoveryPairsIn, rep.ClearRecoveryPairsOut)
		}
	}

	return rep, nil
}

func runTrapBenchmark(ctx context.Context, cfg Config, trapBufDir string, rep *Report) error {
	trapBuf, err := sitebuf.Open(sitebuf.Config{
		Dir:          trapBufDir,
		MaxBytes:     cfg.SitebufMaxBytes,
		MaxItemBytes: sitebuf.DefaultMaxItemBytes,
		EnableGzip:   cfg.Gzip,
	})
	if err != nil {
		return fmt.Errorf("open trap sitebuf: %w", err)
	}
	defer func() { _ = trapBuf.Close() }()

	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		return fmt.Errorf("allocate free UDP port: %w", err)
	}
	addr := pc.LocalAddr().String()
	_ = pc.Close()

	var (
		mu       sync.Mutex
		clearOut int
	)

	ln, err := snmptrap.NewListener(snmptrap.Config{
		Addr:               addr,
		TenantID:           benchTenantID,
		SiteID:             benchSiteID,
		PerSourceRPS:       50000,
		PerSourceBurst:     50000,
		QueueDepth:         cfg.Traps + 2048,
		DedupWindow:        60 * time.Second,
		TransportDupWindow: 2 * time.Second,
		DedupFlushInterval: 60 * time.Second,
		MaxDedupEntries:    20000,
		Mappings: []universalpack.TrapMapping{
			{
				TrapOID:   trapDownOID,
				EventType: "link_down",
				Severity:  "critical",
				ClearOID:  trapClearOID,
			},
		},
		Buffer: trapBuf,
		OnEnvelope: func(env *ingestv1.Envelope) {
			if env == nil || env.GetEvents() == nil {
				return
			}
			for _, ev := range env.GetEvents().Events {
				if ev.Severity == "cleared" && ev.Attributes["trap_oid"] == trapClearOID {
					mu.Lock()
					clearOut++
					mu.Unlock()
				}
			}
		},
	})
	if err != nil {
		return fmt.Errorf("create snmptrap listener: %w", err)
	}

	lnCtx, lnCancel := context.WithCancel(ctx)
	lnDone := make(chan error, 1)
	go func() {
		lnDone <- ln.Start(lnCtx)
	}()
	// Wait briefly for UDP socket bind.
	time.Sleep(50 * time.Millisecond)

	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		lnCancel()
		<-lnDone
		return err
	}
	port, err := net.LookupPort("udp", portStr)
	if err != nil {
		lnCancel()
		<-lnDone
		return err
	}

	client := &gosnmp.GoSNMP{
		Target:    host,
		Port:      uint16(port),
		Community: "public",
		Version:   gosnmp.Version2c,
		Timeout:   2 * time.Second,
	}
	if err := client.Connect(); err != nil {
		lnCancel()
		<-lnDone
		return fmt.Errorf("connect snmp client: %w", err)
	}
	defer func() { _ = client.Conn.Close() }()

	sendTrap := func(trapOID string, ifIndex int) error {
		trap := gosnmp.SnmpTrap{
			Variables: []gosnmp.SnmpPDU{
				{
					Name:  ".1.3.6.1.6.3.1.1.4.1.0",
					Type:  gosnmp.ObjectIdentifier,
					Value: trapOID,
				},
				{
					Name:  ".1.3.6.1.2.1.2.2.1.1.1",
					Type:  gosnmp.Integer,
					Value: ifIndex,
				},
			},
		}
		_, sErr := client.SendTrap(trap)
		return sErr
	}

	sent := 0
	// Send paired down + clear/recovery transitions first.
	for i := 0; i < cfg.ClearRecoveryPairs; i++ {
		if err := sendTrap(trapDownOID, i+1); err != nil {
			lnCancel()
			<-lnDone
			return fmt.Errorf("send down trap %d: %w", i, err)
		}
		sent++
		if err := sendTrap(trapClearOID, i+1); err != nil {
			lnCancel()
			<-lnDone
			return fmt.Errorf("send clear trap %d: %w", i, err)
		}
		sent++
		// Pace slightly every 100 pairs so Windows loopback UDP buffer does not drop packets.
		if (i+1)%100 == 0 {
			time.Sleep(5 * time.Millisecond)
		}
	}

	// Fill remaining traps with repeated link_down alerts across 20 interfaces to test aggregation.
	remaining := cfg.Traps - sent
	for i := 0; i < remaining; i++ {
		if err := sendTrap(trapDownOID, 10000+(i%20)); err != nil {
			lnCancel()
			<-lnDone
			return fmt.Errorf("send storm trap %d: %w", i, err)
		}
		sent++
		if (i+1)%200 == 0 {
			time.Sleep(5 * time.Millisecond)
		}
	}

	// Allow kernel UDP delivery to drain into listener queue before closing.
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if int(ln.Stats().Received.Load()) >= sent {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	// Close listener FIRST so worker drains l.queue completely before ctx cancels.
	_ = ln.Close()
	lnCancel()
	<-lnDone

	st := ln.Stats()
	rep.TrapsSent = sent
	rep.TrapsReceived = st.Received.Load()
	rep.TrapsEnqueued = st.Enqueued.Load()
	rep.TrapsDroppedRateLimit = st.DroppedRateLimit.Load()
	rep.TrapsDroppedQueue = st.DroppedQueue.Load()
	rep.TrapsTransportDupSuppressed = st.TransportDuplicatesSuppressed.Load()
	rep.TrapsRepeatedAggregated = st.RepeatedOccurrencesAggregated.Load()
	rep.TrapsClearBypassed = st.ClearBypassed.Load()

	// Record sitebuf size for traps before draining.
	trapStats := trapBuf.Stats()
	rep.SitebufTrapBytes = trapStats.TotalBytes

	// Decode every spooled trap envelope and count verified clear/recovery transitions.
	var decodedClear int
	var decodedEvents int
	_, err = trapBuf.Flush(ctx, func(_ context.Context, payload []byte) error {
		var env ingestv1.Envelope
		if err := proto.Unmarshal(payload, &env); err != nil {
			return fmt.Errorf("proto.Unmarshal trap envelope: %w", err)
		}
		if env.GetEvents() == nil {
			return errors.New("trap envelope missing EventBatch")
		}
		for _, ev := range env.GetEvents().Events {
			decodedEvents++
			if ev.Severity == "cleared" && ev.Attributes["trap_oid"] == trapClearOID {
				decodedClear++
			}
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("flush trap sitebuf: %w", err)
	}
	mu.Lock()
	liveClearOut := clearOut
	mu.Unlock()
	if liveClearOut != decodedClear {
		return fmt.Errorf("clear/recovery mismatch between live callback (%d) and sitebuf replay (%d)", liveClearOut, decodedClear)
	}

	rep.TrapDecodedEvents = decodedEvents
	rep.ClearRecoveryPairsOut = decodedClear
	return nil
}

func generateFlowCorpus(rng *rand.Rand, count int, baseTime time.Time) []netflow.FlowRecord {
	records := make([]netflow.FlowRecord, count)
	exporters := []string{"10.0.0.1", "10.0.0.2", "10.0.0.3", "10.0.0.4"}
	srcIPs := make([]string, 250)
	dstIPs := make([]string, 50)
	for i := range srcIPs {
		srcIPs[i] = fmt.Sprintf("10.1.%d.%d", i/250, (i%250)+1)
	}
	for i := range dstIPs {
		dstIPs[i] = fmt.Sprintf("10.2.0.%d", i+1)
	}
	servicePorts := []uint16{80, 443, 53, 8080, 5432, 9090, 22, 161}

	for i := 0; i < count; i++ {
		srcIdx := rng.IntN(len(srcIPs))
		dstIdx := rng.IntN(len(dstIPs))
		// Repeat a skewed working set of ephemeral/service tuples to reflect realistic WAN flow aggregation.
		var srcPort uint16
		if rng.IntN(10) < 7 {
			srcPort = 40000 + uint16(rng.IntN(16))
		} else {
			srcPort = 32768 + uint16(rng.IntN(20000))
		}
		dstPort := servicePorts[rng.IntN(len(servicePorts))]
		protoNum := uint8(6)
		if dstPort == 53 || dstPort == 161 {
			protoNum = 17
		}
		ts := baseTime.Add(time.Duration(rng.IntN(10)) * time.Second)
		pkts := uint64(1 + rng.IntN(500))
		bytesVal := pkts * uint64(64+rng.IntN(1400))

		records[i] = netflow.FlowRecord{
			TenantID:        benchTenantID,
			SiteID:          benchSiteID,
			ExporterIP:      exporters[i%len(exporters)],
			ProtocolVersion: "netflow_v9",
			SrcIP:           srcIPs[srcIdx],
			DstIP:           dstIPs[dstIdx],
			SrcPort:         srcPort,
			DstPort:         dstPort,
			Protocol:        protoNum,
			Packets:         pkts,
			Bytes:           bytesVal,
			TCPFlags:        0x18,
			SamplingRate:    1,
			FirstSwitched:   ts,
			LastSwitched:    ts,
			Timestamp:       ts,
		}
	}
	return records
}

func snapshotStats(s sitebuf.BufferStats) BufferStatsSnapshot {
	return BufferStatsSnapshot{
		Depth:              s.Depth,
		TotalBytes:         s.TotalBytes,
		OldestRecordAgeMs:  float64(s.OldestRecordAge.Microseconds()) / 1000.0,
		ReplayRate:         s.ReplayRate,
		DroppedRecords:     s.DroppedRecords,
		EvictedCount:       s.EvictedCount,
		GlobalFullNoVictim: s.GlobalFullNoVictim,
		CorruptRecords:     s.CorruptRecords,
		Backpressured:      s.Backpressured,
		TenantBytes:        s.TenantBytes,
		SourceBytes:        s.SourceBytes,
	}
}

// WriteJSON writes the report to path with indented formatting (creating parent dirs).
func (r *Report) WriteJSON(path string) error {
	if strings.TrimSpace(path) == "" {
		return errors.New("wanbench: empty json output path")
	}
	if dir := filepath.Dir(path); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o750); err != nil {
			return fmt.Errorf("wanbench: mkdir %s: %w", dir, err)
		}
	}
	data, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		return fmt.Errorf("wanbench: marshal report: %w", err)
	}
	data = append(data, '\n')
	if err := os.WriteFile(path, data, 0o600); err != nil {
		return fmt.Errorf("wanbench: write %s: %w", path, err)
	}
	return nil
}
