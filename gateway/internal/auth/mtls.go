package auth

import (
	"context"
	"crypto/x509"
	"errors"
	"fmt"
	"strings"

	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/peer"
	"google.golang.org/grpc/status"
)

const spiffeHost = "zenvora"

// ParseSpiffeSAN extracts and validates tenant_id and host_id from a client
// certificate's SPIFFE SAN URI: spiffe://zenvora/tenant/<uuid>/host/<host_id>.
func ParseSpiffeSAN(cert *x509.Certificate) (tenantID string, hostID string, err error) {
	if cert == nil {
		return "", "", errors.New("nil client certificate")
	}

	var matched bool
	for _, u := range cert.URIs {
		if u == nil || u.Scheme != "spiffe" || u.Host != spiffeHost {
			continue
		}
		if matched {
			return "", "", errors.New("multiple zenvora SPIFFE SAN URIs in certificate")
		}
		parts := strings.Split(strings.TrimPrefix(u.Path, "/"), "/")
		if len(parts) != 4 || parts[0] != "tenant" || parts[2] != "host" {
			return "", "", fmt.Errorf("malformed SPIFFE SAN path %q", u.String())
		}
		parsedTenant, err := uuid.Parse(parts[1])
		if err != nil {
			return "", "", fmt.Errorf("invalid tenant UUID in SPIFFE SAN %q: %w", u.String(), err)
		}
		if parts[3] == "" {
			return "", "", fmt.Errorf("empty host_id in SPIFFE SAN %q", u.String())
		}
		tenantID = parsedTenant.String()
		hostID = parts[3]
		matched = true
	}

	if !matched {
		return "", "", errors.New("missing spiffe://zenvora/tenant/<uuid>/host/<host_id> SAN URI")
	}
	return tenantID, hostID, nil
}

// AuthorizeEnvelope verifies the mTLS peer certificate SAN URI and enforces
// that the Envelope's tenant_id and host_id match the authenticated identity.
func AuthorizeEnvelope(ctx context.Context, env *ingestv1.Envelope) (string, string, error) {
	p, ok := peer.FromContext(ctx)
	if !ok {
		return "", "", status.Error(codes.Unauthenticated, "missing peer info")
	}
	tlsInfo, ok := p.AuthInfo.(credentials.TLSInfo)
	if !ok || len(tlsInfo.State.VerifiedChains) == 0 || len(tlsInfo.State.VerifiedChains[0]) == 0 {
		return "", "", status.Error(codes.Unauthenticated, "unverified client certificate")
	}

	leaf := tlsInfo.State.VerifiedChains[0][0]
	sanTenantID, sanHostID, err := ParseSpiffeSAN(leaf)
	if err != nil {
		return "", "", status.Errorf(codes.Unauthenticated, "invalid client SAN URI: %v", err)
	}

	if env == nil {
		return "", "", status.Error(codes.InvalidArgument, "envelope is required")
	}
	if env.GetTenantId() != sanTenantID {
		return "", "", status.Errorf(codes.PermissionDenied, "envelope tenant_id %q does not match mTLS identity %q", env.GetTenantId(), sanTenantID)
	}
	if env.GetHostId() != sanHostID {
		return "", "", status.Errorf(codes.PermissionDenied, "envelope host_id %q does not match mTLS identity %q", env.GetHostId(), sanHostID)
	}

	return sanTenantID, sanHostID, nil
}
