package ingest

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

const (
	// DefaultQuarantineMaxBytes is the default total disk budget for quarantined records (16 MiB).
	DefaultQuarantineMaxBytes int64 = 16 << 20
	// DefaultQuarantineMaxRecords is the default maximum number of quarantined records.
	DefaultQuarantineMaxRecords = 10_000
	// DefaultQuarantineMaxPayloadBytes caps persisted redacted payloads per record (64 KiB).
	DefaultQuarantineMaxPayloadBytes = 64 << 10

	dlqRecordExt  = ".dlq.json"
	dlqTempPrefix = ".tmp-"
	redactedToken = "[REDACTED]"
)

var (
	// ErrQuarantineInvalidDir is returned when QuarantineConfig.Dir is empty.
	ErrQuarantineInvalidDir = errors.New("dlq: quarantine directory must not be empty")
	// ErrQuarantineClosed is returned on operations after Close.
	ErrQuarantineClosed = errors.New("dlq: quarantine store is closed")
	// ErrQuarantineRecordTooLarge is returned when a single record exceeds MaxBytes.
	ErrQuarantineRecordTooLarge = errors.New("dlq: record exceeds max quarantine bytes")
	// ErrQuarantineInvalidID is returned when an ID is malformed or unsafe.
	ErrQuarantineInvalidID = errors.New("dlq: invalid quarantine record id")
	// ErrQuarantineTenantRequired is returned when tenant_id is missing or blank.
	ErrQuarantineTenantRequired = errors.New("dlq: authenticated tenant_id is required")
	// ErrQuarantineActorRequired is returned when replay Actor is missing or blank.
	ErrQuarantineActorRequired = errors.New("dlq: replay actor is required")
	// ErrQuarantineNilStore is returned when ReplayQuarantine receives a nil store.
	ErrQuarantineNilStore = errors.New("dlq: quarantine store must not be nil")
	// ErrQuarantineNilReplayFunc is returned when live replay has a nil callback.
	ErrQuarantineNilReplayFunc = errors.New("dlq: replay function must not be nil when Execute is true")

	sensitiveKeyTerms = []string{"authorization", "token", "password", "secret"}

	bearerBasicRe = regexp.MustCompile(`(?i)\b(bearer|basic)\s+[^\s"',;&\}\]]+`)
	kvSecretRe    = regexp.MustCompile(`(?i)("?[a-z0-9_.-]*(?:authorization|token|password|secret)[a-z0-9_.-]*"?\s*[:=]\s*)("[^"]*"|[^\s,;&\}]+)`)
)

// IngestCounters tracks ingestion outcome counters atomically.
type IngestCounters struct {
	Accepted    atomic.Uint64
	Rejected    atomic.Uint64
	Duplicated  atomic.Uint64
	Delayed     atomic.Uint64
	Retried     atomic.Uint64
	Quarantined atomic.Uint64
	Replayed    atomic.Uint64
}

// IngestCountersSnapshot is an immutable point-in-time view of IngestCounters.
type IngestCountersSnapshot struct {
	Accepted    uint64 `json:"accepted"`
	Rejected    uint64 `json:"rejected"`
	Duplicated  uint64 `json:"duplicated"`
	Delayed     uint64 `json:"delayed"`
	Retried     uint64 `json:"retried"`
	Quarantined uint64 `json:"quarantined"`
	Replayed    uint64 `json:"replayed"`
}

// Snapshot returns a consistent atomic snapshot of all outcome counters.
func (c *IngestCounters) Snapshot() IngestCountersSnapshot {
	if c == nil {
		return IngestCountersSnapshot{}
	}
	return IngestCountersSnapshot{
		Accepted:    c.Accepted.Load(),
		Rejected:    c.Rejected.Load(),
		Duplicated:  c.Duplicated.Load(),
		Delayed:     c.Delayed.Load(),
		Retried:     c.Retried.Load(),
		Quarantined: c.Quarantined.Load(),
		Replayed:    c.Replayed.Load(),
	}
}

