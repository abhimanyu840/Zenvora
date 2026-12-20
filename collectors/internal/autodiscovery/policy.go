package autodiscovery

import (
	"errors"
	"fmt"
	"net/netip"
	"strings"
)

const (
	MaxTargetsPerRun      = 4096
	MaxConcurrency        = 64
	MaxRequestsPerSecond  = 200
	MaxRunSeconds         = 3600
	MinRunSeconds         = 10
	MaxAutoEnrollPerRun   = 500
	MaxAllowlistedCIDRs   = 64
	MaxDeniedCIDRs        = 64
	MaxProbesPerPolicy    = 8
	SupportedSchemaVer    = "1.0.0"
	DefaultOnboardingState = "discovered_staged"
)

// [HUMAN REVIEW] Always-blocked IPv4 prefixes for site-local auto-discovery.
// Even if omitted from policy.Scope.DeniedCIDRs, cloud metadata (169.254.0.0/16),
// loopback (127.0.0.0/8), multicast (224.0.0.0/4), and unspecified (0.0.0.0/8)
// are unconditionally excluded from target expansion and connect-time SSRF checks.
var alwaysBlockedPrefixes = []netip.Prefix{
	netip.MustParsePrefix("169.254.0.0/16"),
	netip.MustParsePrefix("127.0.0.0/8"),
	netip.MustParsePrefix("224.0.0.0/4"),
	netip.MustParsePrefix("0.0.0.0/8"),
}

// Policy mirrors contracts/v1/autodiscovery-policy.v1.schema.json.
type Policy struct {
	SchemaVersion     string            `json:"schema_version"`
	TenantID          string            `json:"tenant_id"`
	PolicyID          string            `json:"policy_id"`
	Name              string            `json:"name"`
	Enabled           bool              `json:"enabled"`
	SiteID            string            `json:"site_id"`
	SourceInstanceID  string            `json:"source_instance_id"`
	Scope             Scope             `json:"scope"`
	SSRFGuard         SSRFGuard         `json:"ssrf_guard"`
	Probes            []ProbeSpec       `json:"probes"`
	PackMatching      PackMatching      `json:"pack_matching"`
	TopologyDiscovery TopologyDiscovery `json:"topology_discovery"`
	Onboarding        Onboarding        `json:"onboarding"`
	Schedule          Schedule          `json:"schedule"`
	Budgets           Budgets           `json:"budgets"`
}

type Scope struct {
	AllowlistedCIDRs []string `json:"allowlisted_cidrs"`
	SeedTargets      []string `json:"seed_targets"`
	DeniedCIDRs      []string `json:"denied_cidrs"`
	MaxExpansionHops int      `json:"max_expansion_hops,omitempty"`
}

type SSRFGuard struct {
	DNSPinning     bool `json:"dns_pinning"`
	BlockLoopback  bool `json:"block_loopback"`
	BlockLinkLocal bool `json:"block_link_local"`
	BlockMulticast bool `json:"block_multicast"`
	AllowRedirects bool `json:"allow_redirects"`
}

type ProbeSpec struct {
	Protocol  string  `json:"protocol"`
	Port      int     `json:"port"`
	TimeoutMS int     `json:"timeout_ms"`
	SecretRef *string `json:"secret_ref,omitempty"`
}

type PackMatching struct {
	Enabled           bool     `json:"enabled"`
	RequireSignedPack bool     `json:"require_signed_pack"`
	FallbackStrategy  string   `json:"fallback_strategy"`
	MatchMethods      []string `json:"match_methods"`
}

type TopologyDiscovery struct {
	Enabled        bool     `json:"enabled"`
	EdgeProtocols  []string `json:"edge_protocols"`
	ProvenanceKind string   `json:"provenance_kind"`
}

type Onboarding struct {
	DefaultState             string   `json:"default_state"`
	AutoEnrollEnabled        bool     `json:"auto_enroll_enabled"`
	RequirePackMatch         bool     `json:"require_pack_match"`
	AutoEnrollEntityFamilies []string `json:"auto_enroll_entity_families,omitempty"`
	AutoEnrollMaxPerRun      int      `json:"auto_enroll_max_per_run,omitempty"`
}

type Schedule struct {
	IntervalSeconds int `json:"interval_seconds"`
	JitterSeconds   int `json:"jitter_seconds"`
}

type Budgets struct {
	MaxTargetsPerRun      int `json:"max_targets_per_run"`
	MaxConcurrency        int `json:"max_concurrency"`
	MaxRequestsPerSecond  int `json:"max_requests_per_second"`
	MaxRunSeconds         int `json:"max_run_seconds"`
}

