package netflow

import (
	"context"
	"encoding/binary"
	"fmt"
	"net"
	"testing"
	"time"
)

func buildV5Packet(srcIP, dstIP [4]byte, srcPort, dstPort uint16, proto uint8, pkts, bytes uint32) []byte {
	pkt := make([]byte, v5HeaderLen+v5RecordLen)
	binary.BigEndian.PutUint16(pkt[0:2], 5) // version
	binary.BigEndian.PutUint16(pkt[2:4], 1) // count
	binary.BigEndian.PutUint32(pkt[4:8], 1000)
	binary.BigEndian.PutUint32(pkt[8:12], 1700000000)
	binary.BigEndian.PutUint16(pkt[22:24], 1) // sampling interval = 1

	rec := pkt[v5HeaderLen:]
	copy(rec[0:4], srcIP[:])
	copy(rec[4:8], dstIP[:])
	binary.BigEndian.PutUint16(rec[12:14], 1) // inputIf
	binary.BigEndian.PutUint16(rec[14:16], 2) // outputIf
	binary.BigEndian.PutUint32(rec[16:20], pkts)
	binary.BigEndian.PutUint32(rec[20:24], bytes)
	binary.BigEndian.PutUint32(rec[24:28], 900)
	binary.BigEndian.PutUint32(rec[28:32], 1000)
	binary.BigEndian.PutUint16(rec[32:34], srcPort)
	binary.BigEndian.PutUint16(rec[34:36], dstPort)
	rec[37] = 0x18 // PSH+ACK
	rec[38] = proto
	rec[39] = 0
	binary.BigEndian.PutUint16(rec[40:42], 64512)
	binary.BigEndian.PutUint16(rec[42:44], 64513)
	return pkt
}

func TestV5AndFlowAgg(t *testing.T) {
	now := time.Unix(1700000000, 0).UTC()
	pkt := buildV5Packet([4]byte{10, 0, 0, 1}, [4]byte{10, 0, 0, 2}, 44321, 443, 6, 10, 1500)

	recs, err := DecodeV5(pkt, "192.0.2.1", "tenant-a", "site-1", now)
	if err != nil {
		t.Fatalf("DecodeV5 failed: %v", err)
	}
	if len(recs) != 1 {
		t.Fatalf("expected 1 record, got %d", len(recs))
	}
	r := recs[0]
	if r.SrcIP != "10.0.0.1" || r.DstIP != "10.0.0.2" || r.SrcPort != 44321 || r.DstPort != 443 {
		t.Fatalf("unexpected decoded tuple: %+v", r)
	}
	if r.TenantID != "tenant-a" || r.SiteID != "site-1" || r.ProtocolVersion != "netflow_v5" {
		t.Fatalf("unexpected metadata: %+v", r)
	}

	// Invalid version
	bad := append([]byte(nil), pkt...)
	binary.BigEndian.PutUint16(bad[0:2], 9)
	if _, err := DecodeV5(bad, "192.0.2.1", "tenant-a", "site-1", now); err == nil {
		t.Fatal("expected error for invalid v5 version")
	}

	// Test flowagg: CollapseEphemeralPorts + __overflow__
	agg := NewAggregator(AggregatorConfig{
		MaxActiveFlows:         5,
		FlushInterval:          time.Second,
		CollapseEphemeralPorts: true,
	})
	for i := 0; i < 4; i++ {
		rec := r
		rec.SrcPort = uint16(1000 + i)
		agg.Add(rec)
	}
	// At 4/5 = 80%, next ephemeral port >= 32768 should collapse to 0
	eph := r
	eph.SrcPort = 55000
	agg.Add(eph)
	if agg.Stats().CollapsedPorts.Load() == 0 {
		t.Fatal("expected ephemeral port to collapse at >=80% capacity")
	}

	// Next distinct tuple exceeds MaxActiveFlows=5 -> __overflow__
	ov := r
	ov.DstPort = 8080
	ov.SrcPort = 1234
	agg.Add(ov)
	if agg.Stats().Overflowed.Load() != 1 {
		t.Fatalf("expected 1 overflowed record, got %d", agg.Stats().Overflowed.Load())
	}

	flushed := agg.Flush()
	foundOverflow := false
	for _, f := range flushed {
		if f.Overflow && f.Key.SrcIP == OverflowBucketLabel {
			foundOverflow = true
		}
	}
	if !foundOverflow {
		t.Fatal("expected __overflow__ bucket in flushed flows")
	}
}