// QuarantineConfig configures a bounded on-disk DLQ / quarantine store.
type QuarantineConfig struct {
	Dir             string
	MaxBytes        int64
	MaxRecords      int
	MaxPayloadBytes int
	Counters        *IngestCounters
	OnAudit         func(ReplayAuditEvent)
}

// QuarantineRecord represents a single quarantined ingestion payload persisted
// with secrets redacted and size hard-capped.
type QuarantineRecord struct {
	ID              string    `json:"id"`
	TenantID        string    `json:"tenant_id"`
	SourceID        string    `json:"source_id,omitempty"`
	Reason          string    `json:"reason"`
	ErrorCode       string    `json:"error_code"`
	QuarantinedAt   time.Time `json:"quarantined_at"`
	RedactedPayload string    `json:"redacted_payload"`
	Truncated       bool      `json:"truncated,omitempty"`
}

// QuarantineStats summarizes the current state of a QuarantineStore.
type QuarantineStats struct {
	Depth        int
	TotalBytes   int64
	EvictedCount uint64
}

type quarantineEntry struct {
	id       string
	fileName string
	seq      uint64
	tenantID string
	size     int64
}

// QuarantineStore is a zero-dependency, mutex-protected bounded on-disk DLQ
// storing atomic `.dlq.json` files with FIFO eviction on MaxBytes/MaxRecords.
type QuarantineStore struct {
	mu              sync.Mutex
	dir             string
	maxBytes        int64
	maxRecords      int
	maxPayloadBytes int
	counters        *IngestCounters
	onAudit         func(ReplayAuditEvent)
	entries         []quarantineEntry
	nextSeq         uint64
	totalBytes      int64
	evicted         uint64
	closed          bool
}

// OpenQuarantineStore opens or creates a bounded QuarantineStore at cfg.Dir.
// Stale temp files left by interrupted writes are cleaned up during recovery.
func OpenQuarantineStore(cfg QuarantineConfig) (*QuarantineStore, error) {
	dir := strings.TrimSpace(cfg.Dir)
	if dir == "" {
		return nil, ErrQuarantineInvalidDir
	}

	maxBytes := cfg.MaxBytes
	if maxBytes <= 0 {
		maxBytes = DefaultQuarantineMaxBytes
	}
	maxRecords := cfg.MaxRecords
	if maxRecords <= 0 {
		maxRecords = DefaultQuarantineMaxRecords
	}
	maxPayloadBytes := cfg.MaxPayloadBytes
	if maxPayloadBytes <= 0 {
		maxPayloadBytes = DefaultQuarantineMaxPayloadBytes
	}

	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, fmt.Errorf("dlq: create dir: %w", err)
	}

	dirEntries, err := os.ReadDir(dir)
	if err != nil {
		return nil, fmt.Errorf("dlq: read dir: %w", err)
	}

	var (
		entries    []quarantineEntry
		totalBytes int64
		maxSeq     uint64
	)

	for _, de := range dirEntries {
		if de.IsDir() {
			continue
		}
		name := de.Name()
		if strings.HasPrefix(name, dlqTempPrefix) {
			_ = os.Remove(filepath.Join(dir, name))
			continue
		}
		seq, id, ok := parseDLQFileName(name)
		if !ok {
			continue
		}
		info, err := de.Info()
		if err != nil {
			return nil, fmt.Errorf("dlq: stat record %s: %w", name, err)
		}
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			return nil, fmt.Errorf("dlq: read record %s: %w", name, err)
		}
		var rec QuarantineRecord
		if err := json.Unmarshal(data, &rec); err != nil || strings.TrimSpace(rec.TenantID) == "" {
			// Skip unreadable or tenant-less files so they cannot be replayed across tenants.
			continue
		}
		entries = append(entries, quarantineEntry{
			id:       id,
			fileName: name,
			seq:      seq,
			tenantID: rec.TenantID,
			size:     info.Size(),
		})
		totalBytes += info.Size()
		if seq > maxSeq {
			maxSeq = seq
		}
	}

	sort.Slice(entries, func(i, j int) bool {
		return entries[i].seq < entries[j].seq
	})

	return &QuarantineStore{
		dir:             dir,
		maxBytes:        maxBytes,
		maxRecords:      maxRecords,
		maxPayloadBytes: maxPayloadBytes,
		counters:        cfg.Counters,
		onAudit:         cfg.OnAudit,
		entries:         entries,
		nextSeq:         maxSeq + 1,
		totalBytes:      totalBytes,
	}, nil
}

