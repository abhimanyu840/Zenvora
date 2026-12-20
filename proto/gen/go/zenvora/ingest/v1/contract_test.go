package ingestv1

import (
	"testing"
	"time"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func TestEnvelopeContract(t *testing.T) {
	now := timestamppb.New(time.Unix(1733356800, 0).UTC())
	original := &Envelope{
		TenantId:      "00000000-0000-0000-0000-000000000001",
		HostId:        "host-dev-01",
		SchemaVersion: 1,
		SentAt:        now,
		Payload: &Envelope_Metrics{
			Metrics: &MetricBatch{
				Samples: []*MetricSample{
					{
						MetricName: "cpu.usage_pct",
						Unit:       "percent",
						Kind:       MetricKind_METRIC_KIND_GAUGE,
						Labels: map[string]string{
							"core": "all",
						},
						Timestamp: now,
						Value:     42.5,
					},
				},
			},
		},
	}

	raw, err := proto.Marshal(original)
	if err != nil {
		t.Fatalf("proto.Marshal failed: %v", err)
	}

	var decoded Envelope
	if err := proto.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("proto.Unmarshal failed: %v", err)
	}

	if decoded.GetTenantId() != original.GetTenantId() {
		t.Fatalf("tenant_id mismatch: got %q, want %q", decoded.GetTenantId(), original.GetTenantId())
	}
	if decoded.GetHostId() != original.GetHostId() {
		t.Fatalf("host_id mismatch: got %q, want %q", decoded.GetHostId(), original.GetHostId())
	}
	if decoded.GetSchemaVersion() != original.GetSchemaVersion() {
		t.Fatalf("schema_version mismatch: got %d, want %d", decoded.GetSchemaVersion(), original.GetSchemaVersion())
	}
	if !decoded.GetSentAt().AsTime().Equal(original.GetSentAt().AsTime()) {
		t.Fatalf("sent_at mismatch: got %v, want %v", decoded.GetSentAt().AsTime(), original.GetSentAt().AsTime())
	}

	samples := decoded.GetMetrics().GetSamples()
	if len(samples) != 1 {
		t.Fatalf("samples count mismatch: got %d, want 1", len(samples))
	}
	if samples[0].GetMetricName() != "cpu.usage_pct" {
		t.Fatalf("metric_name mismatch: got %q, want %q", samples[0].GetMetricName(), "cpu.usage_pct")
	}
	if samples[0].GetKind() != MetricKind_METRIC_KIND_GAUGE {
		t.Fatalf("kind mismatch: got %v, want %v", samples[0].GetKind(), MetricKind_METRIC_KIND_GAUGE)
	}
	if samples[0].GetValue() != 42.5 {
		t.Fatalf("value mismatch: got %v, want 42.5", samples[0].GetValue())
	}
	if samples[0].GetLabels()["core"] != "all" {
		t.Fatalf("label mismatch: got %q, want %q", samples[0].GetLabels()["core"], "all")
	}
}

func TestServiceInterfacesCompile(t *testing.T) {
	var _ IngestServiceClient
	var _ IngestServiceServer
	var _ ConfigServiceClient
	var _ ConfigServiceServer
}
