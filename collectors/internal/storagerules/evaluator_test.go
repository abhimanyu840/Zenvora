package storagerules

import (
	"testing"
)

func hasRule(findings []Finding, ruleID string) (Finding, bool) {
	for _, f := range findings {
		if f.RuleID == ruleID {
			return f, true
		}
	}
	return Finding{}, false
}

func assertValidFinding(t *testing.T, f Finding, wantKind, wantID, wantSeverity string) {
	t.Helper()
	if f.RuleID == "" {
		t.Fatalf("Finding.RuleID is empty: %+v", f)
	}
	if f.EntityKind != wantKind {
		t.Errorf("%s: EntityKind = %q, want %q", f.RuleID, f.EntityKind, wantKind)
	}
	if f.EntityID != wantID {
		t.Errorf("%s: EntityID = %q, want %q", f.RuleID, f.EntityID, wantID)
	}
	if f.Severity != wantSeverity {
		t.Errorf("%s: Severity = %q, want %q", f.RuleID, f.Severity, wantSeverity)
	}
	if f.State != StateFiring {
		t.Errorf("%s: State = %q, want %q", f.RuleID, f.State, StateFiring)
	}
	if f.Reason == "" {
		t.Errorf("%s: Reason is empty", f.RuleID)
	}
	if len(f.Evidence) == 0 || len(f.Evidence) > 16 {
		t.Errorf("%s: Evidence len = %d, want 1..16", f.RuleID, len(f.Evidence))
	}
}

func TestEvaluateAccessGroup_PathRules(t *testing.T) {
	t.Run("healthy 2/2 emits no path findings", func(t *testing.T) {
		got := EvaluateAccessGroup(AccessGroupSnapshot{
			ArrayID:           "arr-1",
			Vendor:            "hitachi",
			GroupID:           "grp-healthy",
			GroupName:         "app-01",
			GroupNumber:       1,
			ActivePaths:       2,
			ConfiguredPaths:   2,
			InitiatorCount:    2,
			MappedVolumeCount: 4,
		})
		if len(got) != 0 {
			t.Fatalf("expected 0 findings, got %+v", got)
		}
	})

	t.Run("path.single 1/2 triggers path.single and path.reduced", func(t *testing.T) {
		got := EvaluateAccessGroup(AccessGroupSnapshot{
			ArrayID:           "arr-1",
			Vendor:            "hitachi",
			GroupID:           "grp-single",
			GroupName:         "app-single",
			GroupNumber:       2,
			ActivePaths:       1,
			ConfiguredPaths:   2,
			InitiatorCount:    2,
			MappedVolumeCount: 2,
		})
		fSingle, ok := hasRule(got, RulePathSingle)
		if !ok {
			t.Fatalf("expected %s in %+v", RulePathSingle, got)
		}
		assertValidFinding(t, fSingle, "access_group", "grp-single", SeverityWarning)

		fReduced, ok := hasRule(got, RulePathReduced)
		if !ok {
			t.Fatalf("expected %s in %+v", RulePathReduced, got)
		}
		assertValidFinding(t, fReduced, "access_group", "grp-single", SeverityWarning)
	})

	t.Run("path.reduced 2/3 triggers path.reduced only", func(t *testing.T) {
		got := EvaluateAccessGroup(AccessGroupSnapshot{
			ArrayID:           "arr-1",
			Vendor:            "hitachi",
			GroupID:           "grp-reduced",
			GroupName:         "app-reduced",
			GroupNumber:       3,
			ActivePaths:       2,
			ConfiguredPaths:   3,
			InitiatorCount:    2,
			MappedVolumeCount: 2,
		})
		if _, ok := hasRule(got, RulePathSingle); ok {
			t.Fatalf("did not expect %s for 2/3 paths", RulePathSingle)
		}
		fReduced, ok := hasRule(got, RulePathReduced)
		if !ok {
			t.Fatalf("expected %s in %+v", RulePathReduced, got)
		}
		assertValidFinding(t, fReduced, "access_group", "grp-reduced", SeverityWarning)
	})

	t.Run("path.down 0/2 with initiators triggers critical path.down", func(t *testing.T) {
		got := EvaluateAccessGroup(AccessGroupSnapshot{
			ArrayID:           "arr-1",
			Vendor:            "hitachi",
			GroupID:           "grp-down",
			GroupName:         "app-down",
			GroupNumber:       4,
			ActivePaths:       0,
			ConfiguredPaths:   2,
			InitiatorCount:    2,
			MappedVolumeCount: 2,
		})
		fDown, ok := hasRule(got, RulePathDown)
		if !ok {
			t.Fatalf("expected %s in %+v", RulePathDown, got)
		}
		assertValidFinding(t, fDown, "access_group", "grp-down", SeverityCritical)
		if _, ok := hasRule(got, RulePathReduced); ok {
			t.Fatalf("did not expect %s when active_paths == 0", RulePathReduced)
		}
	})
}