// Put redacts rawPayload, persists a bounded QuarantineRecord atomically, and
// evicts the oldest records FIFO if MaxRecords or MaxBytes would be exceeded.
func (s *QuarantineStore) Put(record QuarantineRecord, rawPayload []byte) (QuarantineRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.closed {
		return QuarantineRecord{}, ErrQuarantineClosed
	}

	tenantID := strings.TrimSpace(record.TenantID)
	if tenantID == "" {
		return QuarantineRecord{}, ErrQuarantineTenantRequired
	}

	redacted, truncated := RedactPayload(rawPayload, s.maxPayloadBytes)
	cleanReason := scrubInlineSecrets(record.Reason)

	seq := s.nextSeq
	id := formatDLQID(seq)
	fileName := id + dlqRecordExt
	quarantinedAt := record.QuarantinedAt.UTC()
	if quarantinedAt.IsZero() {
		quarantinedAt = time.Now().UTC()
	}

	stored := QuarantineRecord{
		ID:              id,
		TenantID:        tenantID,
		SourceID:        strings.TrimSpace(record.SourceID),
		Reason:          cleanReason,
		ErrorCode:       strings.TrimSpace(record.ErrorCode),
		QuarantinedAt:   quarantinedAt,
		RedactedPayload: redacted,
		Truncated:       truncated,
	}

	encoded, err := json.Marshal(stored)
	if err != nil {
		return QuarantineRecord{}, fmt.Errorf("dlq: marshal record %s: %w", id, err)
	}
	size := int64(len(encoded))
	if size > s.maxBytes {
		return QuarantineRecord{}, ErrQuarantineRecordTooLarge
	}

	for (len(s.entries) >= s.maxRecords || s.totalBytes+size > s.maxBytes) && len(s.entries) > 0 {
		oldest := s.entries[0]
		path := filepath.Join(s.dir, oldest.fileName)
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return QuarantineRecord{}, fmt.Errorf("dlq: evict record %s: %w", oldest.id, err)
		}
		s.entries = s.entries[1:]
		s.totalBytes -= oldest.size
		if s.totalBytes < 0 {
			s.totalBytes = 0
		}
		s.evicted++
	}

	finalPath := filepath.Join(s.dir, fileName)
	if err := writeDLQFileAtomic(s.dir, finalPath, encoded); err != nil {
		return QuarantineRecord{}, fmt.Errorf("dlq: write record %s: %w", id, err)
	}

	s.entries = append(s.entries, quarantineEntry{
		id:       id,
		fileName: fileName,
		seq:      seq,
		tenantID: tenantID,
		size:     size,
	})
	s.totalBytes += size
	s.nextSeq++
	if s.counters != nil {
		s.counters.Quarantined.Add(1)
	}
	return stored, nil
}

