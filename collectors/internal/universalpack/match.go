package universalpack

import (
	"regexp"
	"sort"
	"strings"
)

const maxMatchPatternLen = 512

// DeviceFingerprint captures observed protocol banners/OIDs for deterministic pack matching.
type DeviceFingerprint struct {
	SysObjectID       string
	SysDescr          string
	HTTPBanner        string
	RedfishODataTypes []string
	APIVersion        string
	SSHUname          string
	WinRMOS           string
}

type candidateMatch struct {
	pack *UniversalPack
	rule MatchRule
}

// MatchDevice evaluates match_rules deterministically by ascending priority (1 = highest),
// tie-breaking by pack_id, and returns the first matching pack and rule.
func MatchDevice(packs []*UniversalPack, fp DeviceFingerprint) (*UniversalPack, *MatchRule, bool) {
	var candidates []candidateMatch
	for _, p := range packs {
		if p == nil {
			continue
		}
		for _, r := range p.MatchRules {
			candidates = append(candidates, candidateMatch{pack: p, rule: r})
		}
	}

	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].rule.Priority != candidates[j].rule.Priority {
			return candidates[i].rule.Priority < candidates[j].rule.Priority
		}
		return candidates[i].pack.PackID < candidates[j].pack.PackID
	})

	for i := range candidates {
		c := &candidates[i]
		if ruleMatches(c.rule, fp) {
			ruleCopy := c.rule
			return c.pack, &ruleCopy, true
		}
	}
	return nil, nil, false
}

func ruleMatches(r MatchRule, fp DeviceFingerprint) bool {
	if len(r.Pattern) == 0 || len(r.Pattern) > maxMatchPatternLen {
		return false
	}

	switch r.Kind {
	case "snmp_sys_object_id_prefix":
		return fp.SysObjectID != "" && strings.HasPrefix(fp.SysObjectID, r.Pattern)
	case "snmp_sys_descr_regex":
		return matchBoundedRegex(r.Pattern, fp.SysDescr)
	case "http_banner_regex":
		return matchBoundedRegex(r.Pattern, fp.HTTPBanner)
	case "redfish_odata_type":
		for _, t := range fp.RedfishODataTypes {
			if t == r.Pattern || strings.Contains(t, r.Pattern) {
				return true
			}
		}
		return false
	case "api_version_probe":
		return fp.APIVersion != "" && strings.Contains(fp.APIVersion, r.Pattern)
	case "ssh_uname_regex":
		return matchBoundedRegex(r.Pattern, fp.SSHUname)
	case "winrm_os_regex":
		return matchBoundedRegex(r.Pattern, fp.WinRMOS)
	default:
		return false
	}
}

func matchBoundedRegex(pattern, target string) bool {
	if target == "" || len(pattern) > maxMatchPatternLen {
		return false
	}
	re, err := regexp.Compile(pattern)
	if err != nil {
		return false
	}
	return re.MatchString(target)
}
