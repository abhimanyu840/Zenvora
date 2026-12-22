package writer

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/ClickHouse/clickhouse-go/v2"
	"github.com/ClickHouse/clickhouse-go/v2/lib/driver"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/google/uuid"
)

const (
	maxSeenSeriesEntries     = 100_000
	maxSeenIdempEntries      = 100_000
	maxEnvelopeAttributes    = 16
	maxEnvelopeAttrValueByte = 128
)

type idempKey struct {
	tenantID    uuid.UUID
	sourceScope string
	key         string
	payloadType string
}

type boundedKeySet struct {
	max   int
	order []idempKey
	head  int
	count int
	items map[idempKey]struct{}
}

func newBoundedKeySet(max int) *boundedKeySet {
	if max <= 0 {
		max = maxSeenIdempEntries
	}
	return &boundedKeySet{
		max:   max,
		order: make([]idempKey, max),
		items: make(map[idempKey]struct{}),
	}
}

func (b *boundedKeySet) contains(k idempKey) bool {
	_, ok := b.items[k]
	return ok
}

func (b *boundedKeySet) add(k idempKey) {
	if _, exists := b.items[k]; exists {
		return
	}
	if b.count >= b.max {
		oldest := b.order[b.head]
		delete(b.items, oldest)
		b.order[b.head] = k
		b.head = (b.head + 1) % b.max
	} else {
		idx := (b.head + b.count) % b.max
		b.order[idx] = k
		b.count++
	}
	b.items[k] = struct{}{}
}

func envelopeIdempKey(tenantUUID uuid.UUID, env *ingestv1.Envelope, payloadType string) (idempKey, bool) {
	key := strings.TrimSpace(env.GetIdempotencyKey())
	if key == "" {
		return idempKey{}, false
	}
	scope := strings.TrimSpace(env.GetSourceInstanceId()) + "\x00" +
		strings.TrimSpace(env.GetSourceId()) + "\x00" +
		strings.TrimSpace(env.GetHostId())
	return idempKey{
		tenantID:    tenantUUID,
		sourceScope: scope,
		key:         key,
		payloadType: payloadType,
	}, true
}

// Fixed namespace UUID for deterministic UUIDv5 series_id derivation.
var seriesNamespaceUUID = uuid.MustParse("6ba7b810-9dad-11d1-80b4-00c04fd430c8")

// SeriesRow represents a row in ClickHouse metrics_series.
type SeriesRow struct {
	TenantID   uuid.UUID
	SeriesID   uuid.UUID
	HostID     string
	MetricName string
	Unit       string
	Kind       string
	Labels     map[string]string
	UpdatedAt  time.Time
}

// SampleRow represents a row in ClickHouse metrics_samples.
type SampleRow struct {
	TenantID     uuid.UUID
	SeriesID     uuid.UUID
	Timestamp    time.Time
	Value        float64
	CounterValue uint64
}

// LogRow represents a row in ClickHouse logs.
type LogRow struct {
	TenantID   uuid.UUID
	HostID     string
	Timestamp  time.Time
	Severity   string
	Source     string
	Body       string
	Attributes map[string]string
}

// EventRow represents a row in ClickHouse events.
type EventRow struct {
	TenantID   uuid.UUID
	EventID    string
	HostID     string
	Timestamp  time.Time
	Source     string
	EventType  string
	Severity   string
	Summary    string
	Attributes map[string]string
}

// BatchInserter abstracts ClickHouse batch insertion for unit testing.
type BatchInserter interface {
	InsertSeries(ctx context.Context, rows []SeriesRow) error
	InsertSamples(ctx context.Context, rows []SampleRow) error
	InsertLogs(ctx context.Context, rows []LogRow) error
	InsertEvents(ctx context.Context, rows []EventRow) error
}

// ClickHouseInserter implements BatchInserter using clickhouse-go/v2 PrepareBatch.
type ClickHouseInserter struct {
	conn driver.Conn
}

// NewClickHouseInserter creates a ClickHouseInserter backed by the given driver.Conn.
func NewClickHouseInserter(conn driver.Conn) *ClickHouseInserter {
	return &ClickHouseInserter{conn: conn}
}

// OpenClickHouse connects to ClickHouse using a DSN and verifies connectivity with Ping.
func OpenClickHouse(ctx context.Context, dsn string) (driver.Conn, error) {
	opts, err := clickhouse.ParseDSN(dsn)
	if err != nil {
		return nil, fmt.Errorf("parse ClickHouse DSN: %w", err)
	}
	conn, err := clickhouse.Open(opts)
	if err != nil {
		return nil, fmt.Errorf("open ClickHouse connection: %w", err)
	}
	if err := conn.Ping(ctx); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("ping ClickHouse: %w", err)
	}
	return conn, nil
}