// List returns quarantined records belonging strictly to tenantID in FIFO order.
// Passing an empty tenantID fails closed with ErrQuarantineTenantRequired.
func (s *QuarantineStore) List(tenantID string) ([]QuarantineRecord, error) {
	tenantID = strings.TrimSpace(tenantID)
	if tenantID == "" {
		return nil, ErrQuarantineTenantRequired
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.closed {
		return nil, ErrQuarantineClosed
	}

	var out []QuarantineRecord
	for _, e := range s.entries {
		if e.tenantID != tenantID {
			continue
		}
		data, err := os.ReadFile(filepath.Join(s.dir, e.fileName))
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				continue
			}
			return nil, fmt.Errorf("dlq: read record %s: %w", e.id, err)
		}
		var rec QuarantineRecord
		if err := json.Unmarshal(data, &rec); err != nil {
			continue
		}
		// Defense in depth: verify persisted tenant_id matches requested tenant.
		if rec.TenantID != tenantID {
			continue
		}
		out = append(out, rec)
	}
	return out, nil
}

// Delete removes a quarantined record only if it belongs to tenantID.
func (s *QuarantineStore) Delete(id, tenantID string) error {
	tenantID = strings.TrimSpace(tenantID)
	if tenantID == "" {
		return ErrQuarantineTenantRequired
	}
	if !isValidDLQID(id) {
		return ErrQuarantineInvalidID
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.closed {
		return ErrQuarantineClosed
	}

	idx := -1
	for i, e := range s.entries {
		if e.id == id {
			idx = i
			break
		}
	}
	if idx == -1 {
		return os.ErrNotExist
	}
	entry := s.entries[idx]
	if entry.tenantID != tenantID {
		return os.ErrNotExist
	}

	if err := os.Remove(filepath.Join(s.dir, entry.fileName)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("dlq: remove record %s: %w", entry.id, err)
	}
	s.entries = append(s.entries[:idx], s.entries[idx+1:]...)
	s.totalBytes -= entry.size
	if s.totalBytes < 0 {
		s.totalBytes = 0
	}
	return nil
}

// Stats returns the current quarantine depth, byte usage, and eviction count.
func (s *QuarantineStore) Stats() QuarantineStats {
	s.mu.Lock()
	defer s.mu.Unlock()
	return QuarantineStats{
		Depth:        len(s.entries),
		TotalBytes:   s.totalBytes,
		EvictedCount: s.evicted,
	}
}

// Close marks the store closed so subsequent operations fail fast.
func (s *QuarantineStore) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	return nil
}

// ReplayOptions configures a tenant-scoped quarantine replay run.
// Execute is opt-in (false by default), so both zero-value ReplayOptions{} and
// DefaultReplayOptions perform a safe, non-destructive dry run.
// Compatibility note: Execute replaces the prior DryRun field so accidental
// zero-value structs cannot trigger destructive replay. ReplayAuditEvent.DryRun
// and ReplayReport.DryRun remain populated as !opts.Execute for wire compatibility.
type ReplayOptions struct {
	Execute  bool
	TenantID string
	Limit    int
	Actor    string
}

// DefaultReplayOptions returns safe dry-run-first ReplayOptions (Execute: false).
func DefaultReplayOptions(tenantID, actor string) ReplayOptions {
	return ReplayOptions{
		Execute:  false,
		TenantID: tenantID,
		Actor:    actor,
	}
}

// ReplayAuditEvent is an immutable audit record emitted for every replay run.
type ReplayAuditEvent struct {
	RunID       string    `json:"run_id"`
	Timestamp   time.Time `json:"timestamp"`
	Actor       string    `json:"actor"`
	TenantID    string    `json:"tenant_id"`
	DryRun      bool      `json:"dry_run"`
	Evaluated   int       `json:"evaluated"`
	Replayed    int       `json:"replayed"`
	Skipped     int       `json:"skipped"`
	Failed      int       `json:"failed"`
	ReplayedIDs []string  `json:"replayed_ids,omitempty"`
}

// ReplayReport summarizes the outcome of a ReplayQuarantine invocation.
type ReplayReport struct {
	DryRun     bool             `json:"dry_run"`
	Evaluated  int              `json:"evaluated"`
	Replayed   int              `json:"replayed"`
	Skipped    int              `json:"skipped"`
	Failed     int              `json:"failed"`
	AuditEvent ReplayAuditEvent `json:"audit_event"`
}

