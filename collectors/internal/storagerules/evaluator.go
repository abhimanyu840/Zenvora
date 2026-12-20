// Package storagerules implements deterministic storage health rule evaluation
// matching storage/rules/path-and-capacity.v1.yaml (OneView parity).
package storagerules

import (
	"fmt"
	"math"
	"strings"
)

const (
	// StateFiring is the Finding.State value when a rule condition holds.
	StateFiring = "firing"

	SeverityInfo     = "info"
	SeverityWarning  = "warning"
	SeverityCritical = "critical"

	RulePathSingle        = "path.single"
	RulePathReduced       = "path.reduced"
	RulePathDown          = "path.down"
	RuleInitiatorLoggedOut = "initiator.logged_out"
	RuleAccessMasked      = "access.masked"
	RuleAccessNoInitiator = "access.no_initiator"
	RulePoolUsedHigh      = "pool.used_high"
	RulePoolOversubscribed = "pool.oversubscribed"
	RulePoolFullSoon      = "pool.full_soon"
	RuleArrayUnreachable  = "array.unreachable"
	RuleCredentialError   = "credential.error"
	RuleCollectionStale   = "collection.stale"

	DefaultPoolUsedWarnRatio          = 0.80
	DefaultPoolUsedCritRatio          = 0.90
	DefaultDaysToFullWarning          = 30.0
	DefaultConsecutiveUnreachablePolls = 3
	DefaultStaleMultiplier            = int64(3)
)

// Finding represents an evaluated storage health rule outcome ready for alerts and Problems.
type Finding struct {
	RuleID     string
	EntityKind string
	EntityID   string
	Severity   string
	State      string
	Reason     string
	Evidence   map[string]any
}

// InitiatorSnapshot captures the registration and port-login state of a storage initiator.
type InitiatorSnapshot struct {
	InitiatorID   string
	InitiatorAddr string
	Registered    bool
	LoggedIn      bool
}

// AccessGroupSnapshot captures the path, initiator, and volume-mapping state of an access group.
type AccessGroupSnapshot struct {
	ArrayID           string
	Vendor            string
	GroupID           string
	GroupName         string
	GroupNumber       int
	ActivePaths       int
	ConfiguredPaths   int
	InitiatorCount    int
	MappedVolumeCount int
	Initiators        []InitiatorSnapshot
}

// PoolSnapshot captures capacity, thin-provisioning subscription, and growth state for a storage pool.
type PoolSnapshot struct {
	ArrayID             string
	PoolID              string
	PoolName            string
	UsedBytes           int64
	UsableBytes         int64
	FreeBytes           int64
	VirtualAllocBytes   int64
	IsUnlimited         bool
	SubscribedRate      float64
	SubscriptionLimit   float64
	GrowthBytesPerDay   float64
	EstimatedDaysToFull *float64
}

// ArraySnapshot captures reachability state for a storage array.
type ArraySnapshot struct {
	ArrayID          string
	ArrayName        string
	SourceID         string
	UnreachablePolls int
	LastSuccessAt    string
}

// SourceSnapshot captures operational poll state for a storage collector source and its arrays.
type SourceSnapshot struct {
	SourceID                string
	SourceName              string
	PollState               string
	ConsecutiveAuthFailures int
	PollIntervalSec         int64
	SecondsSinceLastSuccess int64
	LastSuccessAt           string
	LastPollAt              string
	Arrays                  []ArraySnapshot
}