func (c *ClickHouseInserter) InsertSeries(ctx context.Context, rows []SeriesRow) error {
	if len(rows) == 0 {
		return nil
	}
	batch, err := c.conn.PrepareBatch(ctx, "INSERT INTO metrics_series (tenant_id, series_id, host_id, metric_name, unit, kind, labels, updated_at)")
	if err != nil {
		return fmt.Errorf("prepare metrics_series batch: %w", err)
	}
	defer batch.Close()

	for _, r := range rows {
		labels := r.Labels
		if labels == nil {
			labels = map[string]string{}
		}
		if err := batch.Append(r.TenantID, r.SeriesID, r.HostID, r.MetricName, r.Unit, r.Kind, labels, r.UpdatedAt); err != nil {
			return fmt.Errorf("append metrics_series row: %w", err)
		}
	}
	if err := batch.Send(); err != nil {
		return fmt.Errorf("send metrics_series batch: %w", err)
	}
	return nil
}

func (c *ClickHouseInserter) InsertSamples(ctx context.Context, rows []SampleRow) error {
	if len(rows) == 0 {
		return nil
	}
	batch, err := c.conn.PrepareBatch(ctx, "INSERT INTO metrics_samples (tenant_id, series_id, timestamp, value, counter_value)")
	if err != nil {
		return fmt.Errorf("prepare metrics_samples batch: %w", err)
	}
	defer batch.Close()

	for _, r := range rows {
		if err := batch.Append(r.TenantID, r.SeriesID, r.Timestamp, r.Value, r.CounterValue); err != nil {
			return fmt.Errorf("append metrics_samples row: %w", err)
		}
	}
	if err := batch.Send(); err != nil {
		return fmt.Errorf("send metrics_samples batch: %w", err)
	}
	return nil
}

func (c *ClickHouseInserter) InsertLogs(ctx context.Context, rows []LogRow) error {
	if len(rows) == 0 {
		return nil
	}
	batch, err := c.conn.PrepareBatch(ctx, "INSERT INTO logs (tenant_id, host_id, timestamp, severity, source, body, attributes)")
	if err != nil {
		return fmt.Errorf("prepare logs batch: %w", err)
	}
	defer batch.Close()

	for _, r := range rows {
		attrs := r.Attributes
		if attrs == nil {
			attrs = map[string]string{}
		}
		if err := batch.Append(r.TenantID, r.HostID, r.Timestamp, r.Severity, r.Source, r.Body, attrs); err != nil {
			return fmt.Errorf("append logs row: %w", err)
		}
	}
	if err := batch.Send(); err != nil {
		return fmt.Errorf("send logs batch: %w", err)
	}
	return nil
}

func (c *ClickHouseInserter) InsertEvents(ctx context.Context, rows []EventRow) error {
	if len(rows) == 0 {
		return nil
	}
	batch, err := c.conn.PrepareBatch(ctx, "INSERT INTO events (tenant_id, event_id, host_id, timestamp, source, event_type, severity, summary, attributes)")
	if err != nil {
		return fmt.Errorf("prepare events batch: %w", err)
	}
	defer batch.Close()

	for _, r := range rows {
		attrs := r.Attributes
		if attrs == nil {
			attrs = map[string]string{}
		}
		if err := batch.Append(r.TenantID, r.EventID, r.HostID, r.Timestamp, r.Source, r.EventType, r.Severity, r.Summary, attrs); err != nil {
			return fmt.Errorf("append events row: %w", err)
		}
	}
	if err := batch.Send(); err != nil {
		return fmt.Errorf("send events batch: %w", err)
	}
	return nil
}

