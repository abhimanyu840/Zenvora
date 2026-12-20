package live

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/abhimanyu840/Zenvora/gateway/internal/auth"
	"github.com/abhimanyu840/Zenvora/gateway/internal/budget"
	"github.com/abhimanyu840/Zenvora/gateway/internal/sink"
	"github.com/abhimanyu840/Zenvora/storage/writer"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
)

const (
	defaultSubscriberBuffer    = 64
	defaultMaxConsecDrops      = 100
	defaultMaxConnsPerTenant   = 100
	defaultMaxConnsTotal       = 2000
	defaultAuthRecheckInterval = 5 * time.Minute
	defaultMaxStreamDuration   = 30 * time.Minute
	authRecheckTimeout         = 5 * time.Second
	keepaliveInterval          = 15 * time.Second
	capRetryAfterSeconds       = 5
)

type capRejectScope int

const (
	rejectNone capRejectScope = iota
	rejectEmptyTenant
	rejectTenantCap
	rejectGlobalCap
)

// Config configures Hub buffering, connection caps, and auth/lifetime bounds.
type Config struct {
	SubBuffer           int
	MaxConsecDrops      int
	MaxConnsPerTenant   int
	MaxConnsTotal       int
	AuthRecheckInterval time.Duration
	MaxStreamDuration   time.Duration
	InternalKey         string
}

// ConfigFromEnv reads ZENVORA_LIVE_* settings with safe production defaults.
func ConfigFromEnv() Config {
	return normalizeConfig(Config{
		SubBuffer:           envIntOrDefault("ZENVORA_LIVE_SUB_BUFFER", defaultSubscriberBuffer),
		MaxConsecDrops:      envIntOrDefault("ZENVORA_LIVE_MAX_CONSEC_DROPS", defaultMaxConsecDrops),
		MaxConnsPerTenant:   envIntOrDefault("ZENVORA_LIVE_MAX_CONNS_PER_TENANT", defaultMaxConnsPerTenant),
		MaxConnsTotal:       envIntOrDefault("ZENVORA_LIVE_MAX_CONNS_TOTAL", defaultMaxConnsTotal),
		AuthRecheckInterval: envDurationOrDefault("ZENVORA_LIVE_AUTH_RECHECK_INTERVAL", defaultAuthRecheckInterval),
		MaxStreamDuration:   envDurationOrDefault("ZENVORA_LIVE_MAX_STREAM_DURATION", defaultMaxStreamDuration),
		InternalKey:         strings.TrimSpace(os.Getenv("ZENVORA_LIVE_INTERNAL_KEY")),
	})
}

func normalizeConfig(cfg Config) Config {
	if cfg.SubBuffer <= 0 {
		cfg.SubBuffer = defaultSubscriberBuffer
	}
	if cfg.MaxConsecDrops <= 0 {
		cfg.MaxConsecDrops = defaultMaxConsecDrops
	}
	if cfg.MaxConnsPerTenant <= 0 {
		cfg.MaxConnsPerTenant = defaultMaxConnsPerTenant
	}
	if cfg.MaxConnsTotal <= 0 {
		cfg.MaxConnsTotal = defaultMaxConnsTotal
	}
	if cfg.AuthRecheckInterval <= 0 {
		cfg.AuthRecheckInterval = defaultAuthRecheckInterval
	}
	if cfg.MaxStreamDuration <= 0 {
		cfg.MaxStreamDuration = defaultMaxStreamDuration
	}
	cfg.InternalKey = strings.TrimSpace(cfg.InternalKey)
	return cfg
}

func envIntOrDefault(key string, fallback int) int {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n <= 0 {
		return fallback
	}
	return n
}

func envDurationOrDefault(key string, fallback time.Duration) time.Duration {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	d, err := time.ParseDuration(raw)
	if err != nil || d <= 0 {
		return fallback
	}
	return d
}

// Stats holds aggregate, tenant-free live hub telemetry for /metrics.
type Stats struct {
	Connections         int
	TenantCapRejects    uint64
	GlobalCapRejects    uint64
	DroppedSamples      uint64
	OverflowDisconnects uint64
	AuthDisconnects     uint64
}

