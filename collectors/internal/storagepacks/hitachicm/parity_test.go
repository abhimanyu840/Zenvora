package hitachicm

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/storageengine"
	"github.com/abhimanyu840/Zenvora/collectors/internal/storagerules"
	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
)

type parityFixture struct {
	Fixture         string               `json:"fixture"`
	StorageDeviceID string               `json:"storageDeviceId"`
	Model           string               `json:"model"`
	HostGroups      []parityHostGroupExp `json:"host_groups"`
	Pools           []parityPoolExp      `json:"pools"`
}

type parityHostGroupExp struct {
	Scenario          string `json:"scenario"`
	PortID            string `json:"portId"`
	HostGroupNumber   int    `json:"hostGroupNumber"`
	HostGroupName     string `json:"hostGroupName"`
	WWNCount          int    `json:"wwnCount"`
	LUNCount          int    `json:"lunCount"`
	ConfiguredPaths   int    `json:"configuredPaths"`
	ActivePaths       int    `json:"activePaths"`
	SinglePath        bool   `json:"singlePath"`
	ReducedRedundancy bool   `json:"reducedRedundancy"`
	Down              bool   `json:"down"`
	Masked            bool   `json:"masked"`
	Excluded          bool   `json:"excluded"`
}

type parityPoolExp struct {
	Scenario                  string `json:"scenario"`
	PoolID                    int    `json:"poolId"`
	PoolName                  string `json:"poolName"`
	UsedCapacityRate          int    `json:"usedCapacityRate"`
	VirtualVolumeCapacityRate int    `json:"virtualVolumeCapacityRate"`
	Unlimited                 bool   `json:"unlimited"`
	Status                    string `json:"status"`
}

