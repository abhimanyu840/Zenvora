package ingest

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestIngestCounters_AtomicSnapshot(t *testing.T) {
	var c IngestCounters
	c.Accepted.Add(10)
	c.Rejected.Add(2)
	c.Duplicated.Add(3)
	c.Delayed.Add(4)
	c.Retried.Add(5)
	c.Quarantined.Add(6)
	c.Replayed.Add(1)

	snap := c.Snapshot()
	if snap.Accepted != 10 || snap.Rejected != 2 || snap.Duplicated != 3 ||
		snap.Delayed != 4 || snap.Retried != 5 || snap.Quarantined != 6 || snap.Replayed != 1 {
		t.Fatalf("unexpected counter snapshot: %+v", snap)
	}

	var nilCounters *IngestCounters
	if got := nilCounters.Snapshot(); got != (IngestCountersSnapshot{}) {
		t.Fatalf("nil counters snapshot = %+v, want zero", got)
	}
}

func TestQuarantineStore_SecretRedaction(t *testing.T) {
	dir := t.TempDir()
	var counters IngestCounters
	store, err := OpenQuarantineStore(QuarantineConfig{
		Dir:             dir,
		MaxPayloadBytes: 4096,
		Counters:        &counters,
	})
	if err != nil {
		t.Fatalf("OpenQuarantineStore: %v", err)
	}
	defer store.Close()

	jsonPayload := []byte(`{
		"tenant_id": "t1",
		"Authorization": "Bearer super-secret-jwt-value",
		"nested": {
			"x-api-token": "tok_live_9999",
			"db_password": "horse-battery-staple",
			"client_secret": "sec_abc123",
			"ok_field": "safe-value",
			"header_copy": "Basic dXNlcjpwYXNz"
		},
		"items": [
			{"SECRET": "arr-secret", "label": "ok"}
		]
	}`)

	rec, err := store.Put(QuarantineRecord{
		TenantID:  "t1",
		SourceID:  "src-1",
		Reason:    "invalid schema with Authorization: Bearer leak-in-reason",
		ErrorCode: "BAD_SCHEMA",
	}, jsonPayload)
	if err != nil {
		t.Fatalf("Put json: %v", err)
	}

	for _, secret := range []string{"super-secret-jwt-value", "tok_live_9999", "horse-battery-staple", "sec_abc123", "dXNlcjpwYXNz", "arr-secret", "leak-in-reason"} {
		if strings.Contains(rec.RedactedPayload, secret) || strings.Contains(rec.Reason, secret) {
			t.Fatalf("secret %q leaked in quarantined record: %+v", secret, rec)
		}
	}
	if !strings.Contains(rec.RedactedPayload, "safe-value") {
		t.Fatalf("expected non-sensitive field preserved, got %s", rec.RedactedPayload)
	}
	if !strings.Contains(rec.RedactedPayload, redactedToken) {
		t.Fatalf("expected %s marker in redacted payload, got %s", redactedToken, rec.RedactedPayload)
	}

	// Verify on-disk file contains zero raw secrets.
	onDisk, err := os.ReadFile(filepath.Join(dir, rec.ID+dlqRecordExt))
	if err != nil {
		t.Fatalf("ReadFile: %v", err)
	}
	for _, secret := range []string{"super-secret-jwt-value", "tok_live_9999", "horse-battery-staple", "sec_abc123", "dXNlcjpwYXNz", "arr-secret", "leak-in-reason"} {
		if strings.Contains(string(onDisk), secret) {
			t.Fatalf("secret %q leaked on disk: %s", secret, string(onDisk))
		}
	}

	// Malformed non-JSON payload is also scrubbed.
	rawMalformed := []byte(`{"authorization": "Bearer malformed-jwt", "token": "raw-tok-123", password=pw-456 secret=sec-789`)
	rec2, err := store.Put(QuarantineRecord{
		TenantID:  "t1",
		Reason:    "unparseable json",
		ErrorCode: "MALFORMED_JSON",
	}, rawMalformed)
	if err != nil {
		t.Fatalf("Put malformed: %v", err)
	}
	for _, secret := range []string{"malformed-jwt", "raw-tok-123", "pw-456", "sec-789"} {
		if strings.Contains(rec2.RedactedPayload, secret) {
			t.Fatalf("secret %q leaked in malformed payload: %s", secret, rec2.RedactedPayload)
		}
	}

	if got := counters.Snapshot().Quarantined; got != 2 {
		t.Fatalf("quarantined counter = %d, want 2", got)
	}
}