// SampleEvent matches the JSON payload consumed by the UI MetricPoint SSE parser.
type SampleEvent struct {
	TenantID   string  `json:"-"`
	Timestamp  string  `json:"timestamp"`
	Value      float64 `json:"value"`
	HostID     string  `json:"host_id"`
	MetricName string  `json:"metric_name"`
	Unit       string  `json:"unit"`
}

type subscriber struct {
	tenantID     string
	hostID       string
	metricName   string
	ch           chan SampleEvent
	overflowCh   chan struct{}
	overflowOnce sync.Once
	pendingDrops atomic.Uint64
	consecDrops  atomic.Uint64
}

// Hub fans out live metric samples to SSE subscribers indexed by tenantID
// without blocking ingest, with bounded buffers, connection caps, periodic
// cache-bypassing auth re-checks, and hard maximum stream lifetimes.
type Hub struct {
	cfg Config

	mu         sync.RWMutex
	byTenant   map[string]map[*subscriber]struct{}
	totalConns int

	tenantCapRejects         atomic.Uint64
	globalCapRejects         atomic.Uint64
	dropsTotal               atomic.Uint64
	overflowDisconnectsTotal atomic.Uint64
	authDisconnectsTotal     atomic.Uint64
}

// NewHub creates a live telemetry broadcast hub using ConfigFromEnv().
func NewHub() *Hub {
	return NewHubWithConfig(ConfigFromEnv())
}

// NewHubWithConfig creates a live telemetry broadcast hub with normalized cfg.
func NewHubWithConfig(cfg Config) *Hub {
	return &Hub{
		cfg:      normalizeConfig(cfg),
		byTenant: make(map[string]map[*subscriber]struct{}),
	}
}

// NewHubWithInternalKey creates a live hub with an explicit internal proxy key (for tests/config).
func NewHubWithInternalKey(internalKey string) *Hub {
	return NewHubWithConfig(Config{
		InternalKey: strings.TrimSpace(internalKey),
	})
}

// ConnectionCount returns the current number of active SSE subscribers.
func (h *Hub) ConnectionCount() int {
	if h == nil {
		return 0
	}
	h.mu.RLock()
	n := h.totalConns
	h.mu.RUnlock()
	return n
}

// Stats returns aggregate live hub counters and active connection gauge.
func (h *Hub) Stats() Stats {
	if h == nil {
		return Stats{}
	}
	return Stats{
		Connections:         h.ConnectionCount(),
		TenantCapRejects:    h.tenantCapRejects.Load(),
		GlobalCapRejects:    h.globalCapRejects.Load(),
		DroppedSamples:      h.dropsTotal.Load(),
		OverflowDisconnects: h.overflowDisconnectsTotal.Load(),
		AuthDisconnects:     h.authDisconnectsTotal.Load(),
	}
}

func (h *Hub) trySubscribe(tenantID, hostID, metricName string) (*subscriber, capRejectScope) {
	tenantID = strings.TrimSpace(tenantID)
	if tenantID == "" {
		return nil, rejectEmptyTenant
	}

	h.mu.Lock()
	defer h.mu.Unlock()

	if h.totalConns >= h.cfg.MaxConnsTotal {
		h.globalCapRejects.Add(1)
		return nil, rejectGlobalCap
	}
	tenantSubs := h.byTenant[tenantID]
	if len(tenantSubs) >= h.cfg.MaxConnsPerTenant {
		h.tenantCapRejects.Add(1)
		return nil, rejectTenantCap
	}

	sub := &subscriber{
		tenantID:   tenantID,
		hostID:     strings.TrimSpace(hostID),
		metricName: strings.TrimSpace(metricName),
		ch:         make(chan SampleEvent, h.cfg.SubBuffer),
		overflowCh: make(chan struct{}),
	}
	if tenantSubs == nil {
		tenantSubs = make(map[*subscriber]struct{})
		h.byTenant[tenantID] = tenantSubs
	}
	tenantSubs[sub] = struct{}{}
	h.totalConns++
	return sub, rejectNone
}

func (h *Hub) unsubscribe(sub *subscriber) {
	if h == nil || sub == nil {
		return
	}
	h.mu.Lock()
	if tenantSubs, ok := h.byTenant[sub.tenantID]; ok {
		if _, exists := tenantSubs[sub]; exists {
			delete(tenantSubs, sub)
			h.totalConns--
			if len(tenantSubs) == 0 {
				delete(h.byTenant, sub.tenantID)
			}
		}
	}
	h.mu.Unlock()
}

