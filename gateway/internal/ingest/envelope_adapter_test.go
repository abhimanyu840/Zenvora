package ingest

import (
	"strings"
	"testing"
	"time"

	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func TestNormalizeAndValidateEnvelope_LegacyCompatFallback(t *testing.T) {
	ResetCompatFallbackCount()
	const tenant = "00000000-0000-0000-0000-000000000001"
	const host = "host-legacy-01"
	sent := time.Unix(1733356800, 123456789).UTC()

	env := &ingestv1.Envelope{
		TenantId:      tenant,
		HostId:        host,
		SchemaVersion: 1,
		SentAt:        timestamppb.New(sent),
		Payload: &ingestv1.Envelope_Metrics{
			Metrics: &ingestv1.MetricBatch{},
		},
	}

	meta1, err := NormalizeAndValidateEnvelope(env, tenant, host, "batch-1", false)
	if err != nil {
		t.Fatalf("unexpected error in N-2 compat mode: %v", err)
	}
	if !meta1.UsedCompatFallback {
		t.Fatalf("expected UsedCompatFallback=true")
	}
	if meta1.TenantID != tenant {
		t.Fatalf("tenant_id = %q, want %q", meta1.TenantID, tenant)
	}
	if meta1.SourceID != host {
		t.Fatalf("source_id = %q, want %q", meta1.SourceID, host)
	}
	if meta1.CollectionMethod != "agent" {
		t.Fatalf("collection_method = %q, want %q", meta1.CollectionMethod, "agent")
	}
	if !strings.HasPrefix(meta1.IdempotencyKey, "idemp-") || len(meta1.IdempotencyKey) != len("idemp-")+32 {
		t.Fatalf("unexpected idempotency_key format: %q", meta1.IdempotencyKey)
	}
	if CompatFallbackCount() != 1 {
		t.Fatalf("compat fallback count = %d, want 1", CompatFallbackCount())
	}

	// Retry with identical envelope produces identical deterministic key.
	meta2, err := NormalizeAndValidateEnvelope(env, tenant, host, "batch-1", false)
	if err != nil {
		t.Fatalf("unexpected error on retry: %v", err)
	}
	if meta2.IdempotencyKey != meta1.IdempotencyKey {
		t.Fatalf("non-deterministic idempotency_key: got %q, want %q", meta2.IdempotencyKey, meta1.IdempotencyKey)
	}
	if CompatFallbackCount() != 2 {
		t.Fatalf("compat fallback count = %d, want 2", CompatFallbackCount())
	}
}

func TestNormalizeAndValidateEnvelope_TenantMismatchFailClosed(t *testing.T) {
	const authTenant = "00000000-0000-0000-0000-000000000001"
	const spoofTenant = "00000000-0000-0000-0000-000000000002"
	env := &ingestv1.Envelope{
		TenantId:      spoofTenant,
		HostId:        "host-1",
		SchemaVersion: 1,
	}

	for _, strict := range []bool{false, true} {
		_, err := NormalizeAndValidateEnvelope(env, authTenant, "host-1", "b1", strict)
		if status.Code(err) != codes.PermissionDenied {
			t.Fatalf("strict=%v: got code %v, want PermissionDenied", strict, status.Code(err))
		}
		if !strings.Contains(err.Error(), "TENANT_MISMATCH") {
			t.Fatalf("strict=%v: error %q missing TENANT_MISMATCH", strict, err.Error())
		}
	}
}

func TestNormalizeAndValidateEnvelope_StrictRejectsMissingFields(t *testing.T) {
	const tenant = "00000000-0000-0000-0000-000000000001"
	env := &ingestv1.Envelope{
		TenantId:      tenant,
		HostId:        "host-1",
		SchemaVersion: 1,
	}

	_, err := NormalizeAndValidateEnvelope(env, tenant, "host-1", "b1", true)
	if status.Code(err) != codes.InvalidArgument {
		t.Fatalf("got code %v, want InvalidArgument", status.Code(err))
	}
}

func TestNormalizeAndValidateEnvelope_EmptyAuthTenantRejected(t *testing.T) {
	env := &ingestv1.Envelope{
		TenantId: "t1",
		HostId:   "h1",
	}
	_, err := NormalizeAndValidateEnvelope(env, "", "h1", "b1", false)
	if status.Code(err) != codes.Unauthenticated {
		t.Fatalf("got code %v, want Unauthenticated", status.Code(err))
	}
}

func TestDeterministicIdempotencyKey_StabilityAndDiscrimination(t *testing.T) {
	k1 := DeterministicIdempotencyKey("t1", "h1", "b1", 1000, "metrics")
	k2 := DeterministicIdempotencyKey("t1", "h1", "b1", 1000, "metrics")
	k3 := DeterministicIdempotencyKey("t1", "h1", "b2", 1000, "metrics")
	k4 := DeterministicIdempotencyKey("t2", "h1", "b1", 1000, "metrics")
	k5 := DeterministicIdempotencyKey("t1", "h1", "b1", 1000, "logs")

	if k1 != k2 {
		t.Fatalf("expected identical keys for identical inputs: %q != %q", k1, k2)
	}
	for name, other := range map[string]string{"batch": k3, "tenant": k4, "payload": k5} {
		if k1 == other {
			t.Fatalf("expected distinct key when %s differs, both %q", name, k1)
		}
	}
}

func TestStrictModeFromEnv_DefaultFalse(t *testing.T) {
	t.Setenv("ENVELOPE_STRICT_MODE", "")
	if StrictModeFromEnv() {
		t.Fatalf("expected default StrictModeFromEnv() == false")
	}
	t.Setenv("ENVELOPE_STRICT_MODE", "true")
	if !StrictModeFromEnv() {
		t.Fatalf("expected StrictModeFromEnv() == true")
	}
	t.Setenv("ENVELOPE_STRICT_MODE", "invalid")
	if StrictModeFromEnv() {
		t.Fatalf("expected invalid ENVELOPE_STRICT_MODE to fall back to false")
	}
}