// ComputeSeriesID derives a deterministic UUIDv5 from tenant, host, metric name, and sorted labels.
func ComputeSeriesID(tenantID, hostID, metricName string, labels map[string]string) uuid.UUID {
	var b strings.Builder
	b.WriteString(tenantID)
	b.WriteByte('|')
	b.WriteString(hostID)
	b.WriteByte('|')
	b.WriteString(metricName)
	b.WriteByte('|')

	if len(labels) > 0 {
		keys := make([]string, 0, len(labels))
		for k := range labels {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for i, k := range keys {
			if i > 0 {
				b.WriteByte(',')
			}
			b.WriteString(k)
			b.WriteByte('=')
			b.WriteString(labels[k])
		}
	}

	return uuid.NewSHA1(seriesNamespaceUUID, []byte(b.String()))
}

// BatchWriter deduplicates metric series metadata and idempotent envelopes
// (bounded FIFO ring), and writes samples/logs/events in batches.
type BatchWriter struct {
	inserter      BatchInserter
	mu            sync.Mutex
	seenSeries    map[uuid.UUID]struct{}
	seenIdemp     *boundedKeySet
	inFlightIdemp map[idempKey]chan struct{}
}

// NewBatchWriter creates a BatchWriter using the provided BatchInserter.
func NewBatchWriter(inserter BatchInserter) *BatchWriter {
	return &BatchWriter{
		inserter:      inserter,
		seenSeries:    make(map[uuid.UUID]struct{}),
		seenIdemp:     newBoundedKeySet(maxSeenIdempEntries),
		inFlightIdemp: make(map[idempKey]chan struct{}),
	}
}

func (w *BatchWriter) acquireIdempKeys(ctx context.Context, keys []idempKey) (claimed []idempKey, skip map[idempKey]struct{}, err error) {
	if len(keys) == 0 {
		return nil, nil, nil
	}
	skip = make(map[idempKey]struct{})
	unique := make([]idempKey, 0, len(keys))
	seenArg := make(map[idempKey]struct{}, len(keys))
	for _, k := range keys {
		if _, dup := seenArg[k]; dup {
			continue
		}
		seenArg[k] = struct{}{}
		unique = append(unique, k)
	}
	sort.Slice(unique, func(i, j int) bool {
		if unique[i].tenantID != unique[j].tenantID {
			return unique[i].tenantID.String() < unique[j].tenantID.String()
		}
		if unique[i].sourceScope != unique[j].sourceScope {
			return unique[i].sourceScope < unique[j].sourceScope
		}
		if unique[i].key != unique[j].key {
			return unique[i].key < unique[j].key
		}
		return unique[i].payloadType < unique[j].payloadType
	})

	for _, k := range unique {
		for {
			w.mu.Lock()
			if w.seenIdemp.contains(k) {
				skip[k] = struct{}{}
				w.mu.Unlock()
				break
			}
			if waitCh, busy := w.inFlightIdemp[k]; busy {
				w.mu.Unlock()
				select {
				case <-waitCh:
					continue
				case <-ctx.Done():
					w.releaseIdempKeys(claimed, false)
					return nil, nil, ctx.Err()
				}
			}
			w.inFlightIdemp[k] = make(chan struct{})
			claimed = append(claimed, k)
			w.mu.Unlock()
			break
		}
	}
	return claimed, skip, nil
}

func (w *BatchWriter) releaseIdempKeys(keys []idempKey, commit bool) {
	if len(keys) == 0 {
		return
	}
	w.mu.Lock()
	for _, k := range keys {
		if commit {
			w.seenIdemp.add(k)
		}
		if ch, ok := w.inFlightIdemp[k]; ok {
			close(ch)
			delete(w.inFlightIdemp, k)
		}
	}
	w.mu.Unlock()
}

// WriteEnvelopes converts metric, log, event, and heartbeat Envelopes into ClickHouse batches.
func (w *BatchWriter) WriteEnvelopes(ctx context.Context, envs []*ingestv1.Envelope) (int, error) {
	if len(envs) == 0 {
		return 0, nil
	}

	// Pre-parse tenant UUIDs and collect idempotency keys for atomic in-flight coordination.
	parsedTenants := make([]uuid.UUID, len(envs))
	var candidateKeys []idempKey
	for i, env := range envs {
		if env == nil {
			continue
		}
		tenantUUID, err := uuid.Parse(env.GetTenantId())
		if err != nil {
			return 0, fmt.Errorf("invalid tenant_id %q: %w", env.GetTenantId(), err)
		}
		parsedTenants[i] = tenantUUID
		if env.GetMetrics() != nil {
			if k, ok := envelopeIdempKey(tenantUUID, env, "metrics"); ok {
				candidateKeys = append(candidateKeys, k)
			}
		}
		if env.GetLogs() != nil {
			if k, ok := envelopeIdempKey(tenantUUID, env, "logs"); ok {
				candidateKeys = append(candidateKeys, k)
			}
		}
		if env.GetEvents() != nil {
			if k, ok := envelopeIdempKey(tenantUUID, env, "events"); ok {
				candidateKeys = append(candidateKeys, k)
			}
		}
		if env.GetHeartbeat() != nil {
			if k, ok := envelopeIdempKey(tenantUUID, env, "heartbeat"); ok {
				candidateKeys = append(candidateKeys, k)
			}
		}
	}

	claimedKeys, skipKeys, err := w.acquireIdempKeys(ctx, candidateKeys)
	if err != nil {
		return 0, err
	}
	committed := false
	defer func() {
		w.releaseIdempKeys(claimedKeys, committed)
	}()

	var seriesRows []SeriesRow
	var sampleRows []SampleRow
	var logRows []LogRow
	var eventRows []EventRow
	batchSeen := make(map[uuid.UUID]struct{})
	batchSeenIdemp := make(map[idempKey]struct{})
	now := time.Now().UTC()

	shouldProcess := func(tenantUUID uuid.UUID, env *ingestv1.Envelope, payloadType string) bool {
		k, hasKey := envelopeIdempKey(tenantUUID, env, payloadType)
		if !hasKey {
			return true
		}
		if _, already := skipKeys[k]; already {
			return false
		}
		if _, dup := batchSeenIdemp[k]; dup {
			return false
		}
		batchSeenIdemp[k] = struct{}{}
		return true
	}

	for i, env := range envs {
		if env == nil {
			continue
		}
		tenantUUID := parsedTenants[i]

		envTS := now
		if env.GetSentAt() != nil {
			envTS = env.GetSentAt().AsTime().UTC()
		}

		if mb := env.GetMetrics(); mb != nil && shouldProcess(tenantUUID, env, "metrics") {
			for _, s := range mb.GetSamples() {
				if s == nil {
					continue
				}
				seriesID := ComputeSeriesID(tenantUUID.String(), env.GetHostId(), s.GetMetricName(), s.GetLabels())

				if !w.isSeriesSeen(seriesID) {
					if _, ok := batchSeen[seriesID]; !ok {
						batchSeen[seriesID] = struct{}{}
						seriesRows = append(seriesRows, SeriesRow{
							TenantID:   tenantUUID,
							SeriesID:   seriesID,
							HostID:     env.GetHostId(),
							MetricName: s.GetMetricName(),
							Unit:       s.GetUnit(),
							Kind:       metricKindString(s.GetKind()),
							Labels:     copyStringMap(s.GetLabels()),
							UpdatedAt:  now,
						})
					}
				}

				ts := envTS
				if s.GetTimestamp() != nil {
					ts = s.GetTimestamp().AsTime().UTC()
				}

				sampleRows = append(sampleRows, SampleRow{
					TenantID:     tenantUUID,
					SeriesID:     seriesID,
					Timestamp:    ts,
					Value:        s.GetValue(),
					CounterValue: s.GetCounterValue(),
				})
			}
		}

		if lb := env.GetLogs(); lb != nil && shouldProcess(tenantUUID, env, "logs") {
			for _, r := range lb.GetRecords() {
				if r == nil {
					continue
				}
				ts := envTS
				if r.GetTimestamp() != nil {
					ts = r.GetTimestamp().AsTime().UTC()
				}
				logRows = append(logRows, LogRow{
					TenantID:   tenantUUID,
					HostID:     env.GetHostId(),
					Timestamp:  ts,
					Severity:   logSeverityString(r.GetSeverity()),
					Source:     r.GetSource(),
					Body:       r.GetBody(),
					Attributes: enrichEnvelopeAttributes(env, r.GetAttributes()),
				})
			}
		}

		if eb := env.GetEvents(); eb != nil && shouldProcess(tenantUUID, env, "events") {
			for _, e := range eb.GetEvents() {
				if e == nil {
					continue
				}
				ts := envTS
				if e.GetTimestamp() != nil {
					ts = e.GetTimestamp().AsTime().UTC()
				}
				eventRows = append(eventRows, EventRow{
					TenantID:   tenantUUID,
					EventID:    e.GetEventId(),
					HostID:     env.GetHostId(),
					Timestamp:  ts,
					Source:     e.GetSource(),
					EventType:  e.GetEventType(),
					Severity:   e.GetSeverity(),
					Summary:    e.GetSummary(),
					Attributes: enrichEnvelopeAttributes(env, e.GetAttributes()),
				})
			}
		}

		if hb := env.GetHeartbeat(); hb != nil && shouldProcess(tenantUUID, env, "heartbeat") {
			eventRows = append(eventRows, EventRow{
				TenantID:   tenantUUID,
				EventID:    fmt.Sprintf("hb-%s-%d", env.GetHostId(), envTS.UnixMilli()),
				HostID:     env.GetHostId(),
				Timestamp:  envTS,
				Source:     "agent",
				EventType:  "heartbeat",
				Severity:   "info",
				Summary:    fmt.Sprintf("heartbeat version=%s uptime=%ds", hb.GetAgentVersion(), hb.GetUptimeSeconds()),
				Attributes: enrichEnvelopeAttributes(env, hb.GetHostLabels()),
			})
		}
	}

	if len(seriesRows) > 0 {
		if err := w.inserter.InsertSeries(ctx, seriesRows); err != nil {
			return 0, err
		}
		w.markSeriesSeen(seriesRows)
	}

	if len(sampleRows) > 0 {
		if err := w.inserter.InsertSamples(ctx, sampleRows); err != nil {
			return 0, err
		}
	}

	if len(logRows) > 0 {
		if err := w.inserter.InsertLogs(ctx, logRows); err != nil {
			return 0, err
		}
	}

	if len(eventRows) > 0 {
		if err := w.inserter.InsertEvents(ctx, eventRows); err != nil {
			return 0, err
		}
	}

	committed = true
	return len(sampleRows) + len(logRows) + len(eventRows), nil
}

func (w *BatchWriter) isSeriesSeen(id uuid.UUID) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	_, ok := w.seenSeries[id]
	return ok
}

