package promwrite

import (
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/abhimanyu840/Zenvora/gateway/internal/auth"
	"github.com/abhimanyu840/Zenvora/gateway/internal/budget"
	"github.com/abhimanyu840/Zenvora/gateway/internal/sink"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/golang/snappy"
	"google.golang.org/protobuf/encoding/protowire"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	// DefaultMaxCompressedBytes caps compressed remote-write HTTP bodies at 16 MiB.
	DefaultMaxCompressedBytes int64 = 16 << 20
	// DefaultMaxDecompressedBytes caps Snappy-decompressed payloads at 64 MiB.
	DefaultMaxDecompressedBytes int64 = 64 << 20

	defaultHostID = "prometheus-remote"
)

// Handler handles Prometheus remote-write (POST /api/v1/write) requests.
type Handler struct {
	auth                 *auth.DualAuthenticator
	sink                 sink.Sink
	budget               *budget.Limiter
	onReject             budget.RejectFunc
	maxCompressedBytes   int64
	maxDecompressedBytes int64
}

// NewHandler constructs a Prometheus remote-write Handler.
func NewHandler(authenticator *auth.DualAuthenticator, s sink.Sink) *Handler {
	return &Handler{
		auth:                 authenticator,
		sink:                 s,
		maxCompressedBytes:   DefaultMaxCompressedBytes,
		maxDecompressedBytes: DefaultMaxDecompressedBytes,
	}
}

// SetBudgetLimiter attaches an optional per-tenant rate/concurrency limiter
// evaluated post-authentication using Identity.TenantID.
func (h *Handler) SetBudgetLimiter(l *budget.Limiter) {
	h.budget = l
}

// SetMaxCompressedBytes overrides the maximum allowed compressed HTTP body size in bytes.
// Non-positive values are ignored.
func (h *Handler) SetMaxCompressedBytes(n int64) {
	if n > 0 {
		h.maxCompressedBytes = n
	}
}

// SetRejectCallback attaches an optional callback notified on budget and body-size rejections.
func (h *Handler) SetRejectCallback(fn budget.RejectFunc) {
	h.onReject = fn
}

func (h *Handler) recordReject(reason budget.RejectReason, tenantID string) {
	if h.onReject != nil {
		h.onReject("promwrite", reason, tenantID)
	}
}

// RegisterHTTP mounts POST /api/v1/write on mux.
func (h *Handler) RegisterHTTP(mux *http.ServeMux) {
	mux.Handle("/api/v1/write", h)
}

// ServeHTTP authenticates, Snappy-decompresses, decodes WriteRequest, and
// publishes grouped Envelope_Metrics batches to sink.Sink.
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

	maxComp := h.maxCompressedBytes
	if maxComp <= 0 {
		maxComp = DefaultMaxCompressedBytes
	}
	maxDecomp := h.maxDecompressedBytes
	if maxDecomp <= 0 {
		maxDecomp = DefaultMaxDecompressedBytes
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxComp)
	compressed, err := io.ReadAll(r.Body)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			h.recordReject(budget.ReasonBodySize, id.TenantID)
			http.Error(w, "compressed request body too large", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, "read request body", http.StatusBadRequest)
		return
	}

	decodedLen, err := snappy.DecodedLen(compressed)
	if err != nil {
		http.Error(w, "corrupt snappy input: "+err.Error(), http.StatusBadRequest)
		return
	}
	if decodedLen < 0 || int64(decodedLen) > maxDecomp {
		http.Error(w, "decompressed payload exceeds limit", http.StatusRequestEntityTooLarge)
		return
	}

	raw, err := snappy.Decode(make([]byte, decodedLen), compressed)
	if err != nil {
		http.Error(w, "corrupt snappy input: "+err.Error(), http.StatusBadRequest)
		return
	}
	if int64(len(raw)) > maxDecomp {
		http.Error(w, "decompressed payload exceeds limit", http.StatusRequestEntityTooLarge)
		return
	}

	seriesList, err := decodeWriteRequest(raw)
	if err != nil {
		http.Error(w, "invalid prometheus WriteRequest: "+err.Error(), http.StatusBadRequest)
		return
	}

	grouped := make(map[string][]*ingestv1.MetricSample)
	var hostOrder []string

	for _, ts := range seriesList {
		if len(ts.samples) == 0 {
			continue
		}
		metricName, hostID, labels := extractSeriesMetadata(ts.labels, id.HostID)
		if metricName == "" {
			continue
		}
		if _, exists := grouped[hostID]; !exists {
			hostOrder = append(hostOrder, hostID)
		}
		for _, smp := range ts.samples {
			tsProto := timestamppb.Now()
			if smp.timestampMs > 0 {
				tsProto = timestamppb.New(time.UnixMilli(smp.timestampMs).UTC())
			}
			grouped[hostID] = append(grouped[hostID], &ingestv1.MetricSample{
				MetricName: metricName,
				Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
				Labels:     labels,
				Timestamp:  tsProto,
				Value:      smp.value,
			})
		}
	}

	now := timestamppb.Now()
	for _, hostID := range hostOrder {
		samples := grouped[hostID]
		env := &ingestv1.Envelope{
			TenantId:      id.TenantID,
			HostId:        hostID,
			SchemaVersion: 1,
			SentAt:        now,
			Payload: &ingestv1.Envelope_Metrics{
				Metrics: &ingestv1.MetricBatch{Samples: samples},
			},
		}
		if err := h.sink.Publish(r.Context(), env); err != nil {
			http.Error(w, "publish metrics: "+err.Error(), http.StatusInternalServerError)
			return
		}
	}

	w.WriteHeader(http.StatusNoContent)
}