func TestQuarantineStore_BoundedCapsAndEviction(t *testing.T) {
	t.Run("MaxRecordsFIFO", func(t *testing.T) {
		dir := t.TempDir()
		var counters IngestCounters
		store, err := OpenQuarantineStore(QuarantineConfig{
			Dir:        dir,
			MaxRecords: 3,
			Counters:   &counters,
		})
		if err != nil {
			t.Fatalf("OpenQuarantineStore: %v", err)
		}
		defer store.Close()

		for i := 0; i < 5; i++ {
			_, err := store.Put(QuarantineRecord{
				TenantID:  "t1",
				SourceID:  "src",
				Reason:    "bad",
				ErrorCode: "E_BAD",
			}, []byte(`{"seq":`+string(rune('0'+i))+`}`))
			if err != nil {
				t.Fatalf("Put %d: %v", i, err)
			}
		}

		stats := store.Stats()
		if stats.Depth != 3 {
			t.Fatalf("depth = %d, want 3", stats.Depth)
		}
		if stats.EvictedCount != 2 {
			t.Fatalf("evicted = %d, want 2", stats.EvictedCount)
		}
		if counters.Snapshot().Quarantined != 5 {
			t.Fatalf("quarantined = %d, want 5", counters.Snapshot().Quarantined)
		}

		recs, err := store.List("t1")
		if err != nil {
			t.Fatalf("List: %v", err)
		}
		if len(recs) != 3 || recs[0].ID != "00000003" || recs[2].ID != "00000005" {
			t.Fatalf("unexpected FIFO records retained: %+v", recs)
		}
	})

	t.Run("MaxBytesFIFOAndOversizeReject", func(t *testing.T) {
		dir := t.TempDir()
		store, err := OpenQuarantineStore(QuarantineConfig{
			Dir:             dir,
			MaxBytes:        600,
			MaxRecords:      100,
			MaxPayloadBytes: 256,
		})
		if err != nil {
			t.Fatalf("OpenQuarantineStore: %v", err)
		}
		defer store.Close()

		payload := []byte(strings.Repeat("a", 200))
		for i := 0; i < 4; i++ {
			if _, err := store.Put(QuarantineRecord{TenantID: "t1", ErrorCode: "E"}, payload); err != nil {
				t.Fatalf("Put %d: %v", i, err)
			}
		}

		stats := store.Stats()
		if stats.TotalBytes > 600 {
			t.Fatalf("totalBytes = %d exceeds cap 600", stats.TotalBytes)
		}
		if stats.EvictedCount == 0 {
			t.Fatalf("expected FIFO evictions under MaxBytes cap")
		}

		// Record whose serialized JSON exceeds MaxBytes is rejected.
		dir2 := t.TempDir()
		tiny, err := OpenQuarantineStore(QuarantineConfig{Dir: dir2, MaxBytes: 100})
		if err != nil {
			t.Fatalf("OpenQuarantineStore tiny: %v", err)
		}
		defer tiny.Close()
		if _, err := tiny.Put(QuarantineRecord{TenantID: "t1", Reason: strings.Repeat("x", 120)}, nil); !errors.Is(err, ErrQuarantineRecordTooLarge) {
			t.Fatalf("got err %v, want ErrQuarantineRecordTooLarge", err)
		}
	})

	t.Run("PayloadTruncation", func(t *testing.T) {
		dir := t.TempDir()
		store, err := OpenQuarantineStore(QuarantineConfig{
			Dir:             dir,
			MaxPayloadBytes: 16,
		})
		if err != nil {
			t.Fatalf("OpenQuarantineStore: %v", err)
		}
		defer store.Close()

		rec, err := store.Put(QuarantineRecord{TenantID: "t1", ErrorCode: "E"}, []byte(strings.Repeat("z", 100)))
		if err != nil {
			t.Fatalf("Put: %v", err)
		}
		if !rec.Truncated {
			t.Fatalf("expected Truncated=true")
		}
		if len(rec.RedactedPayload) != 16 {
			t.Fatalf("len(RedactedPayload) = %d, want 16", len(rec.RedactedPayload))
		}
	})
}