func TestEvaluateAccessGroup_AccessAndExclusions(t *testing.T) {
	t.Run("non-default empty group fires access.masked and access.no_initiator", func(t *testing.T) {
		got := EvaluateAccessGroup(AccessGroupSnapshot{
			ArrayID:           "arr-1",
			Vendor:            "hitachi",
			GroupID:           "grp-5",
			GroupName:         "unused-hg",
			GroupNumber:       5,
			InitiatorCount:    0,
			MappedVolumeCount: 0,
		})
		fMasked, ok := hasRule(got, RuleAccessMasked)
		if !ok {
			t.Fatalf("expected %s in %+v", RuleAccessMasked, got)
		}
		assertValidFinding(t, fMasked, "access_group", "grp-5", SeverityWarning)

		fNoInit, ok := hasRule(got, RuleAccessNoInitiator)
		if !ok {
			t.Fatalf("expected %s in %+v", RuleAccessNoInitiator, got)
		}
		assertValidFinding(t, fNoInit, "access_group", "grp-5", SeverityInfo)
	})

	t.Run("Hitachi default empty host group 0 suppresses access.masked", func(t *testing.T) {
		got := EvaluateAccessGroup(AccessGroupSnapshot{
			ArrayID:           "arr-1",
			Vendor:            "hitachi",
			GroupID:           "CL1-A,0",
			GroupName:         "0",
			GroupNumber:       0,
			InitiatorCount:    0,
			MappedVolumeCount: 0,
		})
		if _, ok := hasRule(got, RuleAccessMasked); ok {
			t.Fatalf("expected %s to be suppressed on Hitachi default empty group 0", RuleAccessMasked)
		}
		if _, ok := hasRule(got, RuleAccessNoInitiator); !ok {
			t.Fatalf("expected %s to still fire when initiator_count == 0", RuleAccessNoInitiator)
		}
	})

	t.Run("Hitachi group 0 with initiators and 0 LUNs fires access.masked", func(t *testing.T) {
		got := EvaluateAccessGroup(AccessGroupSnapshot{
			ArrayID:           "arr-1",
			Vendor:            "hitachi",
			GroupID:           "CL1-A,0",
			GroupName:         "0",
			GroupNumber:       0,
			ActivePaths:       1,
			ConfiguredPaths:   1,
			InitiatorCount:    1,
			MappedVolumeCount: 0,
		})
		fMasked, ok := hasRule(got, RuleAccessMasked)
		if !ok {
			t.Fatalf("expected %s when Hitachi group 0 has initiators and 0 LUNs", RuleAccessMasked)
		}
		assertValidFinding(t, fMasked, "access_group", "CL1-A,0", SeverityWarning)
	})
}

