package snmp

import (
	"context"
	"math"
	"strings"
	"testing"

	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
	"github.com/gosnmp/gosnmp"
)

type fakeBulkSNMPClient struct {
	pages        [][]*gosnmp.SnmpPDU
	callIdx      int
	lastMaxReps  uint32
	totalCalls   int
}

func (f *fakeBulkSNMPClient) Connect() error { return nil }
func (f *fakeBulkSNMPClient) Close() error   { return nil }
func (f *fakeBulkSNMPClient) Get(_ []string) (*gosnmp.SnmpPacket, error) {
	return &gosnmp.SnmpPacket{}, nil
}

func (f *fakeBulkSNMPClient) GetBulk(_ []string, _ uint8, maxRepetitions uint32) (*gosnmp.SnmpPacket, error) {
	f.lastMaxReps = maxRepetitions
	f.totalCalls++
	if f.callIdx >= len(f.pages) {
		return &gosnmp.SnmpPacket{}, nil
	}
	pdus := make([]gosnmp.SnmpPDU, 0, len(f.pages[f.callIdx]))
	for _, p := range f.pages[f.callIdx] {
		pdus = append(pdus, *p)
	}
	f.callIdx++
	return &gosnmp.SnmpPacket{Variables: pdus}, nil
}

func TestCounterTracker_Counter32And64WrapAndReset(t *testing.T) {
	tracker := NewCounterTracker(100)
	key32 := CounterKey{TenantID: "t1", SiteID: "s1", TargetID: "sw1", OID: ".1.3.6.1.2.1.2.2.1.10.1"}

	// First observation: no delta.
	if d, ok, reset := tracker.ComputeDelta(key32, CounterKind32, 0xFFFFFFF0); ok || reset || d != 0 {
		t.Fatalf("expected first observation (0, false, false), got (%d, %v, %v)", d, ok, reset)
	}
	// Wraparound: 0xFFFFFFF0 -> 0x00000010 => 32.
	if d, ok, reset := tracker.ComputeDelta(key32, CounterKind32, 0x00000010); !ok || reset || d != 32 {
		t.Fatalf("expected Counter32 wrap delta (32, true, false), got (%d, %v, %v)", d, ok, reset)
	}
	// Reset: 1000 -> 5 => reset=true, hasDelta=false.
	_, _, _ = tracker.ComputeDelta(key32, CounterKind32, 1000)
	if d, ok, reset := tracker.ComputeDelta(key32, CounterKind32, 5); ok || !reset || d != 0 {
		t.Fatalf("expected Counter32 reset (0, false, true), got (%d, %v, %v)", d, ok, reset)
	}

	key64 := CounterKey{TenantID: "t1", SiteID: "s1", TargetID: "sw1", OID: ".1.3.6.1.2.1.31.1.1.1.6.1"}
	if d, ok, reset := tracker.ComputeDelta(key64, CounterKind64, math.MaxUint64-9); ok || reset || d != 0 {
		t.Fatalf("expected first Counter64 observation (0, false, false), got (%d, %v, %v)", d, ok, reset)
	}
	// Wraparound: (MaxUint64 - 9) -> 5 => 15.
	if d, ok, reset := tracker.ComputeDelta(key64, CounterKind64, 5); !ok || reset || d != 15 {
		t.Fatalf("expected Counter64 wrap delta (15, true, false), got (%d, %v, %v)", d, ok, reset)
	}
}

