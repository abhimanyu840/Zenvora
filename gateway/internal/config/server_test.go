package config

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"net/url"
	"testing"

	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/peer"
	"google.golang.org/grpc/status"
)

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

func TestPullConfigAuthAndETag(t *testing.T) {
	const tenantA = "00000000-0000-0000-0000-000000000001"
	const tenantB = "00000000-0000-0000-0000-000000000002"
	const hostA = "dev-host-01"

	srv := NewServer(nil)

	t.Run("unauthenticated rejected", func(t *testing.T) {
		_, err := srv.PullConfig(context.Background(), &ingestv1.PullConfigRequest{
			TenantId: tenantA,
			HostId:   hostA,
		})
		if status.Code(err) != codes.Unauthenticated {
			t.Fatalf("got code %v, want Unauthenticated", status.Code(err))
		}
	})

	t.Run("tenant mismatch rejected", func(t *testing.T) {
		ctx := mTLSPeerCtx(tenantA, hostA)
		_, err := srv.PullConfig(ctx, &ingestv1.PullConfigRequest{
			TenantId: tenantB,
			HostId:   hostA,
		})
		if status.Code(err) != codes.PermissionDenied {
			t.Fatalf("got code %v, want PermissionDenied", status.Code(err))
		}
	})

	t.Run("returns config and unchanged on matching ETag", func(t *testing.T) {
		ctx := mTLSPeerCtx(tenantA, hostA)
		resp, err := srv.PullConfig(ctx, &ingestv1.PullConfigRequest{
			TenantId: tenantA,
			HostId:   hostA,
		})
		if err != nil {
			t.Fatalf("PullConfig failed: %v", err)
		}
		if resp.GetUnchanged() {
			t.Fatal("expected unchanged=false on initial pull")
		}
		if resp.GetEtag() == "" || len(resp.GetConfigJson()) == 0 {
			t.Fatalf("expected non-empty etag and config_json, got %+v", resp)
		}

		resp2, err := srv.PullConfig(ctx, &ingestv1.PullConfigRequest{
			TenantId:    tenantA,
			HostId:      hostA,
			CurrentEtag: resp.GetEtag(),
		})
		if err != nil {
			t.Fatalf("PullConfig with etag failed: %v", err)
		}
		if !resp2.GetUnchanged() {
			t.Fatal("expected unchanged=true when current_etag matches")
		}
		if len(resp2.GetConfigJson()) != 0 {
			t.Fatalf("expected empty config_json when unchanged=true, got %d bytes", len(resp2.GetConfigJson()))
		}
	})
}