// Validate enforces fail-closed security, SSRF, and budget invariants on Policy.
// [HUMAN REVIEW] Any relaxation of ssrf_guard, require_signed_pack, provenance_kind,
// or budgets is rejected before any network probe is dispatched.
func (p Policy) Validate() error {
	if p.SchemaVersion != SupportedSchemaVer {
		return fmt.Errorf("autodiscovery: unsupported schema_version %q (want %q)", p.SchemaVersion, SupportedSchemaVer)
	}
	if strings.TrimSpace(p.TenantID) == "" {
		return errors.New("autodiscovery: tenant_id is required")
	}
	if strings.TrimSpace(p.PolicyID) == "" {
		return errors.New("autodiscovery: policy_id is required")
	}
	if strings.TrimSpace(p.Name) == "" {
		return errors.New("autodiscovery: name is required")
	}
	if strings.TrimSpace(p.SiteID) == "" {
		return errors.New("autodiscovery: site_id is required")
	}
	if strings.TrimSpace(p.SourceInstanceID) == "" {
		return errors.New("autodiscovery: source_instance_id is required")
	}

	if !p.SSRFGuard.DNSPinning {
		return errors.New("autodiscovery: ssrf_guard.dns_pinning must be true")
	}
	if !p.SSRFGuard.BlockLoopback {
		return errors.New("autodiscovery: ssrf_guard.block_loopback must be true")
	}
	if !p.SSRFGuard.BlockLinkLocal {
		return errors.New("autodiscovery: ssrf_guard.block_link_local must be true")
	}
	if !p.SSRFGuard.BlockMulticast {
		return errors.New("autodiscovery: ssrf_guard.block_multicast must be true")
	}
	if p.SSRFGuard.AllowRedirects {
		return errors.New("autodiscovery: ssrf_guard.allow_redirects must be false")
	}

	if len(p.Scope.AllowlistedCIDRs) == 0 || len(p.Scope.AllowlistedCIDRs) > MaxAllowlistedCIDRs {
		return fmt.Errorf("autodiscovery: scope.allowlisted_cidrs must have 1..%d entries", MaxAllowlistedCIDRs)
	}
	for _, raw := range p.Scope.AllowlistedCIDRs {
		if _, err := parseIPv4Prefix(raw); err != nil {
			return fmt.Errorf("autodiscovery: invalid allowlisted_cidr %q: %w", raw, err)
		}
	}
	if len(p.Scope.DeniedCIDRs) > MaxDeniedCIDRs {
		return fmt.Errorf("autodiscovery: scope.denied_cidrs must have <= %d entries", MaxDeniedCIDRs)
	}
	for _, raw := range p.Scope.DeniedCIDRs {
		if _, err := parseIPv4Prefix(raw); err != nil {
			return fmt.Errorf("autodiscovery: invalid denied_cidr %q: %w", raw, err)
		}
	}

	if len(p.Probes) == 0 || len(p.Probes) > MaxProbesPerPolicy {
		return fmt.Errorf("autodiscovery: probes must have 1..%d entries", MaxProbesPerPolicy)
	}
	for i, pr := range p.Probes {
		if pr.Port < 1 || pr.Port > 65535 {
			return fmt.Errorf("autodiscovery: probes[%d].port %d out of range [1,65535]", i, pr.Port)
		}
		if pr.TimeoutMS < 100 || pr.TimeoutMS > 10000 {
			return fmt.Errorf("autodiscovery: probes[%d].timeout_ms %d out of range [100,10000]", i, pr.TimeoutMS)
		}
		if pr.SecretRef != nil && *pr.SecretRef != "" {
			if err := validateSecretRef(*pr.SecretRef); err != nil {
				return fmt.Errorf("autodiscovery: probes[%d].secret_ref invalid: %w", i, err)
			}
		}
	}

	if !p.PackMatching.RequireSignedPack {
		return errors.New("autodiscovery: pack_matching.require_signed_pack must be true")
	}

	if p.TopologyDiscovery.ProvenanceKind != "observed" {
		return fmt.Errorf("autodiscovery: topology_discovery.provenance_kind must be \"observed\" (got %q)", p.TopologyDiscovery.ProvenanceKind)
	}

	switch p.Onboarding.DefaultState {
	case "discovered_staged":
	case "active":
		if !p.Onboarding.AutoEnrollEnabled {
			return errors.New("autodiscovery: onboarding.default_state=\"active\" requires auto_enroll_enabled=true")
		}
	default:
		return fmt.Errorf("autodiscovery: invalid onboarding.default_state %q", p.Onboarding.DefaultState)
	}
	if p.Onboarding.AutoEnrollMaxPerRun < 0 || p.Onboarding.AutoEnrollMaxPerRun > MaxAutoEnrollPerRun {
		return fmt.Errorf("autodiscovery: onboarding.auto_enroll_max_per_run %d out of range [0,%d]", p.Onboarding.AutoEnrollMaxPerRun, MaxAutoEnrollPerRun)
	}

	if p.Budgets.MaxTargetsPerRun < 1 || p.Budgets.MaxTargetsPerRun > MaxTargetsPerRun {
		return fmt.Errorf("autodiscovery: budgets.max_targets_per_run %d out of range [1,%d]", p.Budgets.MaxTargetsPerRun, MaxTargetsPerRun)
	}
	if p.Budgets.MaxConcurrency < 1 || p.Budgets.MaxConcurrency > MaxConcurrency {
		return fmt.Errorf("autodiscovery: budgets.max_concurrency %d out of range [1,%d]", p.Budgets.MaxConcurrency, MaxConcurrency)
	}
	if p.Budgets.MaxRequestsPerSecond < 1 || p.Budgets.MaxRequestsPerSecond > MaxRequestsPerSecond {
		return fmt.Errorf("autodiscovery: budgets.max_requests_per_second %d out of range [1,%d]", p.Budgets.MaxRequestsPerSecond, MaxRequestsPerSecond)
	}
	if p.Budgets.MaxRunSeconds < MinRunSeconds || p.Budgets.MaxRunSeconds > MaxRunSeconds {
		return fmt.Errorf("autodiscovery: budgets.max_run_seconds %d out of range [%d,%d]", p.Budgets.MaxRunSeconds, MinRunSeconds, MaxRunSeconds)
	}

	return nil
}

