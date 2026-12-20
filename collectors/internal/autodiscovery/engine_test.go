package autodiscovery

import (
	"context"
	"net/netip"
	"testing"

	"github.com/abhimanyu840/Zenvora/collectors/internal/universalpack"
)

func validBasePolicy() Policy {
	return Policy{
		SchemaVersion:    SupportedSchemaVer,
		TenantID:         "11111111-1111-1111-1111-111111111111",
		PolicyID:         "22222222-2222-2222-2222-222222222222",
		Name:             "site-a-discovery",
		Enabled:          true,
		SiteID:           "site-a",
		SourceInstanceID: "33333333-3333-3333-3333-333333333333",
		Scope: Scope{
			AllowlistedCIDRs: []string{"10.10.1.0/29"},
			SeedTargets:      []string{"10.10.1.1"},
			DeniedCIDRs:      []string{},
		},
		SSRFGuard: SSRFGuard{
			DNSPinning:     true,
			BlockLoopback:  true,
			BlockLinkLocal: true,
			BlockMulticast: true,
			AllowRedirects: false,
		},
		Probes: []ProbeSpec{
			{Protocol: "snmp", Port: 161, TimeoutMS: 500},
		},
		PackMatching: PackMatching{
			Enabled:           true,
			RequireSignedPack: true,
			FallbackStrategy:  "stage_unmatched",
			MatchMethods:      []string{"snmp_sys_object_id_prefix"},
		},
		TopologyDiscovery: TopologyDiscovery{
			Enabled:        true,
			EdgeProtocols:  []string{"lldp"},
			ProvenanceKind: "observed",
		},
		Onboarding: Onboarding{
			DefaultState:      "discovered_staged",
			AutoEnrollEnabled: false,
			RequirePackMatch:  true,
		},
		Schedule: Schedule{
			IntervalSeconds: 3600,
			JitterSeconds:   60,
		},
		Budgets: Budgets{
			MaxTargetsPerRun:     64,
			MaxConcurrency:       4,
			MaxRequestsPerSecond: 100,
			MaxRunSeconds:        30,
		},
	}
}

type mockProber struct {
	fn func(addr netip.Addr) (ProbeOutput, error)
}

func (m *mockProber) Probe(_ context.Context, addr netip.Addr, _ ProbeSpec, _ map[string]string) (ProbeOutput, error) {
	return m.fn(addr)
}

func TestExpandAllowlistedTargets_AlwaysBlocksMetadataAndLoopback(t *testing.T) {
	scope := Scope{
		AllowlistedCIDRs: []string{"169.254.169.254/32", "127.0.0.1/32", "224.0.0.1/32", "0.0.0.1/32", "10.20.30.0/30"},
		DeniedCIDRs:      []string{}, // intentionally empty
	}
	addrs, err := ExpandAllowlistedTargets(scope, 100)
	if err != nil {
		t.Fatalf("ExpandAllowlistedTargets failed: %v", err)
	}
	for _, a := range addrs {
		if a == netip.MustParseAddr("169.254.169.254") || a.IsLoopback() || a.IsMulticast() || a.IsUnspecified() {
			t.Fatalf("blocked address leaked into expansion: %s", a)
		}
	}
	if len(addrs) != 4 {
		t.Fatalf("expected 4 addresses from 10.20.30.0/30, got %d", len(addrs))
	}
}

func TestPolicyValidate_FailsClosedOnSSRFGuardDisabled(t *testing.T) {
	p := validBasePolicy()
	p.SSRFGuard.DNSPinning = false
	if err := p.Validate(); err == nil {
		t.Fatal("expected Validate() to fail when dns_pinning=false")
	}

	p = validBasePolicy()
	p.SSRFGuard.AllowRedirects = true
	if err := p.Validate(); err == nil {
		t.Fatal("expected Validate() to fail when allow_redirects=true")
	}

	p = validBasePolicy()
	p.Budgets.MaxTargetsPerRun = 5000
	if err := p.Validate(); err == nil {
		t.Fatal("expected Validate() to fail when max_targets_per_run > 4096")
	}
}