// EvaluateAccessGroup evaluates path and access rules (path.down, path.single,
// path.reduced, initiator.logged_out, access.no_initiator, access.masked) against g.
func EvaluateAccessGroup(g AccessGroupSnapshot) []Finding {
	var findings []Finding

	if g.ActivePaths == 0 && g.InitiatorCount > 0 {
		findings = append(findings, Finding{
			RuleID:     RulePathDown,
			EntityKind: "access_group",
			EntityID:   g.GroupID,
			Severity:   SeverityCritical,
			State:      StateFiring,
			Reason: fmt.Sprintf(
				"All paths down on access group %s: 0 active paths with %d registered initiators.",
				g.GroupName, g.InitiatorCount,
			),
			Evidence: map[string]any{
				"group_id":         g.GroupID,
				"group_name":       g.GroupName,
				"active_paths":     g.ActivePaths,
				"configured_paths": g.ConfiguredPaths,
				"initiator_count":  g.InitiatorCount,
				"array_id":         g.ArrayID,
			},
		})
	}

	if g.ActivePaths == 1 && g.ConfiguredPaths > 1 {
		findings = append(findings, Finding{
			RuleID:     RulePathSingle,
			EntityKind: "access_group",
			EntityID:   g.GroupID,
			Severity:   SeverityWarning,
			State:      StateFiring,
			Reason: fmt.Sprintf(
				"Single active path on access group %s: %d of %d configured paths active.",
				g.GroupName, g.ActivePaths, g.ConfiguredPaths,
			),
			Evidence: map[string]any{
				"group_id":         g.GroupID,
				"group_name":       g.GroupName,
				"active_paths":     g.ActivePaths,
				"configured_paths": g.ConfiguredPaths,
				"array_id":         g.ArrayID,
			},
		})
	}

	if g.ActivePaths > 0 && g.ActivePaths < g.ConfiguredPaths {
		findings = append(findings, Finding{
			RuleID:     RulePathReduced,
			EntityKind: "access_group",
			EntityID:   g.GroupID,
			Severity:   SeverityWarning,
			State:      StateFiring,
			Reason: fmt.Sprintf(
				"Path redundancy reduced on access group %s: %d of %d configured paths active.",
				g.GroupName, g.ActivePaths, g.ConfiguredPaths,
			),
			Evidence: map[string]any{
				"group_id":         g.GroupID,
				"group_name":       g.GroupName,
				"active_paths":     g.ActivePaths,
				"configured_paths": g.ConfiguredPaths,
				"array_id":         g.ArrayID,
			},
		})
	}

	for _, init := range g.Initiators {
		if init.Registered && !init.LoggedIn {
			entityID := init.InitiatorID
			if entityID == "" {
				entityID = init.InitiatorAddr
			}
			findings = append(findings, Finding{
				RuleID:     RuleInitiatorLoggedOut,
				EntityKind: "initiator",
				EntityID:   entityID,
				Severity:   SeverityWarning,
				State:      StateFiring,
				Reason: fmt.Sprintf(
					"Initiator %s is registered on %s but not logged in on any port.",
					init.InitiatorAddr, g.ArrayID,
				),
				Evidence: map[string]any{
					"initiator_id":   init.InitiatorID,
					"initiator_addr": init.InitiatorAddr,
					"group_id":       g.GroupID,
					"logged_in":      init.LoggedIn,
					"array_id":       g.ArrayID,
				},
			})
		}
	}

	if g.MappedVolumeCount == 0 && !isHitachiDefaultEmptyHostGroup0(g) {
		findings = append(findings, Finding{
			RuleID:     RuleAccessMasked,
			EntityKind: "access_group",
			EntityID:   g.GroupID,
			Severity:   SeverityWarning,
			State:      StateFiring,
			Reason: fmt.Sprintf(
				"Access group %s has no mapped volumes (masked).",
				g.GroupName,
			),
			Evidence: map[string]any{
				"group_id":            g.GroupID,
				"group_name":          g.GroupName,
				"mapped_volume_count": g.MappedVolumeCount,
				"initiator_count":     g.InitiatorCount,
				"array_id":            g.ArrayID,
			},
		})
	}

	if g.InitiatorCount == 0 {
		findings = append(findings, Finding{
			RuleID:     RuleAccessNoInitiator,
			EntityKind: "access_group",
			EntityID:   g.GroupID,
			Severity:   SeverityInfo,
			State:      StateFiring,
			Reason: fmt.Sprintf(
				"Access group %s has no registered initiators.",
				g.GroupName,
			),
			Evidence: map[string]any{
				"group_id":            g.GroupID,
				"group_name":          g.GroupName,
				"initiator_count":     g.InitiatorCount,
				"mapped_volume_count": g.MappedVolumeCount,
				"array_id":            g.ArrayID,
			},
		})
	}

	return findings
}