func TestReplayQuarantine_DryRunAndLiveWithAuditAndTenantIsolation(t *testing.T) {
	dir := t.TempDir()
	var counters IngestCounters
	var audits []ReplayAuditEvent
	store, err := OpenQuarantineStore(QuarantineConfig{
		Dir:      dir,
		Counters: &counters,
		OnAudit: func(ev ReplayAuditEvent) {
			audits = append(audits, ev)
		},
	})
	if err != nil {
		t.Fatalf("OpenQuarantineStore: %v", err)
	}
	defer store.Close()

	// Seed two records for t1 and one for t2.
	rec1, err := store.Put(QuarantineRecord{TenantID: "t1", SourceID: "s1", ErrorCode: "E1"}, []byte(`{"m":1}`))
	if err != nil {
		t.Fatalf("Put t1-1: %v", err)
	}
	rec2, err := store.Put(QuarantineRecord{TenantID: "t1", SourceID: "s2", ErrorCode: "E2"}, []byte(`{"m":2}`))
	if err != nil {
		t.Fatalf("Put t1-2: %v", err)
	}
	recT2, err := store.Put(QuarantineRecord{TenantID: "t2", SourceID: "s3", ErrorCode: "E3"}, []byte(`{"m":3}`))
	if err != nil {
		t.Fatalf("Put t2-1: %v", err)
	}

	// Default replay options must have Execute=false (non-destructive dry run).
	opts := DefaultReplayOptions("t1", "ops-alice")
	if opts.Execute {
		t.Fatalf("expected DefaultReplayOptions().Execute == false")
	}

	// Zero-value Execute field must also be non-destructive.
	zeroOpts := ReplayOptions{TenantID: "t1", Actor: "ops-zero"}
	zeroCalled := 0
	zeroReport, err := ReplayQuarantine(context.Background(), store, zeroOpts, func(context.Context, QuarantineRecord) error {
		zeroCalled++
		return nil
	})
	if err != nil {
		t.Fatalf("zero-value ReplayQuarantine: %v", err)
	}
	if !zeroReport.DryRun || zeroReport.Evaluated != 2 || zeroReport.Replayed != 0 || zeroCalled != 0 || store.Stats().Depth != 3 {
		t.Fatalf("zero-value ReplayOptions was not dry-run safe: report=%+v called=%d depth=%d", zeroReport, zeroCalled, store.Stats().Depth)
	}

	called := 0
	dryReport, err := ReplayQuarantine(context.Background(), store, opts, func(context.Context, QuarantineRecord) error {
		called++
		return nil
	})
	if err != nil {
		t.Fatalf("dry-run ReplayQuarantine: %v", err)
	}
	if !dryReport.DryRun || dryReport.Evaluated != 2 || dryReport.Replayed != 0 || dryReport.Failed != 0 || dryReport.Skipped != 0 {
		t.Fatalf("unexpected dry-run report: %+v", dryReport)
	}
	if called != 0 {
		t.Fatalf("dry-run invoked replayFn %d times, want 0", called)
	}
	if dryReport.AuditEvent.Actor != "ops-alice" || dryReport.AuditEvent.TenantID != "t1" || !dryReport.AuditEvent.DryRun || dryReport.AuditEvent.RunID == "" {
		t.Fatalf("unexpected dry-run audit event: %+v", dryReport.AuditEvent)
	}
	if store.Stats().Depth != 3 {
		t.Fatalf("dry-run modified store depth: got %d, want 3", store.Stats().Depth)
	}

	// Tamper with rec2 on disk so its JSON tenant_id claims t2 (cross-tenant spoofing attempt).
	rec2Path := filepath.Join(dir, rec2.ID+dlqRecordExt)
	tampered := rec2
	tampered.TenantID = "t2"
	tamperedBytes, _ := json.Marshal(tampered)
	if err := os.WriteFile(rec2Path, tamperedBytes, 0o600); err != nil {
		t.Fatalf("tamper write: %v", err)
	}

	// Live replay for t1: replays rec1, skips tampered rec2, never touches recT2.
	liveOpts := ReplayOptions{Execute: true, TenantID: "t1", Actor: "ops-bob"}
	var replayed []string
	liveReport, err := ReplayQuarantine(context.Background(), store, liveOpts, func(_ context.Context, r QuarantineRecord) error {
		if r.TenantID != "t1" {
			t.Fatalf("cross-tenant record passed to replayFn: %+v", r)
		}
		replayed = append(replayed, r.ID)
		return nil
	})
	if err != nil {
		t.Fatalf("live ReplayQuarantine: %v", err)
	}
	if liveReport.DryRun || liveReport.Evaluated != 1 || liveReport.Replayed != 1 || liveReport.Skipped != 1 || liveReport.Failed != 0 {
		t.Fatalf("unexpected live report: %+v", liveReport)
	}
	if len(replayed) != 1 || replayed[0] != rec1.ID {
		t.Fatalf("replayed IDs = %v, want [%s]", replayed, rec1.ID)
	}
	if counters.Snapshot().Replayed != 1 {
		t.Fatalf("replayed counter = %d, want 1", counters.Snapshot().Replayed)
	}
	if len(audits) != 3 {
		t.Fatalf("audit callback count = %d, want 3", len(audits))
	}

	// Explicit Execute=true with nil replayFn must fail closed.
	if _, err := ReplayQuarantine(context.Background(), store, ReplayOptions{Execute: true, TenantID: "t1", Actor: "ops-bob"}, nil); !errors.Is(err, ErrQuarantineNilReplayFunc) {
		t.Fatalf("Execute with nil replayFn: got %v, want ErrQuarantineNilReplayFunc", err)
	}

	// Verify tenant t2 record is untouched.
	t2Recs, err := store.List("t2")
	if err != nil {
		t.Fatalf("List t2: %v", err)
	}
	if len(t2Recs) != 1 || t2Recs[0].ID != recT2.ID {
		t.Fatalf("tenant t2 records disturbed: %+v", t2Recs)
	}

	// Empty tenant_id and empty actor fail closed.
	if _, err := store.List(""); !errors.Is(err, ErrQuarantineTenantRequired) {
		t.Fatalf("List empty tenant: got %v, want ErrQuarantineTenantRequired", err)
	}
	if _, err := ReplayQuarantine(context.Background(), store, DefaultReplayOptions("", "alice"), nil); !errors.Is(err, ErrQuarantineTenantRequired) {
		t.Fatalf("Replay empty tenant: got %v, want ErrQuarantineTenantRequired", err)
	}
	if _, err := ReplayQuarantine(context.Background(), store, DefaultReplayOptions("t1", ""), nil); !errors.Is(err, ErrQuarantineActorRequired) {
		t.Fatalf("Replay empty actor: got %v, want ErrQuarantineActorRequired", err)
	}
}