func TestEvaluateAccessGroup_InitiatorLoggedOut(t *testing.T) {
	got := EvaluateAccessGroup(AccessGroupSnapshot{
		ArrayID:           "arr-1",
		Vendor:            "hitachi",
		GroupID:           "grp-1",
		GroupName:         "esxi-01",
		GroupNumber:       1,
		ActivePaths:       1,
		ConfiguredPaths:   2,
		InitiatorCount:    2,
		MappedVolumeCount: 1,
		Initiators: []InitiatorSnapshot{
			{InitiatorID: "init-1", InitiatorAddr: "10000000c9a1b2c3", Registered: true, LoggedIn: true},
			{InitiatorID: "init-2", InitiatorAddr: "10000000c9a1b2c4", Registered: true, LoggedIn: false},
			{InitiatorID: "init-3", InitiatorAddr: "10000000c9a1b2c5", Registered: false, LoggedIn: false},
		},
	})
	var loggedOut []Finding
	for _, f := range got {
		if f.RuleID == RuleInitiatorLoggedOut {
			loggedOut = append(loggedOut, f)
		}
	}
	if len(loggedOut) != 1 {
		t.Fatalf("expected 1 %s finding, got %d (%+v)", RuleInitiatorLoggedOut, len(loggedOut), loggedOut)
	}
	assertValidFinding(t, loggedOut[0], "initiator", "init-2", SeverityWarning)
}

func TestEvaluatePool_UsedHigh(t *testing.T) {
	cases := []struct {
		name         string
		used         int64
		usable       int64
		wantRule     bool
		wantSeverity string
	}{
		{name: "0.79 below threshold", used: 79, usable: 100, wantRule: false},
		{name: "0.80 warning", used: 80, usable: 100, wantRule: true, wantSeverity: SeverityWarning},
		{name: "0.90 critical", used: 90, usable: 100, wantRule: true, wantSeverity: SeverityCritical},
		{name: "zero capacity safe", used: 0, usable: 0, wantRule: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := EvaluatePool(PoolSnapshot{
				ArrayID:     "arr-1",
				PoolID:      "pool-1",
				PoolName:    "dp-01",
				UsedBytes:   tc.used,
				UsableBytes: tc.usable,
			})
			f, ok := hasRule(got, RulePoolUsedHigh)
			if ok != tc.wantRule {
				t.Fatalf("has %s = %v, want %v (findings=%+v)", RulePoolUsedHigh, ok, tc.wantRule, got)
			}
			if tc.wantRule {
				assertValidFinding(t, f, "pool", "pool-1", tc.wantSeverity)
			}
		})
	}
}

func TestEvaluatePool_Oversubscribed(t *testing.T) {
	t.Run("fires when subscribed_ratio >= subscription_limit", func(t *testing.T) {
		got := EvaluatePool(PoolSnapshot{
			ArrayID:           "arr-1",
			PoolID:            "pool-over",
			PoolName:          "dp-over",
			UsableBytes:       1000,
			VirtualAllocBytes: 1500,
			SubscriptionLimit: 1.5,
		})
		f, ok := hasRule(got, RulePoolOversubscribed)
		if !ok {
			t.Fatalf("expected %s in %+v", RulePoolOversubscribed, got)
		}
		assertValidFinding(t, f, "pool", "pool-over", SeverityWarning)
	})

	t.Run("suppressed when IsUnlimited is true", func(t *testing.T) {
		got := EvaluatePool(PoolSnapshot{
			ArrayID:           "arr-1",
			PoolID:            "pool-unlim",
			PoolName:          "dp-unlim",
			UsableBytes:       1000,
			VirtualAllocBytes: 5000,
			IsUnlimited:       true,
			SubscriptionLimit: 1.2,
		})
		if _, ok := hasRule(got, RulePoolOversubscribed); ok {
			t.Fatalf("expected %s suppressed when IsUnlimited=true", RulePoolOversubscribed)
		}
	})

	t.Run("suppressed when SubscribedRate is -1 sentinel", func(t *testing.T) {
		got := EvaluatePool(PoolSnapshot{
			ArrayID:           "arr-1",
			PoolID:            "pool-sentinel",
			PoolName:          "dp-sentinel",
			UsableBytes:       1000,
			VirtualAllocBytes: 5000,
			SubscribedRate:    -1,
			SubscriptionLimit: 1.2,
		})
		if _, ok := hasRule(got, RulePoolOversubscribed); ok {
			t.Fatalf("expected %s suppressed when SubscribedRate=-1", RulePoolOversubscribed)
		}
	})
}

