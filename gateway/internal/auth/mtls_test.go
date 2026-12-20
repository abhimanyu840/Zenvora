package auth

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

func peerCtxWithURI(rawURI string) context.Context {
	var uris []*url.URL
	if rawURI != "" {
		u, _ := url.Parse(rawURI)
		uris = append(uris, u)
	}
	cert := &x509.Certificate{URIs: uris}
	tlsInfo := credentials.TLSInfo{
		State: tls.ConnectionState{
			VerifiedChains: [][]*x509.Certificate{{cert}},
		},
	}
	return peer.NewContext(context.Background(), &peer.Peer{AuthInfo: tlsInfo})
}

func TestParseSpiffeSAN(t *testing.T) {
	t.Run("valid SAN URI", func(t *testing.T) {
		u, _ := url.Parse("spiffe://zenvora/tenant/00000000-0000-0000-0000-000000000001/host/dev-host-01")
		tenantID, hostID, err := ParseSpiffeSAN(&x509.Certificate{URIs: []*url.URL{u}})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if tenantID != "00000000-0000-0000-0000-000000000001" {
			t.Fatalf("got tenantID=%q, want 00000000-0000-0000-0000-000000000001", tenantID)
		}
		if hostID != "dev-host-01" {
			t.Fatalf("got hostID=%q, want dev-host-01", hostID)
		}
	})

	t.Run("malformed SAN URIs", func(t *testing.T) {
		cases := []string{
			"",
			"https://zenvora/tenant/00000000-0000-0000-0000-000000000001/host/dev-host-01",
			"spiffe://other/tenant/00000000-0000-0000-0000-000000000001/host/dev-host-01",
			"spiffe://zenvora/tenant/not-a-uuid/host/dev-host-01",
			"spiffe://zenvora/tenant/00000000-0000-0000-0000-000000000001/host/",
			"spiffe://zenvora/wrong/path",
		}
		for _, raw := range cases {
			var uris []*url.URL
			if raw != "" {
				u, _ := url.Parse(raw)
				uris = append(uris, u)
			}
			if _, _, err := ParseSpiffeSAN(&x509.Certificate{URIs: uris}); err == nil {
				t.Errorf("expected error for SAN URI %q, got nil", raw)
			}
		}
	})
}

func TestAuthorizeEnvelope(t *testing.T) {
	const tenantA = "00000000-0000-0000-0000-000000000001"
	const tenantB = "00000000-0000-0000-0000-000000000002"
	const hostA = "dev-host-01"

	t.Run("valid SAN and matching envelope", func(t *testing.T) {
		ctx := peerCtxWithURI("spiffe://zenvora/tenant/" + tenantA + "/host/" + hostA)
		gotTenant, gotHost, err := AuthorizeEnvelope(ctx, &ingestv1.Envelope{
			TenantId: tenantA,
			HostId:   hostA,
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if gotTenant != tenantA || gotHost != hostA {
			t.Fatalf("got (%q, %q), want (%q, %q)", gotTenant, gotHost, tenantA, hostA)
		}
	})

	t.Run("missing peer returns Unauthenticated", func(t *testing.T) {
		_, _, err := AuthorizeEnvelope(context.Background(), &ingestv1.Envelope{
			TenantId: tenantA,
			HostId:   hostA,
		})
		if status.Code(err) != codes.Unauthenticated {
			t.Fatalf("got code %v, want Unauthenticated", status.Code(err))
		}
	})

	t.Run("malformed SAN returns Unauthenticated", func(t *testing.T) {
		ctx := peerCtxWithURI("spiffe://zenvora/tenant/invalid/host/dev-host-01")
		_, _, err := AuthorizeEnvelope(ctx, &ingestv1.Envelope{
			TenantId: tenantA,
			HostId:   hostA,
		})
		if status.Code(err) != codes.Unauthenticated {
			t.Fatalf("got code %v, want Unauthenticated", status.Code(err))
		}
	})

	t.Run("tenant_id mismatch returns PermissionDenied", func(t *testing.T) {
		ctx := peerCtxWithURI("spiffe://zenvora/tenant/" + tenantA + "/host/" + hostA)
		_, _, err := AuthorizeEnvelope(ctx, &ingestv1.Envelope{
			TenantId: tenantB,
			HostId:   hostA,
		})
		if status.Code(err) != codes.PermissionDenied {
			t.Fatalf("got code %v, want PermissionDenied", status.Code(err))
		}
	})

	t.Run("host_id mismatch returns PermissionDenied", func(t *testing.T) {
		ctx := peerCtxWithURI("spiffe://zenvora/tenant/" + tenantA + "/host/" + hostA)
		_, _, err := AuthorizeEnvelope(ctx, &ingestv1.Envelope{
			TenantId: tenantA,
			HostId:   "spoofed-host",
		})
		if status.Code(err) != codes.PermissionDenied {
			t.Fatalf("got code %v, want PermissionDenied", status.Code(err))
		}
	})
}