// PublishEnvelope extracts metric samples from env and broadcasts them non-blockingly
// to subscribers of env.GetTenantId() only (O(tenant), zero empty-tenant wildcard).
// Publishers NEVER close sub.ch to avoid send-on-closed-channel panics; sustained
// overflow signals sub.overflowCh once via sync.Once.
func (h *Hub) PublishEnvelope(env *ingestv1.Envelope) {
	if h == nil || env == nil {
		return
	}
	tenantID := strings.TrimSpace(env.GetTenantId())
	if tenantID == "" {
		return
	}
	mb := env.GetMetrics()
	if mb == nil || len(mb.GetSamples()) == 0 {
		return
	}

	h.mu.RLock()
	tenantSubs := h.byTenant[tenantID]
	if len(tenantSubs) == 0 {
		h.mu.RUnlock()
		return
	}
	hostID := env.GetHostId()
	subs := make([]*subscriber, 0, len(tenantSubs))
	for s := range tenantSubs {
		if s.hostID != "" && s.hostID != hostID {
			continue
		}
		subs = append(subs, s)
	}
	h.mu.RUnlock()

	if len(subs) == 0 {
		return
	}

	sentFallback := time.Now().UTC()
	if ts := env.GetSentAt(); ts != nil {
		sentFallback = ts.AsTime().UTC()
	}
	maxConsec := uint64(h.cfg.MaxConsecDrops)

	for _, sample := range mb.GetSamples() {
		ts := sentFallback
		if st := sample.GetTimestamp(); st != nil {
			ts = st.AsTime().UTC()
		}
		evt := SampleEvent{
			TenantID:   tenantID,
			Timestamp:  ts.Format(time.RFC3339Nano),
			Value:      sample.GetValue(),
			HostID:     hostID,
			MetricName: sample.GetMetricName(),
			Unit:       sample.GetUnit(),
		}
		for _, sub := range subs {
			if sub.metricName != "" && sub.metricName != evt.MetricName {
				continue
			}
			select {
			case sub.ch <- evt:
				sub.consecDrops.Store(0)
			default:
				sub.pendingDrops.Add(1)
				h.dropsTotal.Add(1)
				if sub.consecDrops.Add(1) >= maxConsec {
					var triggered bool
					sub.overflowOnce.Do(func() {
						close(sub.overflowCh)
						triggered = true
					})
					if triggered {
						h.overflowDisconnectsTotal.Add(1)
					}
				}
			}
		}
	}
}