func TestTemplateCacheLRUTTL(t *testing.T) {
	cache := NewTemplateCache(2, 10*time.Minute)
	t0 := time.Unix(1700000000, 0).UTC()

	k1 := TemplateKey{ExporterIP: "192.0.2.1", DomainID: 1, TemplateID: 256}
	k2 := TemplateKey{ExporterIP: "192.0.2.1", DomainID: 1, TemplateID: 257}
	k3 := TemplateKey{ExporterIP: "192.0.2.1", DomainID: 1, TemplateID: 258}

	cache.Put(Template{Key: k1}, t0)
	cache.Put(Template{Key: k2}, t0)
	// Touch k1 so k2 becomes LRU
	if _, ok := cache.Get(k1, t0.Add(time.Second)); !ok {
		t.Fatal("expected k1 hit")
	}
	// Insert k3 -> evicts k2
	cache.Put(Template{Key: k3}, t0.Add(2*time.Second))
	if _, ok := cache.Get(k2, t0.Add(3*time.Second)); ok {
		t.Fatal("expected k2 to be evicted")
	}
	if cache.Stats().Evictions.Load() != 1 {
		t.Fatalf("expected 1 eviction, got %d", cache.Stats().Evictions.Load())
	}
	// TTL expiration
	if _, ok := cache.Get(k1, t0.Add(11*time.Minute)); ok {
		t.Fatal("expected k1 to expire after TTL")
	}
	if cache.Stats().Expirations.Load() != 1 {
		t.Fatalf("expected 1 expiration, got %d", cache.Stats().Expirations.Load())
	}
}

func TestV9Decode(t *testing.T) {
	now := time.Unix(1700000000, 0).UTC()
	cache := NewTemplateCache(DefaultMaxTemplates, DefaultTemplateTTL)

	// Build v9 packet: 20B header + Template FlowSet (id=0, len=20) + Data FlowSet (id=256, len=20)
	pkt := make([]byte, 20+20+20)
	binary.BigEndian.PutUint16(pkt[0:2], 9)
	binary.BigEndian.PutUint16(pkt[2:4], 2)
	binary.BigEndian.PutUint32(pkt[8:12], 1700000000)
	binary.BigEndian.PutUint32(pkt[16:20], 1) // sourceID

	// Template FlowSet at 20
	binary.BigEndian.PutUint16(pkt[20:22], 0)  // flowSetID=0
	binary.BigEndian.PutUint16(pkt[22:24], 20) // len=20
	binary.BigEndian.PutUint16(pkt[24:26], 256)
	binary.BigEndian.PutUint16(pkt[26:28], 3) // 3 fields
	binary.BigEndian.PutUint16(pkt[28:30], 8) // IPV4_SRC_ADDR
	binary.BigEndian.PutUint16(pkt[30:32], 4)
	binary.BigEndian.PutUint16(pkt[32:34], 12) // IPV4_DST_ADDR
	binary.BigEndian.PutUint16(pkt[34:36], 4)
	binary.BigEndian.PutUint16(pkt[36:38], 1) // IN_BYTES
	binary.BigEndian.PutUint16(pkt[38:40], 8)

	// Data FlowSet at 40
	binary.BigEndian.PutUint16(pkt[40:42], 256)
	binary.BigEndian.PutUint16(pkt[42:44], 20)
	copy(pkt[44:48], []byte{10, 1, 1, 1})
	copy(pkt[48:52], []byte{10, 1, 1, 2})
	binary.BigEndian.PutUint64(pkt[52:60], 4096)

	recs, err := DecodeV9(pkt, "192.0.2.2", "tenant-v9", "site-1", cache, now)
	if err != nil {
		t.Fatalf("DecodeV9 failed: %v", err)
	}
	if len(recs) != 1 || recs[0].SrcIP != "10.1.1.1" || recs[0].Bytes != 4096 {
		t.Fatalf("unexpected v9 records: %+v", recs)
	}
}