func (w *BatchWriter) markSeriesSeen(rows []SeriesRow) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if len(w.seenSeries)+len(rows) > maxSeenSeriesEntries {
		clear(w.seenSeries)
	}
	for _, r := range rows {
		w.seenSeries[r.SeriesID] = struct{}{}
	}
}

func metricKindString(k ingestv1.MetricKind) string {
	switch k {
	case ingestv1.MetricKind_METRIC_KIND_GAUGE:
		return "gauge"
	case ingestv1.MetricKind_METRIC_KIND_COUNTER:
		return "counter"
	default:
		return "unspecified"
	}
}

func logSeverityString(s ingestv1.LogSeverity) string {
	switch s {
	case ingestv1.LogSeverity_LOG_SEVERITY_TRACE:
		return "trace"
	case ingestv1.LogSeverity_LOG_SEVERITY_DEBUG:
		return "debug"
	case ingestv1.LogSeverity_LOG_SEVERITY_INFO:
		return "info"
	case ingestv1.LogSeverity_LOG_SEVERITY_WARN:
		return "warn"
	case ingestv1.LogSeverity_LOG_SEVERITY_ERROR:
		return "error"
	case ingestv1.LogSeverity_LOG_SEVERITY_FATAL:
		return "fatal"
	default:
		return "unspecified"
	}
}