func TestExpandAllowlistedTargets_RespectsMaxTargetsCap(t *testing.T) {
	scope := Scope{
		AllowlistedCIDRs: []string{"10.0.0.0/16"},
	}
	addrs, err := ExpandAllowlistedTargets(scope, 10)
	if err != nil {
		t.Fatalf("ExpandAllowlistedTargets failed: %v", err)
	}
	if len(addrs) != 10 {
		t.Fatalf("expected exactly 10 addresses, got %d", len(addrs))
	}
}

func TestEngineRun_PackMatchingAndStagedVsAutoEnroll(t *testing.T) {
	signed := &universalpack.UniversalPack{
		PackID:  "cisco-ios-xe",
		Version: "1.0.0",
		MatchRules: []universalpack.MatchRule{
			{Kind: "snmp_sys_object_id_prefix", Pattern: "1.3.6.1.4.1.9.1.", Priority: 1},
		},
		Signature: &universalpack.Ed25519Signature{},
	}
	unsigned := &universalpack.UniversalPack{
		PackID:  "unsigned-pack",
		Version: "1.0.0",
		MatchRules: []universalpack.MatchRule{
			{Kind: "snmp_sys_object_id_prefix", Pattern: "1.3.6.1.4.1.9.1.", Priority: 0},
		},
		Signature: nil,
	}

	eng := &Engine{
		Prober: &mockProber{
			fn: func(addr netip.Addr) (ProbeOutput, error) {
				return ProbeOutput{
					ExternalKey:  addr.String(),
					EntityFamily: "network",
					Fingerprint: universalpack.DeviceFingerprint{
						SysObjectID: "1.3.6.1.4.1.9.1.1234",
					},
					Neighbors: []ObservedNeighbor{
						{TargetKey: "core-sw-02", Protocol: "lldp"},
					},
				}, nil
			},
		},
	}

	// 1. Default discovered_staged
	p := validBasePolicy()
	p.Scope.AllowlistedCIDRs = []string{"10.10.1.0/30"}
	res, err := eng.Run(context.Background(), p, []*universalpack.UniversalPack{unsigned, signed})
	if err != nil {
		t.Fatalf("Engine.Run failed: %v", err)
	}
	if len(res.Entities) != 4 {
		t.Fatalf("expected 4 entities, got %d", len(res.Entities))
	}
	for _, ent := range res.Entities {
		if ent.State != "discovered_staged" {
			t.Fatalf("expected discovered_staged, got %q", ent.State)
		}
		if ent.MatchedPackID != "cisco-ios-xe" {
			t.Fatalf("expected signed pack cisco-ios-xe, got %q", ent.MatchedPackID)
		}
	}
	if len(res.Edges) != 4 {
		t.Fatalf("expected 4 observed edges, got %d", len(res.Edges))
	}
	for _, edge := range res.Edges {
		if edge.ProvenanceKind != "observed" {
			t.Fatalf("expected provenance_kind=\"observed\", got %q", edge.ProvenanceKind)
		}
	}

	// 2. Opt-in auto-enroll capped at 2
	p.Onboarding.AutoEnrollEnabled = true
	p.Onboarding.AutoEnrollMaxPerRun = 2
	p.Onboarding.AutoEnrollEntityFamilies = []string{"network"}
	res2, err := eng.Run(context.Background(), p, []*universalpack.UniversalPack{signed})
	if err != nil {
		t.Fatalf("Engine.Run auto-enroll failed: %v", err)
	}
	activeCount := 0
	stagedCount := 0
	for _, ent := range res2.Entities {
		if ent.State == "active" {
			activeCount++
		} else if ent.State == "discovered_staged" {
			stagedCount++
		}
	}
	if activeCount != 2 || stagedCount != 2 {
		t.Fatalf("expected 2 active and 2 discovered_staged, got active=%d staged=%d", activeCount, stagedCount)
	}
}