// RegisterHTTP mounts GET /v1/live/stream on mux.
func (h *Hub) RegisterHTTP(mux *http.ServeMux, dualAuth *auth.DualAuthenticator) {
	mux.HandleFunc("/v1/live/stream", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}

		q := r.URL.Query()
		queryTenantID := strings.TrimSpace(q.Get("tenant_id"))
		var (
			tenantID        string
			usedInternalKey bool
		)

		if h.cfg.InternalKey != "" {
			provided := r.Header.Get("X-Internal-Live-Key")
			if provided != "" {
				if subtle.ConstantTimeCompare([]byte(provided), []byte(h.cfg.InternalKey)) != 1 {
					http.Error(w, "unauthorized", http.StatusUnauthorized)
					return
				}
				if queryTenantID == "" {
					http.Error(w, "tenant_id is required", http.StatusBadRequest)
					return
				}
				tenantID = queryTenantID
				usedInternalKey = true
			}
		}

		if tenantID == "" {
			if dualAuth == nil {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			id, err := dualAuth.AuthenticateHTTP(r)
			if err != nil {
				if errors.Is(err, auth.ErrUnauthenticated) {
					http.Error(w, "unauthorized", http.StatusUnauthorized)
					return
				}
				http.Error(w, "auth backend unavailable", http.StatusServiceUnavailable)
				return
			}
			idTenant := strings.TrimSpace(id.TenantID)
			if idTenant == "" || (queryTenantID != "" && queryTenantID != idTenant) {
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
			tenantID = idTenant
		}

		flusher, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "streaming unsupported", http.StatusInternalServerError)
			return
		}

		sub, rejectScope := h.trySubscribe(tenantID, q.Get("host_id"), q.Get("metric_name"))
		if sub == nil {
			switch rejectScope {
			case rejectEmptyTenant:
				http.Error(w, "tenant_id is required", http.StatusBadRequest)
			case rejectTenantCap, rejectGlobalCap:
				budget.WriteHTTPTooManyRequests(w, capRetryAfterSeconds)
			default:
				budget.WriteHTTPTooManyRequests(w, capRetryAfterSeconds)
			}
			return
		}
		defer h.unsubscribe(sub)

		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Connection", "keep-alive")
		w.WriteHeader(http.StatusOK)
		_, _ = fmt.Fprint(w, ": connected\n\n")
		flusher.Flush()

		ticker := time.NewTicker(keepaliveInterval)
		defer ticker.Stop()

		recheckTicker := time.NewTicker(h.cfg.AuthRecheckInterval)
		defer recheckTicker.Stop()

		maxTimer := time.NewTimer(h.cfg.MaxStreamDuration)
		defer maxTimer.Stop()

		flushGap := func() {
			if n := sub.pendingDrops.Swap(0); n > 0 {
				_, _ = fmt.Fprintf(w, "event: gap\ndata: {\"dropped\":%d}\n\n", n)
				flusher.Flush()
			}
		}

		for {
			// Prioritize overflow disconnect and client cancellation over buffered samples.
			select {
			case <-sub.overflowCh:
				return
			case <-r.Context().Done():
				return
			default:
			}

			select {
			case <-r.Context().Done():
				return
			case <-sub.overflowCh:
				return
			case evt := <-sub.ch:
				flushGap()
				data, err := json.Marshal(evt)
				if err != nil {
					continue
				}
				_, _ = fmt.Fprintf(w, "event: sample\nid: %s\ndata: %s\n\n", evt.Timestamp, data)
				flusher.Flush()
			case <-ticker.C:
				flushGap()
				_, _ = fmt.Fprint(w, ": ping\n\n")
				flusher.Flush()
			case <-recheckTicker.C:
				if r.Context().Err() != nil {
					return
				}
				recheckCtx, cancelRecheck := context.WithTimeout(r.Context(), authRecheckTimeout)
				var recheckOK bool
				if usedInternalKey {
					provided := r.Header.Get("X-Internal-Live-Key")
					recheckOK = h.cfg.InternalKey != "" &&
						subtle.ConstantTimeCompare([]byte(provided), []byte(h.cfg.InternalKey)) == 1
				} else if dualAuth != nil {
					recheckID, err := dualAuth.AuthenticateHTTPNoCache(r.Clone(recheckCtx))
					recheckOK = err == nil && strings.TrimSpace(recheckID.TenantID) == tenantID
				}
				cancelRecheck()
				if r.Context().Err() != nil {
					return
				}
				if !recheckOK {
					h.authDisconnectsTotal.Add(1)
					_, _ = fmt.Fprint(w, "event: reconnect\ndata: {\"reason\":\"auth_invalid\"}\n\n")
					flusher.Flush()
					return
				}
			case <-maxTimer.C:
				_, _ = fmt.Fprint(w, "event: reconnect\ndata: {\"reason\":\"max_duration\"}\n\n")
				flusher.Flush()
				return
			}
		}
	})
}

// TapSink wraps an existing sink.Sink and forwards published envelopes to Hub.
type TapSink struct {
	inner sink.Sink
	hub   *Hub
}

// NewTapSink wraps inner so every published envelope is also broadcast to hub.
func NewTapSink(inner sink.Sink, hub *Hub) *TapSink {
	return &TapSink{inner: inner, hub: hub}
}

func (t *TapSink) Publish(ctx context.Context, env *ingestv1.Envelope) error {
	t.hub.PublishEnvelope(env)
	return t.inner.Publish(ctx, env)
}

// PublishSpans delegates spans to inner when it implements sink.TracesSink
// without broadcasting trace payloads to SSE metric subscribers.
func (t *TapSink) PublishSpans(ctx context.Context, spans []writer.SpanRecord) error {
	ts, ok := t.inner.(sink.TracesSink)
	if !ok {
		return fmt.Errorf("inner sink %T does not support traces", t.inner)
	}
	return ts.PublishSpans(ctx, spans)
}

func (t *TapSink) Close() error {
	return t.inner.Close()
}