// isHitachiDefaultEmptyHostGroup0 implements exclude.hitachi.default_empty_host_group_0
// from storage/rules/path-and-capacity.v1.yaml:19-27.
func isHitachiDefaultEmptyHostGroup0(g AccessGroupSnapshot) bool {
	return strings.EqualFold(strings.TrimSpace(g.Vendor), "hitachi") &&
		g.GroupNumber == 0 &&
		g.InitiatorCount == 0
}

// EvaluatePool evaluates capacity rules (pool.used_high, pool.oversubscribed,
// pool.full_soon) against p.
func EvaluatePool(p PoolSnapshot) []Finding {
	var findings []Finding

	if p.UsableBytes > 0 {
		usedRatio := clampRatio(float64(p.UsedBytes) / float64(p.UsableBytes))
		if usedRatio >= DefaultPoolUsedWarnRatio {
			severity := SeverityWarning
			if usedRatio >= DefaultPoolUsedCritRatio {
				severity = SeverityCritical
			}
			usedPct := math.Round(usedRatio*1000.0) / 10.0
			findings = append(findings, Finding{
				RuleID:     RulePoolUsedHigh,
				EntityKind: "pool",
				EntityID:   p.PoolID,
				Severity:   severity,
				State:      StateFiring,
				Reason: fmt.Sprintf(
					"Pool %s utilization is high (%.1f%% used of %d bytes).",
					p.PoolName, usedPct, p.UsableBytes,
				),
				Evidence: map[string]any{
					"pool_id":      p.PoolID,
					"pool_name":    p.PoolName,
					"used_bytes":   p.UsedBytes,
					"usable_bytes": p.UsableBytes,
					"used_ratio":   usedRatio,
					"array_id":     p.ArrayID,
				},
			})
		}
	}

	if !p.IsUnlimited && p.SubscribedRate >= 0 && p.SubscriptionLimit > 0 {
		var subscribedRatio float64
		hasRatio := false
		if p.UsableBytes > 0 && p.VirtualAllocBytes >= 0 && (p.VirtualAllocBytes > 0 || p.SubscribedRate == 0) {
			subscribedRatio = float64(p.VirtualAllocBytes) / float64(p.UsableBytes)
			hasRatio = true
		} else if p.SubscribedRate > 0 {
			subscribedRatio = p.SubscribedRate
			hasRatio = true
		}
		if hasRatio && subscribedRatio >= p.SubscriptionLimit {
			findings = append(findings, Finding{
				RuleID:     RulePoolOversubscribed,
				EntityKind: "pool",
				EntityID:   p.PoolID,
				Severity:   SeverityWarning,
				State:      StateFiring,
				Reason: fmt.Sprintf(
					"Pool %s is oversubscribed: subscribed ratio %.2f meets or exceeds limit %.2f.",
					p.PoolName, subscribedRatio, p.SubscriptionLimit,
				),
				Evidence: map[string]any{
					"pool_id":                p.PoolID,
					"pool_name":              p.PoolName,
					"virtual_alloc_bytes":    p.VirtualAllocBytes,
					"usable_bytes":           p.UsableBytes,
					"subscribed_ratio":       subscribedRatio,
					"subscription_limit":     p.SubscriptionLimit,
					"subscription_unlimited": p.IsUnlimited,
					"array_id":               p.ArrayID,
				},
			})
		}
	}

	if p.GrowthBytesPerDay > 0 {
		var daysToFull float64
		hasDays := false
		if p.EstimatedDaysToFull != nil {
			daysToFull = *p.EstimatedDaysToFull
			hasDays = true
		} else if p.UsableBytes > 0 && p.FreeBytes >= 0 {
			daysToFull = float64(p.FreeBytes) / p.GrowthBytesPerDay
			hasDays = true
		}
		if hasDays && daysToFull >= 0 && daysToFull <= DefaultDaysToFullWarning {
			findings = append(findings, Finding{
				RuleID:     RulePoolFullSoon,
				EntityKind: "pool",
				EntityID:   p.PoolID,
				Severity:   SeverityWarning,
				State:      StateFiring,
				Reason: fmt.Sprintf(
					"Pool %s is projected to fill in %.1f days at %.0f bytes/day.",
					p.PoolName, daysToFull, p.GrowthBytesPerDay,
				),
				Evidence: map[string]any{
					"pool_id":               p.PoolID,
					"pool_name":             p.PoolName,
					"free_bytes":            p.FreeBytes,
					"growth_bytes_per_day":  p.GrowthBytesPerDay,
					"estimated_days_to_full": daysToFull,
					"array_id":              p.ArrayID,
				},
			})
		}
	}

	return findings
}