func validateSecretRef(ref string) error {
	if strings.Contains(ref, "..") || strings.Contains(ref, "\x00") || strings.Contains(ref, "\\") {
		return errors.New("path traversal or forbidden character in secret_ref")
	}
	return nil
}

func parseIPv4Prefix(raw string) (netip.Prefix, error) {
	pfx, err := netip.ParsePrefix(strings.TrimSpace(raw))
	if err != nil {
		return netip.Prefix{}, err
	}
	if !pfx.Addr().Is4() {
		return netip.Prefix{}, errors.New("only IPv4 CIDRs are supported")
	}
	return pfx.Masked(), nil
}

// ExpandAllowlistedTargets expands allowlisted_cidrs, subtracts denied_cidrs and
// always-blocked prefixes (169.254.0.0/16, 127.0.0.0/8, 224.0.0.0/4, 0.0.0.0/8),
// deduplicates addresses, and stops cleanly at maxTargets (<= 4096).
// [HUMAN REVIEW] Metadata, loopback, multicast, and unspecified ranges are always excluded.
func ExpandAllowlistedTargets(scope Scope, maxTargets int) ([]netip.Addr, error) {
	if maxTargets < 1 || maxTargets > MaxTargetsPerRun {
		return nil, fmt.Errorf("autodiscovery: maxTargets %d out of range [1,%d]", maxTargets, MaxTargetsPerRun)
	}

	denied := make([]netip.Prefix, 0, len(alwaysBlockedPrefixes)+len(scope.DeniedCIDRs))
	denied = append(denied, alwaysBlockedPrefixes...)
	for _, raw := range scope.DeniedCIDRs {
		pfx, err := parseIPv4Prefix(raw)
		if err != nil {
			return nil, fmt.Errorf("autodiscovery: invalid denied_cidr %q: %w", raw, err)
		}
		denied = append(denied, pfx)
	}

	seen := make(map[netip.Addr]struct{}, maxTargets)
	out := make([]netip.Addr, 0, maxTargets)

	for _, raw := range scope.AllowlistedCIDRs {
		pfx, err := parseIPv4Prefix(raw)
		if err != nil {
			return nil, fmt.Errorf("autodiscovery: invalid allowlisted_cidr %q: %w", raw, err)
		}
		for addr := pfx.Addr(); pfx.Contains(addr); addr = addr.Next() {
			if isAddrBlocked(addr, denied) {
				continue
			}
			if _, ok := seen[addr]; ok {
				continue
			}
			seen[addr] = struct{}{}
			out = append(out, addr)
			if len(out) >= maxTargets {
				return out, nil
			}
			if addr == netip.AddrFrom4([4]byte{255, 255, 255, 255}) {
				break
			}
		}
	}

	return out, nil
}

func isAddrBlocked(addr netip.Addr, denied []netip.Prefix) bool {
	for _, pfx := range denied {
		if pfx.Contains(addr) {
			return true
		}
	}
	return false
}
