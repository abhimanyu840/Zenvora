package shard

import (
	"fmt"
	"testing"
)

func TestConsistentHashRingEmpty(t *testing.T) {
	ring := NewConsistentHashRing(nil, 0)
	if owner, ok := ring.Owner("t1", "s1", "host-1"); ok || owner != "" {
		t.Fatalf("expected empty ring to return (\"\", false), got (%q, %v)", owner, ok)
	}
	var nilRing *ConsistentHashRing
	if owner, ok := nilRing.Owner("t1", "s1", "host-1"); ok || owner != "" {
		t.Fatalf("expected nil ring to return (\"\", false), got (%q, %v)", owner, ok)
	}
}

func TestConsistentHashRingDeterministic(t *testing.T) {
	peers := []string{"collector-0", "collector-1", "collector-2", "collector-3"}
	ring := NewConsistentHashRing(peers, DefaultVirtualNodes)

	for i := 0; i < 200; i++ {
		target := fmt.Sprintf("host-%04d", i)
		first, ok1 := ring.Owner("tenant-a", "site-1", target)
		if !ok1 || first == "" {
			t.Fatalf("expected valid owner for %s, got (%q, %v)", target, first, ok1)
		}
		for attempt := 0; attempt < 5; attempt++ {
			again, ok2 := ring.Owner("tenant-a", "site-1", target)
			if !ok2 || again != first {
				t.Fatalf("non-deterministic owner for %s: got %q, want %q", target, again, first)
			}
		}
	}
}

func TestConsistentHashRingStabilityAddAndRemoveNode(t *testing.T) {
	const totalKeys = 2000
	peers4 := []string{"collector-0", "collector-1", "collector-2", "collector-3"}
	peers5 := []string{"collector-0", "collector-1", "collector-2", "collector-3", "collector-4"}

	ring4 := NewConsistentHashRing(peers4, DefaultVirtualNodes)
	ring5 := NewConsistentHashRing(peers5, DefaultVirtualNodes)

	movedAdd := 0
	moduloMovedAdd := 0
	for i := 0; i < totalKeys; i++ {
		target := fmt.Sprintf("switch-%05d", i)
		o4, ok4 := ring4.Owner("tenant-1", "site-dc1", target)
		o5, ok5 := ring5.Owner("tenant-1", "site-dc1", target)
		if !ok4 || !ok5 {
			t.Fatalf("expected valid owners for %s", target)
		}
		if o4 != o5 {
			movedAdd++
		}
		if ShardForTarget("tenant-1", "site-dc1", target, 4) != ShardForTarget("tenant-1", "site-dc1", target, 5) {
			moduloMovedAdd++
		}
	}

	movePct := float64(movedAdd) / float64(totalKeys) * 100.0
	modPct := float64(moduloMovedAdd) / float64(totalKeys) * 100.0
	t.Logf("add node (4->5): consistent_hash moved %d/%d (%.2f%%), modulo moved %d/%d (%.2f%%)",
		movedAdd, totalKeys, movePct, moduloMovedAdd, totalKeys, modPct)

	if movePct >= 35.0 {
		t.Fatalf("expected consistent hash movement < 35%% on 4->5 scale-out, got %.2f%%", movePct)
	}
	if modPct <= movePct {
		t.Fatalf("expected modulo movement (%.2f%%) to exceed consistent hash movement (%.2f%%)", modPct, movePct)
	}

	// Remove node (5 -> 4): every key that stays on a surviving node must keep its owner.
	movedRemove := 0
	for i := 0; i < totalKeys; i++ {
		target := fmt.Sprintf("switch-%05d", i)
		o5, _ := ring5.Owner("tenant-1", "site-dc1", target)
		o4, _ := ring4.Owner("tenant-1", "site-dc1", target)
		if o5 != "collector-4" && o4 != o5 {
			movedRemove++
		}
	}
	if movedRemove != 0 {
		t.Fatalf("expected 0 keys on surviving nodes to move when removing collector-4, got %d", movedRemove)
	}
}

func TestOwnsTargetByModeFallback(t *testing.T) {
	peers := []string{"collector-0", "collector-1", "collector-2"}
	ring := NewConsistentHashRing(peers, DefaultVirtualNodes)

	for i := 0; i < 100; i++ {
		target := fmt.Sprintf("router-%03d", i)
		// Empty mode and ModeModulo must match OwnsTarget in ring.go identically.
		for shardIdx := 0; shardIdx < 3; shardIdx++ {
			want := OwnsTarget("t1", "s1", target, shardIdx, 3)
			if got := OwnsTargetByMode("", "t1", "s1", target, peers[shardIdx], shardIdx, 3, ring); got != want {
				t.Fatalf("empty mode mismatch for %s shard %d: got %v, want %v", target, shardIdx, got, want)
			}
			if got := OwnsTargetByMode(ModeModulo, "t1", "s1", target, peers[shardIdx], shardIdx, 3, ring); got != want {
				t.Fatalf("modulo mode mismatch for %s shard %d: got %v, want %v", target, shardIdx, got, want)
			}
		}

		// ModeConsistentHash must assign exactly one owner among peers.
		owners := 0
		for _, p := range peers {
			if OwnsTargetByMode(ModeConsistentHash, "t1", "s1", target, p, 0, 3, ring) {
				owners++
			}
		}
		if owners != 1 {
			t.Fatalf("expected exactly 1 consistent_hash owner for %s, got %d", target, owners)
		}
	}
}
