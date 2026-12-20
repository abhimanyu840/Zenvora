package ingest

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"net/url"
	"testing"

	"github.com/abhimanyu840/Zenvora/gateway/internal/budget"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/peer"
	"google.golang.org/grpc/status"
)

type spySink struct {
	published []*ingestv1.Envelope
	err       error
}

func (s *spySink) Publish(_ context.Context, env *ingestv1.Envelope) error {
	if s.err != nil {
		return s.err
	}
	s.published = append(s.published, env)
	return nil
}

func (s *spySink) Close() error { return nil }

func mTLSPeerCtx(tenantID, hostID string) context.Context {
	u, _ := url.Parse("spiffe://zenvora/tenant/" + tenantID + "/host/" + hostID)
	cert := &x509.Certificate{URIs: []*url.URL{u}}
	tlsInfo := credentials.TLSInfo{
		State: tls.ConnectionState{
			VerifiedChains: [][]*x509.Certificate{{cert}},
		},
	}
	return peer.NewContext(context.Background(), &peer.Peer{AuthInfo: tlsInfo})
}

func TestIngestBatchAuthAndPublish(t *testing.T) {
	const tenantA = "00000000-0000-0000-0000-000000000001"
	const tenantB = "00000000-0000-0000-0000-000000000002"
	const hostA = "dev-host-01"

	t.Run("unauthenticated request is rejected before Sink.Publish", func(t *testing.T) {
		spy := &spySink{}
		srv := NewServer(spy)

		_, err := srv.IngestBatch(context.Background(), &ingestv1.IngestBatchRequest{
			BatchId: "b1",
			Envelope: &ingestv1.Envelope{
				TenantId: tenantA,
				HostId:   hostA,
			},
		})
		if status.Code(err) != codes.Unauthenticated {
			t.Fatalf("got code %v, want Unauthenticated", status.Code(err))
		}
		if len(spy.published) != 0 {
			t.Fatalf("expected 0 published envelopes, got %d", len(spy.published))
		}
	})

	t.Run("tenant mismatch is rejected before Sink.Publish", func(t *testing.T) {
		spy := &spySink{}
		srv := NewServer(spy)

		ctx := mTLSPeerCtx(tenantA, hostA)
		_, err := srv.IngestBatch(ctx, &ingestv1.IngestBatchRequest{
			BatchId: "b2",
			Envelope: &ingestv1.Envelope{
				TenantId: tenantB,
				HostId:   hostA,
			},
		})
		if status.Code(err) != codes.PermissionDenied {
			t.Fatalf("got code %v, want PermissionDenied", status.Code(err))
		}
		if len(spy.published) != 0 {
			t.Fatalf("expected 0 published envelopes, got %d", len(spy.published))
		}
	})

	t.Run("valid mTLS SAN publishes envelope and returns accepted_count", func(t *testing.T) {
		spy := &spySink{}
		srv := NewServer(spy)

		ctx := mTLSPeerCtx(tenantA, hostA)
		resp, err := srv.IngestBatch(ctx, &ingestv1.IngestBatchRequest{
			BatchId: "b3",
			Envelope: &ingestv1.Envelope{
				TenantId: tenantA,
				HostId:   hostA,
				Payload: &ingestv1.Envelope_Metrics{
					Metrics: &ingestv1.MetricBatch{
						Samples: []*ingestv1.MetricSample{
							{MetricName: "system.cpu.utilization", Value: 0.35},
							{MetricName: "system.memory.utilization", Value: 0.62},
						},
					},
				},
			},
		})
		if err != nil {
			t.Fatalf("IngestBatch failed: %v", err)
		}
		if resp.GetBatchId() != "b3" || resp.GetAcceptedCount() != 2 {
			t.Fatalf("unexpected response: %+v", resp)
		}
		if len(spy.published) != 1 {
			t.Fatalf("expected 1 published envelope, got %d", len(spy.published))
		}
	})

	t.Run("oversized batch is rejected with ResourceExhausted", func(t *testing.T) {
		spy := &spySink{}
		srv := NewServer(spy)

		samples := make([]*ingestv1.MetricSample, MaxSamplesPerBatch+1)
		for i := range samples {
			samples[i] = &ingestv1.MetricSample{MetricName: "m", Value: 1}
		}

		ctx := mTLSPeerCtx(tenantA, hostA)
		_, err := srv.IngestBatch(ctx, &ingestv1.IngestBatchRequest{
			BatchId: "b4",
			Envelope: &ingestv1.Envelope{
				TenantId: tenantA,
				HostId:   hostA,
				Payload: &ingestv1.Envelope_Metrics{
					Metrics: &ingestv1.MetricBatch{Samples: samples},
				},
			},
		})
		if status.Code(err) != codes.ResourceExhausted {
			t.Fatalf("got code %v, want ResourceExhausted", status.Code(err))
		}
		if len(spy.published) != 0 {
			t.Fatalf("expected 0 published envelopes, got %d", len(spy.published))
		}
	})

	t.Run("accepts LogBatch and EventBatch payloads", func(t *testing.T) {
		spy := &spySink{}
		srv := NewServer(spy)
		ctx := mTLSPeerCtx(tenantA, hostA)

		resp, err := srv.IngestBatch(ctx, &ingestv1.IngestBatchRequest{
			BatchId: "b-logs",
			Envelope: &ingestv1.Envelope{
				TenantId: tenantA,
				HostId:   hostA,
				Payload: &ingestv1.Envelope_Logs{
					Logs: &ingestv1.LogBatch{
						Records: []*ingestv1.LogRecord{
							{Body: "line 1"},
							{Body: "line 2"},
						},
					},
				},
			},
		})
		if err != nil {
			t.Fatalf("IngestBatch logs failed: %v", err)
		}
		if resp.GetAcceptedCount() != 1 {
			t.Fatalf("got accepted_count %d, want 1", resp.GetAcceptedCount())
		}

		resp2, err := srv.IngestBatch(ctx, &ingestv1.IngestBatchRequest{
			BatchId: "b-events",
			Envelope: &ingestv1.Envelope{
				TenantId: tenantA,
				HostId:   hostA,
				Payload: &ingestv1.Envelope_Events{
					Events: &ingestv1.EventBatch{
						Events: []*ingestv1.EventRecord{
							{EventId: "e1", Summary: "up"},
						},
					},
				},
			},
		})
		if err != nil {
			t.Fatalf("IngestBatch events failed: %v", err)
		}
		if resp2.GetAcceptedCount() != 1 {
			t.Fatalf("got accepted_count %d, want 1", resp2.GetAcceptedCount())
		}
		if len(spy.published) != 2 {
			t.Fatalf("expected 2 published envelopes, got %d", len(spy.published))
		}
	})
}