// EvaluateArray evaluates operational reachability for a single array snapshot.
func EvaluateArray(a ArraySnapshot) []Finding {
	if a.UnreachablePolls < DefaultConsecutiveUnreachablePolls {
		return nil
	}
	return []Finding{{
		RuleID:     RuleArrayUnreachable,
		EntityKind: "array",
		EntityID:   a.ArrayID,
		Severity:   SeverityCritical,
		State:      StateFiring,
		Reason: fmt.Sprintf(
			"Array %s has been unreachable for %d consecutive polls.",
			a.ArrayName, a.UnreachablePolls,
		),
		Evidence: map[string]any{
			"array_id":          a.ArrayID,
			"array_name":        a.ArrayName,
			"source_id":         a.SourceID,
			"unreachable_polls": a.UnreachablePolls,
			"last_success_at":   a.LastSuccessAt,
		},
	}}
}

// EvaluateSource evaluates operational rules (array.unreachable, credential.error,
// collection.stale) against s and its associated arrays.
func EvaluateSource(s SourceSnapshot) []Finding {
	var findings []Finding

	for _, arr := range s.Arrays {
		if arr.SourceID == "" {
			arr.SourceID = s.SourceID
		}
		if arr.LastSuccessAt == "" {
			arr.LastSuccessAt = s.LastSuccessAt
		}
		findings = append(findings, EvaluateArray(arr)...)
	}

	if s.PollState == "credential_error" {
		findings = append(findings, Finding{
			RuleID:     RuleCredentialError,
			EntityKind: "source",
			EntityID:   s.SourceID,
			Severity:   SeverityCritical,
			State:      StateFiring,
			Reason: fmt.Sprintf(
				"Source %s entered credential_error after %d failed login attempts.",
				s.SourceName, s.ConsecutiveAuthFailures,
			),
			Evidence: map[string]any{
				"source_id":                 s.SourceID,
				"source_name":               s.SourceName,
				"poll_state":                s.PollState,
				"consecutive_auth_failures": s.ConsecutiveAuthFailures,
				"last_poll_at":              s.LastPollAt,
			},
		})
	}

	if s.PollIntervalSec > 0 && s.SecondsSinceLastSuccess > s.PollIntervalSec*DefaultStaleMultiplier {
		thresholdSec := s.PollIntervalSec * DefaultStaleMultiplier
		findings = append(findings, Finding{
			RuleID:     RuleCollectionStale,
			EntityKind: "source",
			EntityID:   s.SourceID,
			Severity:   SeverityWarning,
			State:      StateFiring,
			Reason: fmt.Sprintf(
				"Source %s collection is stale: %ds since last success (threshold %ds = 3x %ds).",
				s.SourceName, s.SecondsSinceLastSuccess, thresholdSec, s.PollIntervalSec,
			),
			Evidence: map[string]any{
				"source_id":                  s.SourceID,
				"source_name":                s.SourceName,
				"poll_interval_sec":          s.PollIntervalSec,
				"seconds_since_last_success": s.SecondsSinceLastSuccess,
				"last_success_at":            s.LastSuccessAt,
			},
		})
	}

	return findings
}

func clampRatio(v float64) float64 {
	if math.IsNaN(v) || v < 0 {
		return 0
	}
	if v > 1 {
		return 1
	}
	return v
}