func TestReplayQuarantine_FailureLeavesRecordAndLimitRespected(t *testing.T) {
	dir := t.TempDir()
	var counters IngestCounters
	store, err := OpenQuarantineStore(QuarantineConfig{Dir: dir, Counters: &counters})
	if err != nil {
		t.Fatalf("OpenQuarantineStore: %v", err)
	}
	defer store.Close()

	_, _ = store.Put(QuarantineRecord{TenantID: "t1", ErrorCode: "E"}, []byte(`{"n":1}`))
	_, _ = store.Put(QuarantineRecord{TenantID: "t1", ErrorCode: "E"}, []byte(`{"n":2}`))

	rep, err := ReplayQuarantine(context.Background(), store, ReplayOptions{
		Execute:  true,
		TenantID: "t1",
		Actor:    "ops",
		Limit:    1,
	}, func(context.Context, QuarantineRecord) error {
		return errors.New("downstream unavailable")
	})
	if err != nil {
		t.Fatalf("ReplayQuarantine: %v", err)
	}
	if rep.Evaluated != 1 || rep.Failed != 1 || rep.Replayed != 0 {
		t.Fatalf("unexpected report: %+v", rep)
	}
	if store.Stats().Depth != 2 {
		t.Fatalf("failed replay should retain record, depth = %d", store.Stats().Depth)
	}
	if counters.Snapshot().Replayed != 0 {
		t.Fatalf("replayed counter = %d, want 0", counters.Snapshot().Replayed)
	}
}

func TestReplayQuarantine_MalformedRecordAndSecretRedaction(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenQuarantineStore(QuarantineConfig{Dir: dir})
	if err != nil {
		t.Fatalf("OpenQuarantineStore: %v", err)
	}
	defer store.Close()

	const secretVal = "super-secret-token-xyz-999"
	rec, err := store.Put(
		QuarantineRecord{
			TenantID:  "t1",
			SourceID:  "s1",
			Reason:    "auth failed Authorization: Bearer " + secretVal,
			ErrorCode: "AUTH_ERR",
		},
		[]byte(`{"authorization":"Bearer `+secretVal+`","api_token":"`+secretVal+`","password":"`+secretVal+`"}`),
	)
	if err != nil {
		t.Fatalf("Put: %v", err)
	}
	if strings.Contains(rec.Reason, secretVal) || strings.Contains(rec.RedactedPayload, secretVal) {
		t.Fatalf("secret leaked into persisted QuarantineRecord: %+v", rec)
	}

	// Write a malformed JSON file matching a valid DLQ sequence for t1.
	corruptPath := filepath.Join(dir, rec.ID+dlqRecordExt)
	if err := os.WriteFile(corruptPath, []byte(`{corrupt-json`), 0o600); err != nil {
		t.Fatalf("write corrupt file: %v", err)
	}
	rep, err := ReplayQuarantine(context.Background(), store, ReplayOptions{Execute: true, TenantID: "t1", Actor: "ops"}, func(context.Context, QuarantineRecord) error {
		t.Fatalf("replayFn must not be invoked on malformed record")
		return nil
	})
	if err != nil {
		t.Fatalf("ReplayQuarantine malformed: %v", err)
	}
	if rep.Skipped != 1 || rep.Replayed != 0 || rep.Failed != 0 {
		t.Fatalf("unexpected report for malformed record: %+v", rep)
	}
}
