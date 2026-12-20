package autodiscovery

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/ratelimit"
	"github.com/abhimanyu840/Zenvora/collectors/internal/restapi"
	"github.com/abhimanyu840/Zenvora/collectors/internal/universalpack"
	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
)

// ObservedNeighbor represents a neighbor discovered via L2/L3/SAN protocols (LLDP, CDP, ARP, BGP, OSPF, SAN, iSCSI).
type ObservedNeighbor struct {
	TargetKey string
	Protocol  string
}

// ProbeOutput holds the result of probing a single target address.
type ProbeOutput struct {
	ExternalKey  string
	EntityFamily string
	Fingerprint  universalpack.DeviceFingerprint
	Neighbors    []ObservedNeighbor
}

// Prober executes a single protocol probe against an IPv4 target.
type Prober interface {
	Probe(ctx context.Context, addr netip.Addr, spec ProbeSpec, creds map[string]string) (ProbeOutput, error)
}

// DiscoveredEntity represents a discovered host/device ready for staging or auto-enrollment.
type DiscoveredEntity struct {
	TenantID           string                          `json:"tenant_id"`
	SiteID             string                          `json:"site_id"`
	SourceInstanceID   string                          `json:"source_instance_id"`
	ExternalKey        string                          `json:"external_key"`
	Address            string                          `json:"address"`
	State              string                          `json:"state"`
	MatchedPackID      string                          `json:"matched_pack_id,omitempty"`
	MatchedPackVersion string                          `json:"matched_pack_version,omitempty"`
	EntityFamily       string                          `json:"entity_family,omitempty"`
	Fingerprint        universalpack.DeviceFingerprint `json:"fingerprint"`
}

// ObservedEdge represents a topology edge hint emitted with provenance_kind="observed".
type ObservedEdge struct {
	FromKey        string `json:"from_key"`
	ToKey          string `json:"to_key"`
	Protocol       string `json:"protocol"`
	ProvenanceKind string `json:"provenance_kind"`
}

// RunResult summarizes a bounded auto-discovery execution.
type RunResult struct {
	TargetsScanned     int                `json:"targets_scanned"`
	TargetsBlockedSSRF int                `json:"targets_blocked_ssrf"`
	Entities           []DiscoveredEntity `json:"entities"`
	Edges              []ObservedEdge     `json:"edges"`
}

// Engine executes bounded, SSRF-guarded site-local auto-discovery.
// [HUMAN REVIEW] Enforces connect-time SSRF pinning, redirect blocking, signed-pack matching,
// Vault secret_ref credential lookup, and discovered_staged default onboarding.
type Engine struct {
	Prober Prober
	Creds  vault.CredentialProvider
}

// NewEngine constructs an Engine with the default SSRF-guarded HTTP/Redfish prober.
func NewEngine(creds vault.CredentialProvider) *Engine {
	return &Engine{
		Prober: &HTTPProber{},
		Creds:  creds,
	}
}

// HTTPProber implements Prober for https_api and redfish probes using restapi.NewSSRFClient
// with redirects unconditionally blocked.
// [HUMAN REVIEW] Overrides client.CheckRedirect to return restapi.ErrSSRFBlocked because
// restapi/ssrf.go:48-50 normalizes MaxRedirects <= 0 to DefaultMaxRedirects = 5.
type HTTPProber struct{}

func (p *HTTPProber) Probe(ctx context.Context, addr netip.Addr, spec ProbeSpec, creds map[string]string) (ProbeOutput, error) {
	if spec.Protocol != "https_api" && spec.Protocol != "redfish" {
		return ProbeOutput{}, fmt.Errorf("autodiscovery: default prober does not support protocol %q", spec.Protocol)
	}

	timeout := time.Duration(spec.TimeoutMS) * time.Millisecond
	ssrfPolicy := restapi.SSRFPolicy{
		AllowPrivate: true,
		AllowHTTP:    false,
		Timeout:      timeout,
	}
	client := restapi.NewSSRFClient(ssrfPolicy)
	// [HUMAN REVIEW] Fail closed on any HTTP redirect.
	client.CheckRedirect = func(*http.Request, []*http.Request) error {
		return restapi.ErrSSRFBlocked
	}

	targetURL := fmt.Sprintf("https://%s:%d/", addr.String(), spec.Port)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return ProbeOutput{}, err
	}
	if token, ok := creds["bearer_token"]; ok && token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}

	resp, err := client.Do(req)
	if err != nil {
		return ProbeOutput{}, err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))

	serverHeader := strings.TrimSpace(resp.Header.Get("Server"))
	return ProbeOutput{
		ExternalKey: addr.String(),
		Fingerprint: universalpack.DeviceFingerprint{
			HTTPBanner: serverHeader,
		},
	}, nil
}