// ReplayFunc handles a single quarantined record during live replay.
type ReplayFunc func(ctx context.Context, record QuarantineRecord) error

// ReplayQuarantine evaluates quarantined records strictly scoped to opts.TenantID,
// emits an immutable ReplayAuditEvent, and only invokes replayFn and deletes
// records when opts.Execute is true.
func ReplayQuarantine(ctx context.Context, store *QuarantineStore, opts ReplayOptions, replayFn ReplayFunc) (ReplayReport, error) {
	if store == nil {
		return ReplayReport{}, ErrQuarantineNilStore
	}
	tenantID := strings.TrimSpace(opts.TenantID)
	if tenantID == "" {
		return ReplayReport{}, ErrQuarantineTenantRequired
	}
	actor := strings.TrimSpace(opts.Actor)
	if actor == "" {
		return ReplayReport{}, ErrQuarantineActorRequired
	}
	dryRun := !opts.Execute
	if !dryRun && replayFn == nil {
		return ReplayReport{}, ErrQuarantineNilReplayFunc
	}

	candidates, err := store.snapshotEntriesForTenant(tenantID)
	if err != nil {
		return ReplayReport{}, err
	}

	report := ReplayReport{DryRun: dryRun}
	var replayedIDs []string
	var runErr error

	for _, entry := range candidates {
		if opts.Limit > 0 && report.Evaluated >= opts.Limit {
			break
		}
		if err := ctx.Err(); err != nil {
			runErr = err
			break
		}

		rec, ok, err := store.readEntryForTenant(entry, tenantID)
		if err != nil {
			report.Failed++
			continue
		}
		if !ok {
			// Skip corrupted or tenant-mismatched on-disk records without leaking or replaying them.
			report.Skipped++
			continue
		}

		report.Evaluated++
		if dryRun {
			continue
		}

		if err := replayFn(ctx, rec); err != nil {
			report.Failed++
			continue
		}
		if err := store.Delete(rec.ID, tenantID); err != nil {
			report.Failed++
			continue
		}

		report.Replayed++
		replayedIDs = append(replayedIDs, rec.ID)
		if store.counters != nil {
			store.counters.Replayed.Add(1)
		}
	}

	idsCopy := make([]string, len(replayedIDs))
	copy(idsCopy, replayedIDs)
	audit := ReplayAuditEvent{
		RunID:       newAuditRunID(),
		Timestamp:   time.Now().UTC(),
		Actor:       actor,
		TenantID:    tenantID,
		DryRun:      dryRun,
		Evaluated:   report.Evaluated,
		Replayed:    report.Replayed,
		Skipped:     report.Skipped,
		Failed:      report.Failed,
		ReplayedIDs: idsCopy,
	}
	report.AuditEvent = audit

	if store.onAudit != nil {
		cbCopy := audit
		cbCopy.ReplayedIDs = append([]string(nil), idsCopy...)
		store.onAudit(cbCopy)
	}

	return report, runErr
}

func (s *QuarantineStore) snapshotEntriesForTenant(tenantID string) ([]quarantineEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.closed {
		return nil, ErrQuarantineClosed
	}

	var out []quarantineEntry
	for _, e := range s.entries {
		if e.tenantID == tenantID {
			out = append(out, e)
		}
	}
	return out, nil
}

func (s *QuarantineStore) readEntryForTenant(entry quarantineEntry, tenantID string) (QuarantineRecord, bool, error) {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return QuarantineRecord{}, false, ErrQuarantineClosed
	}
	path := filepath.Join(s.dir, entry.fileName)
	s.mu.Unlock()

	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return QuarantineRecord{}, false, nil
		}
		return QuarantineRecord{}, false, fmt.Errorf("dlq: read record %s: %w", entry.id, err)
	}
	var rec QuarantineRecord
	if err := json.Unmarshal(data, &rec); err != nil {
		return QuarantineRecord{}, false, nil
	}
	// Fail closed on any persisted tenant_id mismatch.
	if rec.TenantID != tenantID || rec.ID != entry.id {
		return QuarantineRecord{}, false, nil
	}
	return rec, true, nil
}