func TestOneViewParity(t *testing.T) {
	pack := loadSignedHitachiPack(t)
	sim := NewSimulator()
	defer sim.Close()

	const (
		tenantID  = "tenant-1"
		siteID    = "SIFY"
		targetID  = "vsp-g900-01"
		secretRef = "storage/SIFY/vsp-g900-01"
	)

	creds := vault.NewStaticDevProvider(nil)
	if err := creds.Set(tenantID, secretRef, map[string]string{
		"username": DefaultUsername,
		"password": DefaultPassword,
	}); err != nil {
		t.Fatalf("seed StaticDevProvider: %v", err)
	}

	eng := storageengine.NewEngine(creds)
	res, err := eng.PollNow(context.Background(), storageengine.PollRequest{
		TenantID:             tenantID,
		SiteID:               siteID,
		TargetID:             targetID,
		BaseURL:              sim.URL(),
		SecretRef:            secretRef,
		Pack:                 pack,
		Vars:                 map[string]any{"storage_device_id": DefaultStorageDeviceID},
		AllowPrivate:         true,
		AllowHTTP:            true,
		AllowLoopbackForTest: true,
		RequestTimeout:       5 * time.Second,
	})
	if err != nil {
		t.Fatalf("PollNow failed: %v", err)
	}

	fixturePath := filepath.Join(repoRoot(t), "storage", "profiles", "fixtures", "hitachi-cm", "expected-oneview-parity.json")
	fixtureRaw, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatalf("read parity fixture: %v", err)
	}
	var expected parityFixture
	if err := json.Unmarshal(fixtureRaw, &expected); err != nil {
		t.Fatalf("unmarshal parity fixture: %v", err)
	}

	// Build 2-step HostGroupID + LUN join from engine steps.
	accessGroups := buildAccessGroupsFromResult(t, res)
	if len(accessGroups) != len(expected.HostGroups) {
		t.Fatalf("expected %d host groups, got %d", len(expected.HostGroups), len(accessGroups))
	}

	var allFindings []storagerules.Finding
	for _, exp := range expected.HostGroups {
		hgID := fmt.Sprintf("%s:%d", exp.PortID, exp.HostGroupNumber)
		snap, ok := accessGroups[hgID]
		if !ok {
			t.Fatalf("scenario %s: missing joined access group %s", exp.Scenario, hgID)
		}
		if snap.GroupName != exp.HostGroupName {
			t.Errorf("scenario %s: GroupName=%q, want %q", exp.Scenario, snap.GroupName, exp.HostGroupName)
		}
		if snap.InitiatorCount != exp.WWNCount {
			t.Errorf("scenario %s: InitiatorCount=%d, want %d", exp.Scenario, snap.InitiatorCount, exp.WWNCount)
		}
		if snap.MappedVolumeCount != exp.LUNCount {
			t.Errorf("scenario %s: MappedVolumeCount=%d, want %d", exp.Scenario, snap.MappedVolumeCount, exp.LUNCount)
		}
		if snap.ConfiguredPaths != exp.ConfiguredPaths {
			t.Errorf("scenario %s: ConfiguredPaths=%d, want %d", exp.Scenario, snap.ConfiguredPaths, exp.ConfiguredPaths)
		}
		if snap.ActivePaths != exp.ActivePaths {
			t.Errorf("scenario %s: ActivePaths=%d, want %d", exp.Scenario, snap.ActivePaths, exp.ActivePaths)
		}

		findings := storagerules.EvaluateAccessGroup(snap)
		allFindings = append(allFindings, findings...)

		hasSingle := hasRule(findings, storagerules.RulePathSingle)
		hasReduced := hasRule(findings, storagerules.RulePathReduced)
		hasDown := hasRule(findings, storagerules.RulePathDown)
		hasMasked := hasRule(findings, storagerules.RuleAccessMasked)

		if hasSingle != exp.SinglePath {
			t.Errorf("scenario %s: rule %s=%v, want %v", exp.Scenario, storagerules.RulePathSingle, hasSingle, exp.SinglePath)
		}
		// storagerules.EvaluateAccessGroup fires path.reduced only when ActivePaths > 0 && ActivePaths < ConfiguredPaths;
		// when ActivePaths == 0, path.down fires instead.
		wantReduced := exp.ReducedRedundancy && !exp.Down
		if hasReduced != wantReduced {
			t.Errorf("scenario %s: rule %s=%v, want %v", exp.Scenario, storagerules.RulePathReduced, hasReduced, wantReduced)
		}
		if hasDown != exp.Down {
			t.Errorf("scenario %s: rule %s=%v, want %v", exp.Scenario, storagerules.RulePathDown, hasDown, exp.Down)
		}
		if hasMasked != exp.Masked {
			t.Errorf("scenario %s: rule %s=%v, want %v", exp.Scenario, storagerules.RuleAccessMasked, hasMasked, exp.Masked)
		}
		if exp.Excluded && hasMasked {
			t.Errorf("scenario %s: excluded default empty host group 0 must not fire %s", exp.Scenario, storagerules.RuleAccessMasked)
		}
	}

	// Build pool snapshots from emitted "pool" records and evaluate.
	pools := buildPoolsFromResult(t, res)
	if len(pools) != len(expected.Pools) {
		t.Fatalf("expected %d pools, got %d", len(expected.Pools), len(pools))
	}

	for _, exp := range expected.Pools {
		poolID := fmt.Sprintf("%d", exp.PoolID)
		snap, ok := pools[poolID]
		if !ok {
			t.Fatalf("scenario %s: missing emitted pool %s", exp.Scenario, poolID)
		}
		if snap.PoolName != exp.PoolName {
			t.Errorf("scenario %s: PoolName=%q, want %q", exp.Scenario, snap.PoolName, exp.PoolName)
		}
		if snap.IsUnlimited != exp.Unlimited {
			t.Errorf("scenario %s: IsUnlimited=%v, want %v", exp.Scenario, snap.IsUnlimited, exp.Unlimited)
		}

		findings := storagerules.EvaluatePool(snap)
		allFindings = append(allFindings, findings...)

		gotStatus := "normal"
		for _, f := range findings {
			if f.Severity == storagerules.SeverityCritical {
				gotStatus = "critical"
				break
			}
			if f.Severity == storagerules.SeverityWarning {
				gotStatus = "warning"
			}
		}
		if gotStatus != exp.Status {
			t.Errorf("scenario %s: pool status=%q, want %q (findings=%+v)", exp.Scenario, gotStatus, exp.Status, findings)
		}
		if exp.Unlimited && hasRule(findings, storagerules.RulePoolOversubscribed) {
			t.Errorf("scenario %s: unlimited pool (-1 sentinel) must not fire %s", exp.Scenario, storagerules.RulePoolOversubscribed)
		}
	}

	// Zero secrets in serialized engine result or findings.
	assertNoSecrets(t, res, allFindings)
}