func TestIngestBatchBudgetEnforcementPostAuth(t *testing.T) {
	const tenantA = "00000000-0000-0000-0000-000000000001"
	const hostA = "agent-01"

	spy := &spySink{}
	srv := NewServer(spy)
	lim := budget.NewLimiter(budget.Config{
		RequestsPerSecond: 1,
		Burst:             1,
		MaxInFlight:       4,
		MaxTenants:        100,
		RetryAfterSeconds: 1,
	})
	srv.SetBudgetLimiter(lim)

	var gotProfile, gotTenant string
	var gotReason budget.RejectReason
	var rejects int
	srv.SetRejectCallback(func(profile string, reason budget.RejectReason, tenantID string) {
		rejects++
		gotProfile = profile
		gotReason = reason
		gotTenant = tenantID
	})

	req := &ingestv1.IngestBatchRequest{
		BatchId: "b-budget",
		Envelope: &ingestv1.Envelope{
			TenantId: tenantA,
			HostId:   hostA,
			Payload: &ingestv1.Envelope_Metrics{
				Metrics: &ingestv1.MetricBatch{
					Samples: []*ingestv1.MetricSample{{MetricName: "cpu", Value: 0.5}},
				},
			},
		},
	}

	// Unauthenticated request must fail with Unauthenticated BEFORE consuming budget.
	_, err := srv.IngestBatch(context.Background(), req)
	if status.Code(err) != codes.Unauthenticated {
		t.Fatalf("unauth code = %v, want Unauthenticated", status.Code(err))
	}
	if rejects != 0 {
		t.Fatalf("expected 0 budget rejects on unauthenticated request, got %d", rejects)
	}

	// First authenticated request consumes the single burst token and succeeds.
	ctx := mTLSPeerCtx(tenantA, hostA)
	if _, err := srv.IngestBatch(ctx, req); err != nil {
		t.Fatalf("first authenticated request failed: %v", err)
	}

	// Second authenticated request hits ResourceExhausted and invokes reject callback.
	_, err = srv.IngestBatch(ctx, req)
	if status.Code(err) != codes.ResourceExhausted {
		t.Fatalf("second request code = %v, want ResourceExhausted", status.Code(err))
	}
	if rejects != 1 || gotProfile != "agent" || gotReason != budget.ReasonRPS || gotTenant != tenantA {
		t.Fatalf("unexpected reject callback: count=%d profile=%q reason=%q tenant=%q", rejects, gotProfile, gotReason, gotTenant)
	}
	if len(spy.published) != 1 {
		t.Fatalf("expected 1 published envelope, got %d", len(spy.published))
	}
}