func TestIPFIXDecode(t *testing.T) {
	now := time.Unix(1700000000, 0).UTC()
	cache := NewTemplateCache(DefaultMaxTemplates, DefaultTemplateTTL)

	// 16B header + Template Set (id=2, len=24) + Data Set (id=256, len=16)
	pkt := make([]byte, 16+24+16)
	binary.BigEndian.PutUint16(pkt[0:2], 10) // IPFIX
	binary.BigEndian.PutUint16(pkt[2:4], uint16(len(pkt)))
	binary.BigEndian.PutUint32(pkt[4:8], 1700000000)
	binary.BigEndian.PutUint32(pkt[12:16], 42) // observationDomainID

	// Template Set at 16
	binary.BigEndian.PutUint16(pkt[16:18], 2)
	binary.BigEndian.PutUint16(pkt[18:20], 24)
	binary.BigEndian.PutUint16(pkt[20:22], 256)
	binary.BigEndian.PutUint16(pkt[22:24], 3)
	binary.BigEndian.PutUint16(pkt[24:26], 8) // IPV4_SRC_ADDR
	binary.BigEndian.PutUint16(pkt[26:28], 4)
	binary.BigEndian.PutUint16(pkt[28:30], 7) // L4_SRC_PORT
	binary.BigEndian.PutUint16(pkt[30:32], 2)
	// Enterprise field: bit 15 set + PEN
	binary.BigEndian.PutUint16(pkt[32:34], 0x8000|99)
	binary.BigEndian.PutUint16(pkt[34:36], 2)
	binary.BigEndian.PutUint32(pkt[36:40], 12345)

	// Data Set at 40 (4B hdr + 8B record + 4B padding = 16B, actually exact 4+8=12B, let's use 12B)
	pkt = pkt[:16+24+12]
	binary.BigEndian.PutUint16(pkt[2:4], uint16(len(pkt)))
	binary.BigEndian.PutUint16(pkt[40:42], 256)
	binary.BigEndian.PutUint16(pkt[42:44], 12)
	copy(pkt[44:48], []byte{172, 16, 0, 10})
	binary.BigEndian.PutUint16(pkt[48:50], 8443)
	binary.BigEndian.PutUint16(pkt[50:52], 0xBEEF)

	recs, err := DecodeIPFIX(pkt, "192.0.2.3", "tenant-ipfix", "site-2", cache, now)
	if err != nil {
		t.Fatalf("DecodeIPFIX failed: %v", err)
	}
	if len(recs) != 1 || recs[0].SrcIP != "172.16.0.10" || recs[0].SrcPort != 8443 {
		t.Fatalf("unexpected ipfix records: %+v", recs)
	}
}

func TestSFlowV5Decode(t *testing.T) {
	now := time.Unix(1700000000, 0).UTC()

	// Build minimal sFlow v5 datagram with 1 Flow Sample containing 1 Raw Packet Header (Eth+IPv4+TCP)
	ethIPTCP := make([]byte, 14+20+20)
	binary.BigEndian.PutUint16(ethIPTCP[12:14], 0x0800) // IPv4
	ethIPTCP[14] = 0x45                                 // v4, IHL=5
	ethIPTCP[14+9] = 6                                  // TCP
	copy(ethIPTCP[14+12:14+16], []byte{10, 20, 30, 40})
	copy(ethIPTCP[14+16:14+20], []byte{10, 20, 30, 41})
	binary.BigEndian.PutUint16(ethIPTCP[34:36], 51234) // srcPort
	binary.BigEndian.PutUint16(ethIPTCP[36:38], 443)   // dstPort
	ethIPTCP[34+13] = 0x02                             // SYN

	rawRec := make([]byte, 8+16+len(ethIPTCP))
	binary.BigEndian.PutUint32(rawRec[0:4], 1) // Raw Packet Header
	binary.BigEndian.PutUint32(rawRec[4:8], uint32(16+len(ethIPTCP)))
	binary.BigEndian.PutUint32(rawRec[8:12], 1)                         // Ethernet
	binary.BigEndian.PutUint32(rawRec[12:16], 1500)                     // frameLength
	binary.BigEndian.PutUint32(rawRec[20:24], uint32(len(ethIPTCP)))    // headerSize
	copy(rawRec[24:], ethIPTCP)

	flowSample := make([]byte, 8+32+len(rawRec))
	binary.BigEndian.PutUint32(flowSample[0:4], 1) // Flow Sample
	binary.BigEndian.PutUint32(flowSample[4:8], uint32(32+len(rawRec)))
	binary.BigEndian.PutUint32(flowSample[16:20], 100) // samplingRate = 100
	binary.BigEndian.PutUint32(flowSample[28:32], 3)   // inputIf
	binary.BigEndian.PutUint32(flowSample[32:36], 4)   // outputIf
	binary.BigEndian.PutUint32(flowSample[36:40], 1)   // numRecords
	copy(flowSample[40:], rawRec)

	pkt := make([]byte, 28+len(flowSample))
	binary.BigEndian.PutUint32(pkt[0:4], 5) // sFlow v5
	binary.BigEndian.PutUint32(pkt[4:8], 1) // IPv4 agent
	copy(pkt[8:12], []byte{192, 0, 2, 10})
	binary.BigEndian.PutUint32(pkt[24:28], 1) // numSamples
	copy(pkt[28:], flowSample)

	recs, err := DecodeSFlowV5(pkt, "192.0.2.10", "tenant-sf", "site-1", now)
	if err != nil {
		t.Fatalf("DecodeSFlowV5 failed: %v", err)
	}
	if len(recs) != 1 {
		t.Fatalf("expected 1 sflow record, got %d", len(recs))
	}
	r := recs[0]
	if r.SrcIP != "10.20.30.40" || r.DstPort != 443 || r.Packets != 100 || r.Bytes != 150000 {
		t.Fatalf("unexpected sflow record: %+v", r)
	}
}

