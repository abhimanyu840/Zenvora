package ingest

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// EnvelopeCompatFallbackTotal counts envelopes normalized via N-2 compatibility
// fallbacks (exposed as envelope_compat_fallback_total).
var EnvelopeCompatFallbackTotal atomic.Uint64

// CompatFallbackCount returns the current envelope_compat_fallback_total count.
func CompatFallbackCount() uint64 {
	return EnvelopeCompatFallbackTotal.Load()
}

// ResetCompatFallbackCount zeroes envelope_compat_fallback_total (for tests).
func ResetCompatFallbackCount() {
	EnvelopeCompatFallbackTotal.Store(0)
}

// CanonicalMeta holds the normalized canonical envelope metadata produced by
// the N-2 dual-accept adapter (ADR-008, ADR-014).
type CanonicalMeta struct {
	TenantID              string
	SourceID              string
	SourceInstanceID      string
	CollectionMethod      string
	IdempotencyKey        string
	ObservedAt            time.Time
	CollectedAt           time.Time
	MappingProfileVersion string
	UsedCompatFallback    bool
}

// StrictModeFromEnv reads ENVELOPE_STRICT_MODE (defaults to false for N-2
// rollback safety).
func StrictModeFromEnv() bool {
	v := strings.TrimSpace(os.Getenv("ENVELOPE_STRICT_MODE"))
	if v == "" {
		return false
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		return false
	}
	return b
}

// DeterministicIdempotencyKey computes a stable SHA-256 hex-prefixed
// idempotency key (`idemp-<32 hex>`) over the tuple
// (tenantID, sourceID, batchID, sentAtUnixNano, payloadType) so retries
// produce identical keys.
func DeterministicIdempotencyKey(tenantID, sourceID, batchID string, sentAtUnixNano int64, payloadType string) string {
	h := sha256.New()
	_, _ = fmt.Fprintf(h, "%s\x00%s\x00%s\x00%d\x00%s", tenantID, sourceID, batchID, sentAtUnixNano, payloadType)
	sum := h.Sum(nil)
	return "idemp-" + hex.EncodeToString(sum[:16])
}

func payloadTypeName(env *ingestv1.Envelope) string {
	switch env.GetPayload().(type) {
	case *ingestv1.Envelope_Metrics:
		return "metrics"
	case *ingestv1.Envelope_Logs:
		return "logs"
	case *ingestv1.Envelope_Events:
		return "events"
	case *ingestv1.Envelope_Heartbeat:
		return "heartbeat"
	default:
		return "unknown"
	}
}

// NormalizeAndValidateEnvelope derives tenant_id exclusively from authTenantID,
// rejects spoofed payload tenant_id mismatches with TENANT_MISMATCH
// (codes.PermissionDenied) regardless of strict mode, and applies N-2 defaults
// when strict == false.
//
// Caveat: until `buf generate` regenerates proto/gen/go/zenvora/ingest/v1/ingest.pb.go
// in Linux CI, the additive proto getters (source_id, source_instance_id,
// collection_method, observed_at, collected_at, idempotency_key,
// mapping_profile_version) are not yet present on *ingestv1.Envelope. Do NOT
// enable ENVELOPE_STRICT_MODE=true until buf generate + getter wiring land.
func NormalizeAndValidateEnvelope(env *ingestv1.Envelope, authTenantID, authHostID, batchID string, strict bool) (CanonicalMeta, error) {
	if authTenantID == "" {
		return CanonicalMeta{}, status.Error(codes.Unauthenticated, "authenticated tenant_id is required")
	}
	if env == nil {
		return CanonicalMeta{}, status.Error(codes.InvalidArgument, "envelope is required")
	}
	if env.GetTenantId() != authTenantID {
		return CanonicalMeta{}, status.Errorf(codes.PermissionDenied, "TENANT_MISMATCH: envelope tenant_id %q does not match authenticated tenant %q", env.GetTenantId(), authTenantID)
	}

	// TODO(buf-gen): read env.GetSourceId(), env.GetSourceInstanceId(),
	// env.GetCollectionMethod(), env.GetObservedAt(), env.GetCollectedAt(),
	// env.GetIdempotencyKey(), and env.GetMappingProfileVersion() once
	// `buf generate` updates proto/gen/go/zenvora/ingest/v1/ingest.pb.go.
	var (
		sourceID              string
		sourceInstanceID      string
		collectionMethod      string
		idempotencyKey        string
		mappingProfileVersion string
		observedAt            time.Time
		collectedAt           time.Time
	)

	var missing []string
	if sourceID == "" {
		missing = append(missing, "source_id")
	}
	if collectionMethod == "" {
		missing = append(missing, "collection_method")
	}
	if idempotencyKey == "" {
		missing = append(missing, "idempotency_key")
	}

	if strict && len(missing) > 0 {
		return CanonicalMeta{}, status.Errorf(codes.InvalidArgument, "missing required canonical envelope fields in strict mode: %s", strings.Join(missing, ", "))
	}

	usedFallback := false
	if sourceID == "" {
		if authHostID != "" {
			sourceID = authHostID
		} else {
			sourceID = env.GetHostId()
		}
		usedFallback = true
	}
	if collectionMethod == "" {
		collectionMethod = "agent"
		usedFallback = true
	}

	var sentAtUnixNano int64
	if ts := env.GetSentAt(); ts != nil {
		sentAtUnixNano = ts.AsTime().UnixNano()
		if observedAt.IsZero() {
			observedAt = ts.AsTime().UTC()
		}
	}
	if collectedAt.IsZero() {
		collectedAt = time.Now().UTC()
	}

	if idempotencyKey == "" {
		idempotencyKey = DeterministicIdempotencyKey(authTenantID, sourceID, batchID, sentAtUnixNano, payloadTypeName(env))
		usedFallback = true
	}

	if usedFallback {
		EnvelopeCompatFallbackTotal.Add(1)
	}

	return CanonicalMeta{
		TenantID:              authTenantID,
		SourceID:              sourceID,
		SourceInstanceID:      sourceInstanceID,
		CollectionMethod:      collectionMethod,
		IdempotencyKey:        idempotencyKey,
		ObservedAt:            observedAt,
		CollectedAt:           collectedAt,
		MappingProfileVersion: mappingProfileVersion,
		UsedCompatFallback:    usedFallback,
	}, nil
}