func TestEvaluatePool_FullSoon(t *testing.T) {
	days15 := 15.0
	got := EvaluatePool(PoolSnapshot{
		ArrayID:             "arr-1",
		PoolID:              "pool-grow",
		PoolName:            "dp-grow",
		UsableBytes:         1000,
		FreeBytes:           300,
		GrowthBytesPerDay:   20,
		EstimatedDaysToFull: &days15,
	})
	f, ok := hasRule(got, RulePoolFullSoon)
	if !ok {
		t.Fatalf("expected %s in %+v", RulePoolFullSoon, got)
	}
	assertValidFinding(t, f, "pool", "pool-grow", SeverityWarning)

	days31 := 31.0
	gotLater := EvaluatePool(PoolSnapshot{
		ArrayID:             "arr-1",
		PoolID:              "pool-grow",
		PoolName:            "dp-grow",
		UsableBytes:         1000,
		FreeBytes:           620,
		GrowthBytesPerDay:   20,
		EstimatedDaysToFull: &days31,
	})
	if _, ok := hasRule(gotLater, RulePoolFullSoon); ok {
		t.Fatalf("did not expect %s when estimated_days_to_full > 30", RulePoolFullSoon)
	}
}

func TestEvaluateSource_OperationalRules(t *testing.T) {
	t.Run("array.unreachable credential.error and strict >3x collection.stale", func(t *testing.T) {
		got := EvaluateSource(SourceSnapshot{
			SourceID:                "src-1",
			SourceName:              "hitachi-cm-01",
			PollState:               "credential_error",
			ConsecutiveAuthFailures: 4,
			PollIntervalSec:         60,
			SecondsSinceLastSuccess: 181, // strictly > 3*60
			LastSuccessAt:           "2026-12-13T15:00:00Z",
			LastPollAt:              "2026-12-13T15:03:01Z",
			Arrays: []ArraySnapshot{
				{ArrayID: "arr-1", ArrayName: "vsp-g350", UnreachablePolls: 3},
				{ArrayID: "arr-2", ArrayName: "vsp-g700", UnreachablePolls: 2},
			},
		})

		fArr, ok := hasRule(got, RuleArrayUnreachable)
		if !ok {
			t.Fatalf("expected %s in %+v", RuleArrayUnreachable, got)
		}
		assertValidFinding(t, fArr, "array", "arr-1", SeverityCritical)

		fCred, ok := hasRule(got, RuleCredentialError)
		if !ok {
			t.Fatalf("expected %s in %+v", RuleCredentialError, got)
		}
		assertValidFinding(t, fCred, "source", "src-1", SeverityCritical)

		fStale, ok := hasRule(got, RuleCollectionStale)
		if !ok {
			t.Fatalf("expected %s in %+v", RuleCollectionStale, got)
		}
		assertValidFinding(t, fStale, "source", "src-1", SeverityWarning)
	})

	t.Run("exact 3x poll interval is NOT stale", func(t *testing.T) {
		got := EvaluateSource(SourceSnapshot{
			SourceID:                "src-1",
			SourceName:              "hitachi-cm-01",
			PollState:               "ok",
			PollIntervalSec:         60,
			SecondsSinceLastSuccess: 180, // exact 3x: must NOT fire
		})
		if len(got) != 0 {
			t.Fatalf("expected 0 findings at exact 3x boundary, got %+v", got)
		}
	})
}