func buildAccessGroupsFromResult(t *testing.T, res *storageengine.RunResult) map[string]storagerules.AccessGroupSnapshot {
	t.Helper()

	// Step 1: Index port_detail logins by (portId, hostWwn).
	loginState := make(map[string]bool)
	for _, port := range extractDataSlice(res.Steps["port_detail"]) {
		portID := asString(port["portId"])
		for _, l := range extractDataSlice(port["logins"]) {
			wwn := strings.ToLower(asString(l["hostWwn"]))
			loggedIn, _ := l["isLoggedIn"].(bool)
			loginState[portID+"|"+wwn] = loggedIn
		}
	}

	// Step 1b: Group host-wwns by HostGroupID (portId:hostGroupNumber).
	wwnsByHG := make(map[string][]storagerules.InitiatorSnapshot)
	for _, w := range extractDataSlice(res.Steps["wwns"]) {
		portID := asString(w["portId"])
		hgNum := asInt(w["hostGroupNumber"])
		hgID := fmt.Sprintf("%s:%d", portID, hgNum)
		wwn := strings.ToLower(asString(w["hostWwn"]))
		loggedIn := loginState[portID+"|"+wwn]
		wwnsByHG[hgID] = append(wwnsByHG[hgID], storagerules.InitiatorSnapshot{
			InitiatorID:   wwn,
			InitiatorAddr: wwn,
			Registered:    true,
			LoggedIn:      loggedIn,
		})
	}

	// Step 2: Join luns by HostGroupID (portId:hostGroupNumber).
	lunCountByHG := make(map[string]int)
	for _, lun := range extractDataSlice(res.Steps["luns"]) {
		portID := asString(lun["portId"])
		hgNum := asInt(lun["hostGroupNumber"])
		hgID := fmt.Sprintf("%s:%d", portID, hgNum)
		lunCountByHG[hgID]++
	}

	out := make(map[string]storagerules.AccessGroupSnapshot)
	for _, hg := range extractDataSlice(res.Steps["host_groups"]) {
		portID := asString(hg["portId"])
		hgNum := asInt(hg["hostGroupNumber"])
		hgID := fmt.Sprintf("%s:%d", portID, hgNum)
		inits := wwnsByHG[hgID]
		active := 0
		for _, init := range inits {
			if init.LoggedIn {
				active++
			}
		}
		out[hgID] = storagerules.AccessGroupSnapshot{
			ArrayID:           DefaultStorageDeviceID,
			Vendor:            "hitachi",
			GroupID:           hgID,
			GroupName:         asString(hg["hostGroupName"]),
			GroupNumber:       hgNum,
			ActivePaths:       active,
			ConfiguredPaths:   len(inits),
			InitiatorCount:    len(inits),
			MappedVolumeCount: lunCountByHG[hgID],
			Initiators:        inits,
		}
	}
	return out
}

func buildPoolsFromResult(t *testing.T, res *storageengine.RunResult) map[string]storagerules.PoolSnapshot {
	t.Helper()
	out := make(map[string]storagerules.PoolSnapshot)
	for _, rec := range res.Emitted {
		if rec.Kind != "pool" {
			continue
		}
		for _, p := range extractDataSlice(rec.Data) {
			poolID := asInt(p["poolId"])
			total := asInt64(p["totalPoolCapacity"])
			avail := asInt64(p["availableVolumeCapacity"])
			used := total - avail
			if used < 0 {
				used = 0
			}
			virtRate := asInt(p["virtualVolumeCapacityRate"])
			isUnlimited := virtRate == -1
			var subRate float64
			var virtAlloc int64
			if isUnlimited {
				subRate = -1
			} else {
				subRate = float64(virtRate) / 100.0
				virtAlloc = int64(float64(total) * subRate)
			}
			idStr := fmt.Sprintf("%d", poolID)
			out[idStr] = storagerules.PoolSnapshot{
				ArrayID:           DefaultStorageDeviceID,
				PoolID:            idStr,
				PoolName:          asString(p["poolName"]),
				UsedBytes:         used,
				UsableBytes:       total,
				FreeBytes:         avail,
				VirtualAllocBytes: virtAlloc,
				IsUnlimited:       isUnlimited,
				SubscribedRate:    subRate,
				SubscriptionLimit: 1.0,
			}
		}
	}
	return out
}

func assertNoSecrets(t *testing.T, res *storageengine.RunResult, findings []storagerules.Finding) {
	t.Helper()
	resBytes, err := json.Marshal(res)
	if err != nil {
		t.Fatalf("marshal RunResult: %v", err)
	}
	findBytes, err := json.Marshal(findings)
	if err != nil {
		t.Fatalf("marshal findings: %v", err)
	}
	combined := string(resBytes) + "\n" + string(findBytes)
	for _, forbidden := range []string{DefaultPassword, "sim-session-token"} {
		if strings.Contains(combined, forbidden) {
			t.Fatalf("secret %q leaked in serialized pipeline/rule output", forbidden)
		}
	}
}

func hasRule(findings []storagerules.Finding, ruleID string) bool {
	for _, f := range findings {
		if f.RuleID == ruleID {
			return true
		}
	}
	return false
}

func extractDataSlice(v any) []map[string]any {
	if v == nil {
		return nil
	}
	if m, ok := v.(map[string]any); ok {
		if d, exists := m["data"]; exists {
			return extractDataSlice(d)
		}
		return nil
	}
	rawSlice, ok := v.([]any)
	if !ok {
		if typed, ok2 := v.([]map[string]any); ok2 {
			return typed
		}
		return nil
	}
	out := make([]map[string]any, 0, len(rawSlice))
	for _, item := range rawSlice {
		if m, ok := item.(map[string]any); ok {
			out = append(out, m)
		}
	}
	return out
}

func asString(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return fmt.Sprint(v)
}

func asInt(v any) int {
	switch n := v.(type) {
	case int:
		return n
	case int64:
		return int(n)
	case float64:
		return int(n)
	default:
		return 0
	}
}

func asInt64(v any) int64 {
	switch n := v.(type) {
	case int:
		return int64(n)
	case int64:
		return n
	case float64:
		return int64(n)
	default:
		return 0
	}
}