// Run executes a bounded auto-discovery scan against policy.Scope.AllowlistedCIDRs.
func (e *Engine) Run(ctx context.Context, policy Policy, signedPacks []*universalpack.UniversalPack) (RunResult, error) {
	if err := policy.Validate(); err != nil {
		return RunResult{}, err
	}
	if e.Prober == nil {
		return RunResult{}, errors.New("autodiscovery: prober is required")
	}

	runCtx, cancel := context.WithTimeout(ctx, time.Duration(policy.Budgets.MaxRunSeconds)*time.Second)
	defer cancel()

	eligiblePacks := make([]*universalpack.UniversalPack, 0, len(signedPacks))
	for _, p := range signedPacks {
		if p == nil {
			continue
		}
		if policy.PackMatching.RequireSignedPack && p.Signature == nil {
			continue
		}
		eligiblePacks = append(eligiblePacks, p)
	}

	targets, err := ExpandAllowlistedTargets(policy.Scope, policy.Budgets.MaxTargetsPerRun)
	if err != nil {
		return RunResult{}, err
	}

	limiter := ratelimit.NewTargetLimiter(
		float64(policy.Budgets.MaxRequestsPerSecond),
		policy.Budgets.MaxRequestsPerSecond,
		100*time.Millisecond,
		2*time.Second,
	)

	jobs := make(chan netip.Addr, len(targets))
	for _, t := range targets {
		jobs <- t
	}
	close(jobs)

	var (
		mu          sync.Mutex
		result      RunResult
		autoCount   int64
		scanned     int64
		blockedSSRF int64
	)

	workers := policy.Budgets.MaxConcurrency
	if workers > len(targets) && len(targets) > 0 {
		workers = len(targets)
	}
	if workers < 1 {
		workers = 1
	}

	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for addr := range jobs {
				if runCtx.Err() != nil {
					return
				}
				if err := limiter.Wait(runCtx, "global"); err != nil {
					return
				}

				atomic.AddInt64(&scanned, 1)

				for _, spec := range policy.Probes {
					if runCtx.Err() != nil {
						return
					}
					var creds map[string]string
					if spec.SecretRef != nil && *spec.SecretRef != "" {
						if e.Creds == nil {
							continue
						}
						c, err := e.Creds.GetSecret(runCtx, policy.TenantID, *spec.SecretRef)
						if err != nil {
							continue
						}
						creds = c
					}

					probeCtx, probeCancel := context.WithTimeout(runCtx, time.Duration(spec.TimeoutMS)*time.Millisecond)
					out, err := e.Prober.Probe(probeCtx, addr, spec, creds)
					probeCancel()
					if err != nil {
						if errors.Is(err, restapi.ErrSSRFBlocked) {
							atomic.AddInt64(&blockedSSRF, 1)
						}
						continue
					}

					extKey := strings.TrimSpace(out.ExternalKey)
					if extKey == "" {
						extKey = addr.String()
					}

					var matchedPackID, matchedPackVer string
					matched := false
					if policy.PackMatching.Enabled {
						if pack, _, ok := universalpack.MatchDevice(eligiblePacks, out.Fingerprint); ok {
							matched = true
							matchedPackID = pack.PackID
							matchedPackVer = pack.Version
						}
					}

					state := DefaultOnboardingState
					if policy.Onboarding.AutoEnrollEnabled {
						canEnroll := true
						if policy.Onboarding.RequirePackMatch && !matched {
							canEnroll = false
						}
						if canEnroll && len(policy.Onboarding.AutoEnrollEntityFamilies) > 0 {
							canEnroll = containsString(policy.Onboarding.AutoEnrollEntityFamilies, out.EntityFamily)
						}
						if canEnroll {
							maxAuto := policy.Onboarding.AutoEnrollMaxPerRun
							if maxAuto == 0 || atomic.AddInt64(&autoCount, 1) <= int64(maxAuto) {
								state = "active"
							}
						}
					}

					entity := DiscoveredEntity{
						TenantID:           policy.TenantID,
						SiteID:             policy.SiteID,
						SourceInstanceID:   policy.SourceInstanceID,
						ExternalKey:        extKey,
						Address:            addr.String(),
						State:              state,
						MatchedPackID:      matchedPackID,
						MatchedPackVersion: matchedPackVer,
						EntityFamily:       out.EntityFamily,
						Fingerprint:        out.Fingerprint,
					}

					mu.Lock()
					result.Entities = append(result.Entities, entity)
					if policy.TopologyDiscovery.Enabled {
						for _, nb := range out.Neighbors {
							if nb.TargetKey == "" || nb.Protocol == "" {
								continue
							}
							result.Edges = append(result.Edges, ObservedEdge{
								FromKey:        extKey,
								ToKey:          nb.TargetKey,
								Protocol:       nb.Protocol,
								ProvenanceKind: "observed",
							})
						}
					}
					mu.Unlock()
					break
				}
			}
		}()
	}

	wg.Wait()
	result.TargetsScanned = int(scanned)
	result.TargetsBlockedSSRF = int(blockedSSRF)
	return result, nil
}

func containsString(list []string, target string) bool {
	for _, item := range list {
		if item == target {
			return true
		}
	}
	return false
}