type promLabel struct {
	name  string
	value string
}

type promSample struct {
	value       float64
	timestampMs int64
}

type promTimeSeries struct {
	labels  []promLabel
	samples []promSample
}

func decodeWriteRequest(b []byte) ([]promTimeSeries, error) {
	var out []promTimeSeries
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return nil, fmt.Errorf("consume WriteRequest tag: %w", protowire.ParseError(n))
		}
		b = b[n:]

		if num == 1 && typ == protowire.BytesType {
			rawTS, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return nil, fmt.Errorf("consume TimeSeries bytes: %w", protowire.ParseError(m))
			}
			b = b[m:]
			ts, err := decodeTimeSeries(rawTS)
			if err != nil {
				return nil, err
			}
			out = append(out, ts)
			continue
		}

		m := protowire.ConsumeFieldValue(num, typ, b)
		if m < 0 {
			return nil, fmt.Errorf("skip WriteRequest field %d: %w", num, protowire.ParseError(m))
		}
		b = b[m:]
	}
	return out, nil
}

func decodeTimeSeries(b []byte) (promTimeSeries, error) {
	var ts promTimeSeries
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return ts, fmt.Errorf("consume TimeSeries tag: %w", protowire.ParseError(n))
		}
		b = b[n:]

		switch {
		case num == 1 && typ == protowire.BytesType:
			rawLbl, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return ts, fmt.Errorf("consume Label bytes: %w", protowire.ParseError(m))
			}
			b = b[m:]
			lbl, err := decodeLabel(rawLbl)
			if err != nil {
				return ts, err
			}
			ts.labels = append(ts.labels, lbl)
		case num == 2 && typ == protowire.BytesType:
			rawSmp, m := protowire.ConsumeBytes(b)
			if m < 0 {
				return ts, fmt.Errorf("consume Sample bytes: %w", protowire.ParseError(m))
			}
			b = b[m:]
			smp, err := decodeSample(rawSmp)
			if err != nil {
				return ts, err
			}
			ts.samples = append(ts.samples, smp)
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return ts, fmt.Errorf("skip TimeSeries field %d: %w", num, protowire.ParseError(m))
			}
			b = b[m:]
		}
	}
	return ts, nil
}

func decodeLabel(b []byte) (promLabel, error) {
	var lbl promLabel
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return lbl, fmt.Errorf("consume Label tag: %w", protowire.ParseError(n))
		}
		b = b[n:]

		switch {
		case num == 1 && typ == protowire.BytesType:
			v, m := protowire.ConsumeString(b)
			if m < 0 {
				return lbl, fmt.Errorf("consume Label.name: %w", protowire.ParseError(m))
			}
			b = b[m:]
			lbl.name = v
		case num == 2 && typ == protowire.BytesType:
			v, m := protowire.ConsumeString(b)
			if m < 0 {
				return lbl, fmt.Errorf("consume Label.value: %w", protowire.ParseError(m))
			}
			b = b[m:]
			lbl.value = v
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return lbl, fmt.Errorf("skip Label field %d: %w", num, protowire.ParseError(m))
			}
			b = b[m:]
		}
	}
	return lbl, nil
}

func decodeSample(b []byte) (promSample, error) {
	var smp promSample
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return smp, fmt.Errorf("consume Sample tag: %w", protowire.ParseError(n))
		}
		b = b[n:]

		switch {
		case num == 1 && typ == protowire.Fixed64Type:
			v, m := protowire.ConsumeFixed64(b)
			if m < 0 {
				return smp, fmt.Errorf("consume Sample.value: %w", protowire.ParseError(m))
			}
			b = b[m:]
			smp.value = math.Float64frombits(v)
		case num == 2 && typ == protowire.VarintType:
			v, m := protowire.ConsumeVarint(b)
			if m < 0 {
				return smp, fmt.Errorf("consume Sample.timestamp: %w", protowire.ParseError(m))
			}
			b = b[m:]
			smp.timestampMs = int64(v)
		default:
			m := protowire.ConsumeFieldValue(num, typ, b)
			if m < 0 {
				return smp, fmt.Errorf("skip Sample field %d: %w", num, protowire.ParseError(m))
			}
			b = b[m:]
		}
	}
	return smp, nil
}

func extractSeriesMetadata(labels []promLabel, fallbackHostID string) (metricName string, hostID string, remaining map[string]string) {
	remaining = make(map[string]string, len(labels))
	var instanceVal, hostVal, hostNameVal string
	for _, lbl := range labels {
		switch lbl.name {
		case "":
			continue
		case "__name__":
			metricName = lbl.value
		case "instance":
			instanceVal = lbl.value
			remaining[lbl.name] = lbl.value
		case "host":
			hostVal = lbl.value
			remaining[lbl.name] = lbl.value
		case "host_name":
			hostNameVal = lbl.value
			remaining[lbl.name] = lbl.value
		default:
			remaining[lbl.name] = lbl.value
		}
	}

	for _, candidate := range []string{instanceVal, hostVal, hostNameVal, fallbackHostID} {
		if v := strings.TrimSpace(candidate); v != "" {
			hostID = v
			break
		}
	}
	if hostID == "" {
		hostID = defaultHostID
	}
	return metricName, hostID, remaining
}