func copyStringMap(src map[string]string) map[string]string {
	dst := make(map[string]string, len(src))
	for k, v := range src {
		dst[k] = v
	}
	return dst
}

func truncateUTF8Bytes(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	b := []byte(s[:maxBytes])
	for len(b) > 0 && !utf8.Valid(b) {
		b = b[:len(b)-1]
	}
	return string(b)
}

// enrichEnvelopeAttributes attaches non-empty additive canonical Envelope
// provenance fields to a copy of attrs while respecting the 16-label and
// 128-byte value caps and leaving schema_version=1 envelopes unchanged.
func enrichEnvelopeAttributes(env *ingestv1.Envelope, attrs map[string]string) map[string]string {
	dst := copyStringMap(attrs)
	if env == nil {
		return dst
	}
	provenance := [5]struct {
		key string
		val string
	}{
		{"source_id", strings.TrimSpace(env.GetSourceId())},
		{"source_instance_id", strings.TrimSpace(env.GetSourceInstanceId())},
		{"collection_method", strings.TrimSpace(env.GetCollectionMethod())},
		{"idempotency_key", strings.TrimSpace(env.GetIdempotencyKey())},
		{"mapping_profile_version", strings.TrimSpace(env.GetMappingProfileVersion())},
	}
	for _, p := range provenance {
		if p.val == "" {
			continue
		}
		if _, exists := dst[p.key]; exists {
			continue
		}
		if len(dst) >= maxEnvelopeAttributes {
			break
		}
		dst[p.key] = truncateUTF8Bytes(p.val, maxEnvelopeAttrValueByte)
	}
	return dst
}