// RedactPayload scrubs authorization, token, password, and secret values from
// raw JSON or arbitrary text payloads and enforces maxBytes truncation.
func RedactPayload(raw []byte, maxBytes int) (redacted string, truncated bool) {
	if maxBytes <= 0 {
		maxBytes = DefaultQuarantineMaxPayloadBytes
	}
	if len(raw) == 0 {
		return "", false
	}

	var out string
	if json.Valid(raw) {
		var val any
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.UseNumber()
		if err := dec.Decode(&val); err == nil {
			sanitized := redactJSONValue(val)
			if b, err := json.Marshal(sanitized); err == nil {
				out = string(b)
			}
		}
	}
	if out == "" {
		out = scrubInlineSecrets(string(raw))
	}

	if len(out) > maxBytes {
		return truncateUTF8(out, maxBytes), true
	}
	return out, false
}

func redactJSONValue(v any) any {
	switch x := v.(type) {
	case map[string]any:
		res := make(map[string]any, len(x))
		for k, val := range x {
			if isSensitiveKey(k) {
				res[k] = redactedToken
			} else {
				res[k] = redactJSONValue(val)
			}
		}
		return res
	case []any:
		res := make([]any, len(x))
		for i, item := range x {
			res[i] = redactJSONValue(item)
		}
		return res
	case string:
		return scrubInlineSecrets(x)
	default:
		return v
	}
}

func isSensitiveKey(key string) bool {
	lower := strings.ToLower(strings.TrimSpace(key))
	for _, term := range sensitiveKeyTerms {
		if strings.Contains(lower, term) {
			return true
		}
	}
	return false
}

func scrubInlineSecrets(s string) string {
	if s == "" {
		return ""
	}
	out := bearerBasicRe.ReplaceAllString(s, "${1} "+redactedToken)
	out = kvSecretRe.ReplaceAllStringFunc(out, func(match string) string {
		parts := kvSecretRe.FindStringSubmatch(match)
		if len(parts) != 3 {
			return redactedToken
		}
		if strings.HasPrefix(parts[2], `"`) && strings.HasSuffix(parts[2], `"`) {
			return parts[1] + `"` + redactedToken + `"`
		}
		return parts[1] + redactedToken
	})
	return out
}

func truncateUTF8(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	for maxBytes > 0 && !utf8.RuneStart(s[maxBytes]) {
		maxBytes--
	}
	return s[:maxBytes]
}

func formatDLQID(seq uint64) string {
	return fmt.Sprintf("%08d", seq)
}

func parseDLQFileName(name string) (seq uint64, id string, ok bool) {
	if !strings.HasSuffix(name, dlqRecordExt) {
		return 0, "", false
	}
	base := strings.TrimSuffix(name, dlqRecordExt)
	if base == "" {
		return 0, "", false
	}
	seq, err := strconv.ParseUint(base, 10, 64)
	if err != nil {
		return 0, "", false
	}
	return seq, base, true
}

func isValidDLQID(id string) bool {
	if id == "" || filepath.Base(id) != id {
		return false
	}
	_, err := strconv.ParseUint(id, 10, 64)
	return err == nil
}

func writeDLQFileAtomic(dir, finalPath string, data []byte) error {
	tmp, err := os.CreateTemp(dir, dlqTempPrefix+"*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()

	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, finalPath); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func newAuditRunID() string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("replay-%d", time.Now().UTC().UnixNano())
	}
	return "replay-" + hex.EncodeToString(b[:])
}
