package shard

import (
	"fmt"
	"hash/fnv"
	"sort"
)

const (
	// DefaultVirtualNodes is the default number of virtual nodes per peer on the ring.
	DefaultVirtualNodes = 150

	// ModeModulo selects the legacy modulo-based shard assignment in ring.go.
	ModeModulo = "modulo"

	// ModeConsistentHash selects the virtual-node consistent-hash ring.
	ModeConsistentHash = "consistent_hash"
)

type vnodeEntry struct {
	hash uint64
	peer string
}

// ConsistentHashRing partitions (tenantID, siteID, targetID) keys across peers
// using FNV-1a 64-bit virtual nodes. It is immutable after construction and
// safe for concurrent reads.
type ConsistentHashRing struct {
	entries []vnodeEntry
	peers   map[string]struct{}
	vnodes  int
}

// NewConsistentHashRing builds a sorted consistent-hash ring for peers with
// vnodes virtual nodes per peer (defaulting to DefaultVirtualNodes if <= 0).
func NewConsistentHashRing(peers []string, vnodes int) *ConsistentHashRing {
	if vnodes <= 0 {
		vnodes = DefaultVirtualNodes
	}
	peerSet := make(map[string]struct{}, len(peers))
	for _, p := range peers {
		if p != "" {
			peerSet[p] = struct{}{}
		}
	}
	entries := make([]vnodeEntry, 0, len(peerSet)*vnodes)
	for peer := range peerSet {
		for i := 0; i < vnodes; i++ {
			entries = append(entries, vnodeEntry{
				hash: hashVnode(peer, i),
				peer: peer,
			})
		}
	}
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].hash == entries[j].hash {
			return entries[i].peer < entries[j].peer
		}
		return entries[i].hash < entries[j].hash
	})
	return &ConsistentHashRing{
		entries: entries,
		peers:   peerSet,
		vnodes:  vnodes,
	}
}

// Owner returns the peer responsible for (tenantID, siteID, targetID), or
// ("", false) if the ring has no peers.
func (r *ConsistentHashRing) Owner(tenantID, siteID, targetID string) (string, bool) {
	if r == nil || len(r.entries) == 0 {
		return "", false
	}
	keyHash := hashTargetKey(tenantID, siteID, targetID)
	idx := sort.Search(len(r.entries), func(i int) bool {
		return r.entries[i].hash >= keyHash
	})
	if idx == len(r.entries) {
		idx = 0
	}
	return r.entries[idx].peer, true
}

// OwnsTargetByMode evaluates target ownership according to mode. Empty mode or
// ModeModulo delegates directly to OwnsTarget in ring.go for instant rollback.
// ModeConsistentHash delegates to ring.Owner(...) == selfID.
func OwnsTargetByMode(mode, tenantID, siteID, targetID, selfID string, shardIndex, shardCount int, ring *ConsistentHashRing) bool {
	switch mode {
	case "", ModeModulo:
		return OwnsTarget(tenantID, siteID, targetID, shardIndex, shardCount)
	case ModeConsistentHash:
		if ring == nil || selfID == "" {
			return false
		}
		owner, ok := ring.Owner(tenantID, siteID, targetID)
		return ok && owner == selfID
	default:
		return OwnsTarget(tenantID, siteID, targetID, shardIndex, shardCount)
	}
}

func hashTargetKey(tenantID, siteID, targetID string) uint64 {
	h := fnv.New64a()
	_, _ = h.Write([]byte(tenantID))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(siteID))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(targetID))
	return mix64(h.Sum64())
}

func hashVnode(peer string, idx int) uint64 {
	h := fnv.New64a()
	_, _ = h.Write([]byte(peer))
	_, _ = h.Write([]byte{0})
	_, _ = fmt.Fprintf(h, "%d", idx)
	return mix64(h.Sum64())
}

// mix64 applies a SplitMix64 finalizer to eliminate FNV-1a trailing-byte clustering.
func mix64(z uint64) uint64 {
	z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9
	z = (z ^ (z >> 27)) * 0x94d049bb133111eb
	return z ^ (z >> 31)
}
