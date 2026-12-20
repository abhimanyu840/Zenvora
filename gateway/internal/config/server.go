package config

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"

	"github.com/abhimanyu840/Zenvora/gateway/internal/auth"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/peer"
	"google.golang.org/grpc/status"
)

// Provider supplies JSON-encoded agent configuration for a tenant/host pair.
type Provider interface {
	GetConfig(ctx context.Context, tenantID, hostID string) ([]byte, error)
}

type defaultProvider struct{}

func (defaultProvider) GetConfig(_ context.Context, tenantID, hostID string) ([]byte, error) {
	payload := map[string]any{
		"schema_version":          1,
		"tenant_id":               tenantID,
		"host_id":                 hostID,
		"scrape_interval_seconds": 15,
		"collect_logs":            true,
	}
	return json.Marshal(payload)
}

// Server implements zenvora.ingest.v1.ConfigServiceServer.
type Server struct {
	ingestv1.UnimplementedConfigServiceServer
	provider Provider
}

// NewServer constructs a ConfigServiceServer using the given Provider (or a default if nil).
func NewServer(provider Provider) *Server {
	if provider == nil {
		provider = defaultProvider{}
	}
	return &Server{provider: provider}
}

// PullConfig authorizes the mTLS SPIFFE SAN identity and returns the host config with SHA-256 ETag caching.
func (s *Server) PullConfig(ctx context.Context, req *ingestv1.PullConfigRequest) (*ingestv1.PullConfigResponse, error) {
	if req == nil {
		return nil, status.Error(codes.InvalidArgument, "request is required")
	}

	p, ok := peer.FromContext(ctx)
	if !ok {
		return nil, status.Error(codes.Unauthenticated, "missing peer info")
	}
	tlsInfo, ok := p.AuthInfo.(credentials.TLSInfo)
	if !ok || len(tlsInfo.State.VerifiedChains) == 0 || len(tlsInfo.State.VerifiedChains[0]) == 0 {
		return nil, status.Error(codes.Unauthenticated, "unverified client certificate")
	}

	sanTenantID, sanHostID, err := auth.ParseSpiffeSAN(tlsInfo.State.VerifiedChains[0][0])
	if err != nil {
		return nil, status.Errorf(codes.Unauthenticated, "invalid client SAN URI: %v", err)
	}

	if req.GetTenantId() != sanTenantID {
		return nil, status.Errorf(codes.PermissionDenied, "tenant_id %q does not match mTLS identity %q", req.GetTenantId(), sanTenantID)
	}
	if req.GetHostId() != sanHostID {
		return nil, status.Errorf(codes.PermissionDenied, "host_id %q does not match mTLS identity %q", req.GetHostId(), sanHostID)
	}

	cfgBytes, err := s.provider.GetConfig(ctx, sanTenantID, sanHostID)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "load config: %v", err)
	}

	sum := sha256.Sum256(cfgBytes)
	etag := hex.EncodeToString(sum[:])

	if req.GetCurrentEtag() != "" && req.GetCurrentEtag() == etag {
		return &ingestv1.PullConfigResponse{
			Unchanged: true,
			Etag:      etag,
		}, nil
	}

	return &ingestv1.PullConfigResponse{
		Unchanged:  false,
		Etag:       etag,
		ConfigJson: cfgBytes,
	}, nil
}