func TestListenerBounds(t *testing.T) {
	if _, err := NewListener(Config{Addr: "127.0.0.1:0"}); err == nil {
		t.Fatal("expected error when TenantID is empty")
	}

	l, err := NewListener(Config{
		Addr:           "127.0.0.1:0",
		TenantID:       "tenant-test",
		SiteID:         "site-test",
		PerSourceRPS:   1000,
		PerSourceBurst: 1000,
		QueueDepth:     16,
		Aggregator: AggregatorConfig{
			MaxActiveFlows: 100,
			FlushInterval:  50 * time.Millisecond,
		},
	})
	if err != nil {
		t.Fatalf("NewListener failed: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if err := l.Start(ctx); err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	defer l.Close()

	conn, err := net.Dial("udp", l.Addr())
	if err != nil {
		t.Fatalf("Dial UDP failed: %v", err)
	}
	defer conn.Close()

	pkt := buildV5Packet([4]byte{10, 0, 0, 1}, [4]byte{10, 0, 0, 2}, 12345, 80, 6, 5, 500)
	if _, err := conn.Write(pkt); err != nil {
		t.Fatalf("Write UDP failed: %v", err)
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if l.Aggregator().Stats().RecordsIn.Load() >= 1 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if l.Aggregator().Stats().RecordsIn.Load() < 1 {
		t.Fatal(fmt.Sprintf("expected at least 1 record in flowagg, got %d", l.Aggregator().Stats().RecordsIn.Load()))
	}
}

func TestFlowAggReconciliationAndLateAndSampled(t *testing.T) {
	baseTime := time.Unix(1700001000, 0).UTC()
	agg := NewAggregator(AggregatorConfig{
		MaxActiveFlows:         4,
		FlushInterval:          time.Minute,
		CollapseEphemeralPorts: true,
		LateTolerance:          30 * time.Second,
	})

	// Empty stats formula checks.
	if agg.Stats().ReductionRatio() != 0 {
		t.Fatalf("expected ReductionRatio=0 with no input, got %f", agg.Stats().ReductionRatio())
	}
	if agg.Stats().BytesSaved() != 0 {
		t.Fatalf("expected BytesSaved=0 with no input, got %d", agg.Stats().BytesSaved())
	}

	inputs := []FlowRecord{
		// Normal repeated flow (merges into 1 key)
		{TenantID: "t1", SiteID: "s1", ExporterIP: "192.0.2.1", ProtocolVersion: "netflow_v5", SrcIP: "10.0.0.1", DstIP: "10.0.0.2", SrcPort: 1001, DstPort: 443, Protocol: 6, Packets: 10, Bytes: 1000, TCPFlags: 0x02, SamplingRate: 1, Timestamp: baseTime},
		{TenantID: "t1", SiteID: "s1", ExporterIP: "192.0.2.1", ProtocolVersion: "netflow_v5", SrcIP: "10.0.0.1", DstIP: "10.0.0.2", SrcPort: 1001, DstPort: 443, Protocol: 6, Packets: 20, Bytes: 2500, TCPFlags: 0x10, SamplingRate: 1, Timestamp: baseTime.Add(5 * time.Second)},
		// Sampled flow (SamplingRate > 1; Packets/Bytes preserved verbatim)
		{TenantID: "t1", SiteID: "s1", ExporterIP: "192.0.2.1", ProtocolVersion: "sflow_v5", SrcIP: "10.0.0.3", DstIP: "10.0.0.4", SrcPort: 1002, DstPort: 80, Protocol: 6, Packets: 100, Bytes: 150000, TCPFlags: 0x18, SamplingRate: 100, Timestamp: baseTime.Add(10 * time.Second)},
		// Distinct keys to push occupancy >= 80% (4/4)
		{TenantID: "t1", SiteID: "s1", ExporterIP: "192.0.2.1", ProtocolVersion: "netflow_v9", SrcIP: "10.0.0.5", DstIP: "10.0.0.6", SrcPort: 1003, DstPort: 53, Protocol: 17, Packets: 3, Bytes: 300, SamplingRate: 1, Timestamp: baseTime.Add(20 * time.Second)},
		{TenantID: "t1", SiteID: "s1", ExporterIP: "192.0.2.1", ProtocolVersion: "ipfix", SrcIP: "10.0.0.7", DstIP: "10.0.0.8", SrcPort: 1004, DstPort: 22, Protocol: 6, Packets: 5, Bytes: 500, SamplingRate: 1, Timestamp: baseTime.Add(40 * time.Second)},
		// Ephemeral port at >=80% occupancy (collapses SrcPort 45000 -> 0) and is late (>30s behind watermark baseTime+40s)
		{TenantID: "t1", SiteID: "s1", ExporterIP: "192.0.2.1", ProtocolVersion: "netflow_v5", SrcIP: "10.0.0.9", DstIP: "10.0.0.10", SrcPort: 45000, DstPort: 443, Protocol: 6, Packets: 7, Bytes: 777, SamplingRate: 1, Timestamp: baseTime.Add(-5 * time.Second)},
		// Overflow record (exceeds MaxActiveFlows=4)
		{TenantID: "t1", SiteID: "s1", ExporterIP: "192.0.2.1", ProtocolVersion: "netflow_v5", SrcIP: "10.0.0.11", DstIP: "10.0.0.12", SrcPort: 1005, DstPort: 8443, Protocol: 6, Packets: 9, Bytes: 999, SamplingRate: 1, Timestamp: baseTime.Add(41 * time.Second)},
	}

	var inPackets, inBytes uint64
	for _, r := range inputs {
		inPackets += r.Packets
		inBytes += r.Bytes
		agg.Add(r)
	}

	flushed := agg.Flush()
	var outPackets, outBytes uint64
	foundLate := false
	foundSampled := false
	foundOverflow := false
	for _, f := range flushed {
		outPackets += f.Packets
		outBytes += f.Bytes
		if f.Late {
			foundLate = true
		}
		if f.SamplingRate == 100 {
			foundSampled = true
		}
		if f.Overflow {
			foundOverflow = true
		}
	}

	if inPackets != outPackets || inBytes != outBytes {
		t.Fatalf("reconciliation mismatch: in=(%d pkts, %d bytes) out=(%d pkts, %d bytes)", inPackets, inBytes, outPackets, outBytes)
	}
	if !foundLate || agg.Stats().LateRecords.Load() != 1 {
		t.Fatalf("expected 1 late record preserved, foundLate=%v stat=%d", foundLate, agg.Stats().LateRecords.Load())
	}
	if !foundSampled || agg.Stats().SampledRecords.Load() != 1 {
		t.Fatalf("expected 1 sampled record, foundSampled=%v stat=%d", foundSampled, agg.Stats().SampledRecords.Load())
	}
	if !foundOverflow || agg.Stats().Overflowed.Load() < 1 {
		t.Fatalf("expected overflow bucket, foundOverflow=%v stat=%d", foundOverflow, agg.Stats().Overflowed.Load())
	}
	if agg.Stats().RecordsOut.Load() != uint64(len(flushed)) {
		t.Fatalf("RecordsOut mismatch: got %d want %d", agg.Stats().RecordsOut.Load(), len(flushed))
	}

	wantRatio := float64(agg.Stats().RawBytesIn.Load()) / float64(agg.Stats().AggregatedBytesOut.Load())
	if agg.Stats().ReductionRatio() != wantRatio {
		t.Fatalf("ReductionRatio mismatch: got %f want %f", agg.Stats().ReductionRatio(), wantRatio)
	}
	wantSaved := int64(agg.Stats().RawBytesIn.Load() - agg.Stats().AggregatedBytesOut.Load())
	if wantSaved < 0 {
		wantSaved = 0
	}
	if agg.Stats().BytesSaved() != wantSaved {
		t.Fatalf("BytesSaved mismatch: got %d want %d", agg.Stats().BytesSaved(), wantSaved)
	}
}

func TestFlowAggRawModePoliciesAndLockFreeCallback(t *testing.T) {
	now := time.Unix(1700002000, 0).UTC()
	makeRec := func(i int) FlowRecord {
		return FlowRecord{
			TenantID:        "t1",
			SiteID:          "s1",
			ExporterIP:      "192.0.2.1",
			ProtocolVersion: "netflow_v5",
			SrcIP:           fmt.Sprintf("10.0.0.%d", i%250),
			DstIP:           "10.0.1.1",
			SrcPort:         uint16(1000 + i),
			DstPort:         443,
			Protocol:        6,
			Packets:         1,
			Bytes:           100,
			Timestamp:       now,
		}
	}

	// Default RawMode is "none".
	var defaultForwarded int
	aggNone := NewAggregator(AggregatorConfig{
		MaxActiveFlows: 10,
		OnRawFlow:      func(FlowRecord) { defaultForwarded++ },
	})
	if aggNone.cfg.RawMode != RawModeNone {
		t.Fatalf("expected default RawMode=none, got %q", aggNone.cfg.RawMode)
	}
	if aggNone.cfg.RawSampleRate != DefaultRawSampleRate {
		t.Fatalf("expected default RawSampleRate=%d, got %d", DefaultRawSampleRate, aggNone.cfg.RawSampleRate)
	}
	if aggNone.cfg.MaxOverflowRawPerWindow != DefaultMaxOverflowRawPerWindow {
		t.Fatalf("expected default MaxOverflowRawPerWindow=%d, got %d", DefaultMaxOverflowRawPerWindow, aggNone.cfg.MaxOverflowRawPerWindow)
	}
	if aggNone.cfg.LateTolerance != DefaultLateTolerance {
		t.Fatalf("expected default LateTolerance=%v, got %v", DefaultLateTolerance, aggNone.cfg.LateTolerance)
	}
	for i := 0; i < 5; i++ {
		aggNone.Add(makeRec(i))
	}
	if defaultForwarded != 0 || aggNone.Stats().RawForwarded.Load() != 0 {
		t.Fatalf("RawModeNone forwarded %d records, want 0", defaultForwarded)
	}

	// RawModeAll + lock-free check (calling Len() acquires a.mu; would deadlock if held).
	var allForwarded int
	var aggAll *Aggregator
	aggAll = NewAggregator(AggregatorConfig{
		MaxActiveFlows: 10,
		RawMode:        RawModeAll,
		OnRawFlow: func(FlowRecord) {
			_ = aggAll.Len()
			allForwarded++
		},
	})
	for i := 0; i < 7; i++ {
		aggAll.Add(makeRec(i))
	}
	if allForwarded != 7 || aggAll.Stats().RawForwarded.Load() != 7 {
		t.Fatalf("RawModeAll forwarded %d records, want 7", allForwarded)
	}

	// RawModeSampled with default rate 100.
	var sampledForwarded int
	aggSampled := NewAggregator(AggregatorConfig{
		MaxActiveFlows: 500,
		RawMode:        RawModeSampled,
		OnRawFlow:      func(FlowRecord) { sampledForwarded++ },
	})
	for i := 0; i < 250; i++ {
		aggSampled.Add(makeRec(i))
	}
	if sampledForwarded != 3 || aggSampled.Stats().RawForwarded.Load() != 3 {
		t.Fatalf("RawModeSampled(100) over 250 records forwarded %d, want 3", sampledForwarded)
	}

	// RawModeOnOverflow capped per window and reset on Flush.
	var ovForwarded int
	aggOv := NewAggregator(AggregatorConfig{
		MaxActiveFlows:          2,
		RawMode:                 RawModeOnOverflow,
		MaxOverflowRawPerWindow: 3,
		OnRawFlow:               func(FlowRecord) { ovForwarded++ },
	})
	for i := 0; i < 10; i++ {
		aggOv.Add(makeRec(i))
	}
	if ovForwarded != 3 || aggOv.Stats().RawForwarded.Load() != 3 {
		t.Fatalf("RawModeOnOverflow cap=3 forwarded %d, want 3", ovForwarded)
	}
	_ = aggOv.Flush()
	for i := 0; i < 10; i++ {
		aggOv.Add(makeRec(i + 20))
	}
	if ovForwarded != 6 || aggOv.Stats().RawForwarded.Load() != 6 {
		t.Fatalf("RawModeOnOverflow after flush forwarded %d total, want 6", ovForwarded)
	}
}
