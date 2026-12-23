package wanbench

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestRunContractAndZeroDroppedClears(t *testing.T) {
	cfg := DefaultConfig()
	cfg.Flows = 2000
	cfg.Traps = 200
	cfg.ClearRecoveryPairs = 25
	cfg.Gzip = true
	cfg.SimulateWAN = false

	rep, err := Run(context.Background(), cfg)
	if err != nil {
		t.Fatalf("Run failed: %v", err)
	}
	if rep.Outcome != OutcomePass {
		t.Fatalf("Outcome = %q, want PASS (reason=%q) stats={sent=%d recv=%d enq=%d clear_bypass=%d drop_rl=%d drop_q=%d tdup=%d agg=%d}",
			rep.Outcome, rep.FailureReason, rep.TrapsSent, rep.TrapsReceived, rep.TrapsEnqueued,
			rep.TrapsClearBypassed, rep.TrapsDroppedRateLimit, rep.TrapsDroppedQueue,
			rep.TrapsTransportDupSuppressed, rep.TrapsRepeatedAggregated)
	}
	if rep.EvidenceLabel != EvidenceContractTested {
		t.Fatalf("EvidenceLabel = %q, want %q", rep.EvidenceLabel, EvidenceContractTested)
	}
	if rep.TupleCollapseRatio <= 0 {
		t.Fatalf("TupleCollapseRatio = %f, want > 0", rep.TupleCollapseRatio)
	}
	if rep.EncodingOverheadRatio <= 0 {
		t.Fatalf("EncodingOverheadRatio = %f, want > 0", rep.EncodingOverheadRatio)
	}
	if rep.GzipCompressionRatio <= 1.0 {
		t.Fatalf("GzipCompressionRatio = %f, want > 1.0 with gzip enabled", rep.GzipCompressionRatio)
	}
	if rep.EndToEndRatio <= 1.0 {
		t.Fatalf("EndToEndRatio = %f, want > 1.0", rep.EndToEndRatio)
	}
	if rep.FlowDecodedEvents != int(rep.FlowRecordsOut) {
		t.Fatalf("FlowDecodedEvents = %d, want %d", rep.FlowDecodedEvents, rep.FlowRecordsOut)
	}
	if rep.ClearRecoveryPairsOut != rep.ClearRecoveryPairsIn {
		t.Fatalf("ClearRecoveryPairs mismatch: in=%d out=%d", rep.ClearRecoveryPairsIn, rep.ClearRecoveryPairsOut)
	}
	if rep.BufferStatsAfterFlush.Depth != 0 {
		t.Fatalf("expected empty flow buffer after flush, got depth=%d", rep.BufferStatsAfterFlush.Depth)
	}

	outPath := filepath.Join(t.TempDir(), "wan-bench.json")
	if err := rep.WriteJSON(outPath); err != nil {
		t.Fatalf("WriteJSON failed: %v", err)
	}
	raw, err := os.ReadFile(outPath)
	if err != nil {
		t.Fatalf("ReadFile(%s) failed: %v", outPath, err)
	}
	var parsed Report
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("unmarshal written report failed: %v", err)
	}
	if parsed.FlowsIn != rep.FlowsIn || parsed.ClearRecoveryPairsOut != rep.ClearRecoveryPairsOut {
		t.Fatalf("round-trip mismatch: got flows=%d clears=%d, want flows=%d clears=%d",
			parsed.FlowsIn, parsed.ClearRecoveryPairsOut, rep.FlowsIn, rep.ClearRecoveryPairsOut)
	}
}

func TestRunSimulatedWAN(t *testing.T) {
	cfg := DefaultConfig()
	cfg.Flows = 500
	cfg.Traps = 40
	cfg.ClearRecoveryPairs = 10
	cfg.Gzip = true
	cfg.SimulateWAN = true
	cfg.SimulatedRTT = 2 * time.Millisecond
	cfg.SimulatedLossRate = 0.25
	cfg.SimulatedRetryBase = 1 * time.Millisecond
	cfg.SimulatedMaxAttempt = 20

	rep, err := Run(context.Background(), cfg)
	if err != nil {
		t.Fatalf("Run simulated failed: %v", err)
	}
	if rep.Outcome != OutcomePass {
		t.Fatalf("Outcome = %q, want PASS (reason=%q) stats={sent=%d recv=%d enq=%d clear_bypass=%d drop_rl=%d drop_q=%d tdup=%d agg=%d}",
			rep.Outcome, rep.FailureReason, rep.TrapsSent, rep.TrapsReceived, rep.TrapsEnqueued,
			rep.TrapsClearBypassed, rep.TrapsDroppedRateLimit, rep.TrapsDroppedQueue,
			rep.TrapsTransportDupSuppressed, rep.TrapsRepeatedAggregated)
	}
	if rep.EvidenceLabel != EvidenceSimulated {
		t.Fatalf("EvidenceLabel = %q, want %q", rep.EvidenceLabel, EvidenceSimulated)
	}
	if rep.ClearRecoveryPairsOut != rep.ClearRecoveryPairsIn {
		t.Fatalf("ClearRecoveryPairs mismatch: in=%d out=%d", rep.ClearRecoveryPairsIn, rep.ClearRecoveryPairsOut)
	}
	if rep.ReplayAttempts < uint64(rep.ReplayEnvelopesOK) {
		t.Fatalf("ReplayAttempts=%d < ReplayEnvelopesOK=%d", rep.ReplayAttempts, rep.ReplayEnvelopesOK)
	}
}
