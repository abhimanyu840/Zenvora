package jsoningest

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/abhimanyu840/Zenvora/gateway/internal/auth"
	"github.com/abhimanyu840/Zenvora/gateway/internal/budget"
	"github.com/abhimanyu840/Zenvora/gateway/internal/sink"
	"github.com/abhimanyu840/Zenvora/mapper"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	// DefaultMaxJSONBytes caps incoming JSON push payloads at 16 MiB.
	DefaultMaxJSONBytes int64 = 16 << 20
	// MaxIdempotencyKeyLen caps HTTP Idempotency-Key header values.
	MaxIdempotencyKeyLen = 128
	ingestJSONPrefix     = "/api/v1/ingest/json"
)

func parseIdempotencyKeyHeader(h http.Header) (string, bool) {
	vals, present := h["Idempotency-Key"]
	if !present {
		return "", true
	}
	if len(vals) != 1 {
		return "", false
	}
	key := strings.TrimSpace(vals[0])
	if key == "" || len(key) > MaxIdempotencyKeyLen {
		return "", false
	}
	for i := 0; i < len(key); i++ {
		c := key[i]
		if (c >= 'a' && c <= 'z') ||
			(c >= 'A' && c <= 'Z') ||
			(c >= '0' && c <= '9') ||
			c == '-' || c == '_' || c == '.' || c == ':' || c == '/' {
			continue
		}
		return "", false
	}
	return key, true
}

// Handler handles generic and profile-mapped JSON metric pushes over HTTP.
type Handler struct {
	auth         *auth.DualAuthenticator
	sink         sink.Sink
	resolver     ProfileResolver
	budget       *budget.Limiter
	onReject     budget.RejectFunc
	maxBodyBytes int64
}

// NewHandler constructs a JSON ingest Handler.
func NewHandler(authenticator *auth.DualAuthenticator, s sink.Sink, resolver ProfileResolver) *Handler {
	return &Handler{
		auth:         authenticator,
		sink:         s,
		resolver:     resolver,
		maxBodyBytes: DefaultMaxJSONBytes,
	}
}

// SetBudgetLimiter attaches an optional per-tenant rate/concurrency limiter
// evaluated post-authentication using Identity.TenantID.
func (h *Handler) SetBudgetLimiter(l *budget.Limiter) {
	h.budget = l
}

// SetMaxBodyBytes overrides the maximum allowed JSON HTTP body size in bytes.
// Non-positive values are ignored.
func (h *Handler) SetMaxBodyBytes(n int64) {
	if n > 0 {
		h.maxBodyBytes = n
	}
}

// SetRejectCallback attaches an optional callback notified on budget, CPU, and body-size rejections.
func (h *Handler) SetRejectCallback(fn budget.RejectFunc) {
	h.onReject = fn
}

func (h *Handler) recordReject(reason budget.RejectReason, tenantID string) {
	if h.onReject != nil {
		h.onReject("json", reason, tenantID)
	}
}

// RegisterHTTP mounts POST /api/v1/ingest/json and /api/v1/ingest/json/{profile_or_slug}.
func (h *Handler) RegisterHTTP(mux *http.ServeMux) {
	mux.Handle(ingestJSONPrefix, h)
	mux.Handle(ingestJSONPrefix+"/", h)
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	id, err := h.auth.AuthenticateHTTP(r)
	if err != nil {
		if errors.Is(err, auth.ErrUnauthenticated) {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		http.Error(w, "authentication error", http.StatusInternalServerError)
		return
	}
	if h.budget != nil {
		release, ok, retryAfter, reason := h.budget.AcquireWithReason(id.TenantID)
		if !ok {
			h.recordReject(reason, id.TenantID)
			budget.WriteHTTPTooManyRequests(w, retryAfter)
			return
		}
		defer release()
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	idempotencyKey, ok := parseIdempotencyKeyHeader(r.Header)
	if !ok {
		http.Error(w, "invalid Idempotency-Key header", http.StatusBadRequest)
		return
	}

	maxBytes := h.maxBodyBytes
	if maxBytes <= 0 {
		maxBytes = DefaultMaxJSONBytes
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
	rawBody, err := io.ReadAll(r.Body)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			h.recordReject(budget.ReasonBodySize, id.TenantID)
			http.Error(w, "json payload exceeds limit", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, "read request body", http.StatusBadRequest)
		return
	}

	profileKey := strings.Trim(strings.TrimPrefix(r.URL.Path, ingestJSONPrefix), "/")
	if profileKey == "" {
		profileKey = strings.TrimSpace(r.URL.Query().Get("profile"))
	}

	defaultHost := strings.TrimSpace(id.HostID)
	if defaultHost == "" {
		defaultHost = mapper.DefaultHostID
	}
	now := time.Now().UTC()

	var (
		grouped  map[string][]*ingestv1.MetricSample
		warnings []string
	)
	if profileKey == "" {
		grouped, warnings, err = mapper.FlattenGenericJSON(rawBody, defaultHost, now)
		if err != nil {
			http.Error(w, "invalid json metrics payload: "+err.Error(), http.StatusBadRequest)
			return
		}
	} else {
		if h.resolver == nil {
			http.Error(w, "profile lookup unavailable", http.StatusNotFound)
			return
		}
		compiled, resErr := h.resolver.ResolveProfile(r.Context(), id.TenantID, profileKey)
		if resErr != nil {
			if errors.Is(resErr, ErrProfileNotFound) {
				http.Error(w, "mapping profile not found", http.StatusNotFound)
				return
			}
			http.Error(w, "resolve mapping profile: "+resErr.Error(), http.StatusInternalServerError)
			return
		}
		if h.budget != nil {
			if ok, retryAfter := h.budget.AllowCPU(id.TenantID); !ok {
				h.recordReject(budget.ReasonCPUBudget, id.TenantID)
				budget.WriteHTTPTooManyRequests(w, retryAfter)
				return
			}
		}
		evalStart := time.Now()
		grouped, warnings, err = compiled.Evaluate(rawBody, defaultHost, now)
		if h.budget != nil {
			h.budget.ConsumeCPU(id.TenantID, time.Since(evalStart))
		}
		if err != nil {
			http.Error(w, "evaluate mapping profile: "+err.Error(), http.StatusBadRequest)
			return
		}
	}

	hosts := make([]string, 0, len(grouped))
	for hostID := range grouped {
		hosts = append(hosts, hostID)
	}
	sort.Strings(hosts)

	sentAt := timestamppb.New(now)
	accepted := 0
	batches := 0
	for _, hostID := range hosts {
		samples := grouped[hostID]
		if len(samples) == 0 {
			continue
		}
		env := &ingestv1.Envelope{
			TenantId:       id.TenantID,
			HostId:         hostID,
			SchemaVersion:  1,
			SentAt:         sentAt,
			IdempotencyKey: idempotencyKey,
			Payload: &ingestv1.Envelope_Metrics{
				Metrics: &ingestv1.MetricBatch{Samples: samples},
			},
		}
		if err := h.sink.Publish(r.Context(), env); err != nil {
			http.Error(w, "publish metrics: "+err.Error(), http.StatusInternalServerError)
			return
		}
		accepted += len(samples)
		batches++
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusAccepted)
	resp := map[string]any{
		"accepted": accepted,
		"batches":  batches,
	}
	if len(warnings) > 0 {
		resp["warnings"] = warnings
	}
	_ = json.NewEncoder(w).Encode(resp)
}