func TestCollectBulk_SubtreeStopAndClamp(t *testing.T) {
	creds := vault.NewStaticDevProvider(map[string]map[string]string{
		"tenants/t1/snmp/sw1": {"community": "public"},
	})
	fake := &fakeBulkSNMPClient{
		pages: [][]*gosnmp.SnmpPDU{
			{
				{Name: ".1.3.6.1.2.1.31.1.1.1.6.1", Type: gosnmp.Counter64, Value: uint64(100)},
				{Name: ".1.3.6.1.2.1.31.1.1.1.6.2", Type: gosnmp.Counter64, Value: uint64(200)},
			},
			{
				// Next OID leaves the .1.3.6.1.2.1.31.1.1.1.6 subtree.
				{Name: ".1.3.6.1.2.1.31.1.1.1.7.1", Type: gosnmp.Counter64, Value: uint64(999)},
			},
		},
	}

	collector := NewCollector(creds, func(_ Target, _ map[string]string) (SNMPClient, error) {
		return fake, nil
	})

	env, err := collector.CollectBulk(context.Background(), Target{
		TenantID:  "t1",
		SiteID:    "dc1",
		TargetID:  "sw1",
		Host:      "10.0.0.10",
		Version:   "2c",
		SecretRef: "snmp/sw1",
		OIDs:      []string{".1.3.6.1.2.1.31.1.1.1.6"},
	}, BulkOptions{
		MaxRepetitions: 200, // should clamp to 50
		MaxPages:       10,
		OIDAllowlist:   []string{".1.3.6.1.2.1.31.1.1.1.6"},
	}, NewCounterTracker(100))
	if err != nil {
		t.Fatalf("CollectBulk failed: %v", err)
	}
	if fake.lastMaxReps != MaxBulkRepetitions {
		t.Fatalf("expected MaxRepetitions clamped to %d, got %d", MaxBulkRepetitions, fake.lastMaxReps)
	}
	if got := len(env.GetMetrics().GetSamples()); got != 2 {
		t.Fatalf("expected 2 in-subtree samples, got %d", got)
	}
}

func TestCollectBulk_MaxPagesBoundAndAllowlistReject(t *testing.T) {
	creds := vault.NewStaticDevProvider(map[string]map[string]string{
		"tenants/t1/snmp/sw1": {"community": "public"},
	})
	fake := &fakeBulkSNMPClient{
		pages: [][]*gosnmp.SnmpPDU{
			{{Name: ".1.3.6.1.2.1.2.2.1.10.1", Type: gosnmp.Counter32, Value: uint(10)}},
			{{Name: ".1.3.6.1.2.1.2.2.1.10.2", Type: gosnmp.Counter32, Value: uint(20)}},
			{{Name: ".1.3.6.1.2.1.2.2.1.10.3", Type: gosnmp.Counter32, Value: uint(30)}},
		},
	}

	collector := NewCollector(creds, func(_ Target, _ map[string]string) (SNMPClient, error) {
		return fake, nil
	})

	// MaxPages = 2 should stop after 2 pages even though page 3 exists.
	env, err := collector.CollectBulk(context.Background(), Target{
		TenantID:  "t1",
		SiteID:    "dc1",
		TargetID:  "sw1",
		Host:      "10.0.0.10",
		Version:   "2c",
		SecretRef: "snmp/sw1",
		OIDs:      []string{".1.3.6.1.2.1.2.2.1.10"},
	}, BulkOptions{
		MaxRepetitions: 10,
		MaxPages:       2,
	}, nil)
	if err != nil {
		t.Fatalf("CollectBulk MaxPages failed: %v", err)
	}
	if fake.totalCalls != 2 {
		t.Fatalf("expected 2 GetBulk calls for MaxPages=2, got %d", fake.totalCalls)
	}
	if got := len(env.GetMetrics().GetSamples()); got != 2 {
		t.Fatalf("expected 2 samples for MaxPages=2, got %d", got)
	}

	// Disallowed OID must be rejected.
	_, err = collector.CollectBulk(context.Background(), Target{
		TenantID:  "t1",
		SiteID:    "dc1",
		TargetID:  "sw1",
		Host:      "10.0.0.10",
		Version:   "2c",
		SecretRef: "snmp/sw1",
		OIDs:      []string{".1.3.6.1.4.1.99999.1"},
	}, BulkOptions{
		OIDAllowlist: []string{".1.3.6.1.2.1.2.2.1.10"},
	}, nil)
	if err == nil || !strings.Contains(err.Error(), "allowlist") {
		t.Fatalf("expected allowlist error, got %v", err)
	}
}
