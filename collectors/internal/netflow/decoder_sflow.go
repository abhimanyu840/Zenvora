package netflow

import (
	"encoding/binary"
	"fmt"
	"net"
	"time"
)

// DecodeSFlowV5 parses an sFlow v5 UDP payload into normalized FlowRecord structs.
func DecodeSFlowV5(payload []byte, exporterIP, tenantID, siteID string, now time.Time) ([]FlowRecord, error) {
	if len(payload) < 28 {
		return nil, fmt.Errorf("%w: sflow v5 header requires at least 28 bytes, got %d", ErrPacketTooShort, len(payload))
	}
	version := binary.BigEndian.Uint32(payload[0:4])
	if version != 5 {
		return nil, fmt.Errorf("%w: expected sflow 5, got %d", ErrInvalidVersion, version)
	}
	addrType := binary.BigEndian.Uint32(payload[4:8])
	off := 8
	switch addrType {
	case 1: // IPv4
		if off+4 > len(payload) {
			return nil, ErrPacketTooShort
		}
		off += 4
	case 2: // IPv6
		if off+16 > len(payload) {
			return nil, ErrPacketTooShort
		}
		off += 16
	default:
		return nil, fmt.Errorf("%w: unsupported sflow agent address type %d", ErrInvalidVersion, addrType)
	}

	if off+16 > len(payload) {
		return nil, ErrPacketTooShort
	}
	// subAgentID := binary.BigEndian.Uint32(payload[off : off+4])
	// seqNum := binary.BigEndian.Uint32(payload[off+4 : off+8])
	// uptime := binary.BigEndian.Uint32(payload[off+8 : off+12])
	numSamples := int(binary.BigEndian.Uint32(payload[off+12 : off+16]))
	off += 16

	pktTime := now.UTC()
	var records []FlowRecord

	for s := 0; s < numSamples; s++ {
		if off+8 > len(payload) {
			return records, ErrPacketTooShort
		}
		sampleType := binary.BigEndian.Uint32(payload[off : off+4])
		sampleLen := int(binary.BigEndian.Uint32(payload[off+4 : off+8]))
		off += 8
		if sampleLen < 0 || off+sampleLen > len(payload) {
			return records, ErrPacketTooShort
		}
		sampleBody := payload[off : off+sampleLen]
		off += sampleLen

		enterprise := sampleType >> 12
		format := sampleType & 0xFFF
		if enterprise != 0 {
			continue
		}
		switch format {
		case 1: // Flow Sample
			recs := parseSFlowFlowSample(sampleBody, false, exporterIP, tenantID, siteID, pktTime)
			records = append(records, recs...)
		case 3: // Expanded Flow Sample
			recs := parseSFlowFlowSample(sampleBody, true, exporterIP, tenantID, siteID, pktTime)
			records = append(records, recs...)
		case 2, 4: // Counter Sample / Expanded Counter Sample
			// Valid sample type; no flow records emitted.
		}
	}

	return records, nil
}

func parseSFlowFlowSample(body []byte, expanded bool, exporterIP, tenantID, siteID string, pktTime time.Time) []FlowRecord {
	var samplingRate uint32
	var inputIf, outputIf uint32
	var numRecords int
	off := 0

	if !expanded {
		if len(body) < 32 {
			return nil
		}
		samplingRate = binary.BigEndian.Uint32(body[8:12])
		inputIf = binary.BigEndian.Uint32(body[20:24])
		outputIf = binary.BigEndian.Uint32(body[24:28])
		numRecords = int(binary.BigEndian.Uint32(body[28:32]))
		off = 32
	} else {
		if len(body) < 44 {
			return nil
		}
		samplingRate = binary.BigEndian.Uint32(body[12:16])
		inputIf = binary.BigEndian.Uint32(body[28:32])
		outputIf = binary.BigEndian.Uint32(body[36:40])
		numRecords = int(binary.BigEndian.Uint32(body[40:44]))
		off = 44
	}
	if samplingRate == 0 {
		samplingRate = 1
	}

	var records []FlowRecord
	for r := 0; r < numRecords; r++ {
		if off+8 > len(body) {
			break
		}
		recType := binary.BigEndian.Uint32(body[off : off+4])
		recLen := int(binary.BigEndian.Uint32(body[off+4 : off+8]))
		off += 8
		if recLen < 0 || off+recLen > len(body) {
			break
		}
		recBody := body[off : off+recLen]
		off += recLen

		if recType == 1 { // Raw Packet Header
			if rec, ok := parseSFlowRawHeader(recBody, samplingRate, inputIf, outputIf, exporterIP, tenantID, siteID, pktTime); ok {
				records = append(records, rec)
			}
		}
	}
	return records
}

func parseSFlowRawHeader(body []byte, samplingRate, inputIf, outputIf uint32, exporterIP, tenantID, siteID string, pktTime time.Time) (FlowRecord, bool) {
	if len(body) < 16 {
		return FlowRecord{}, false
	}
	hdrProto := binary.BigEndian.Uint32(body[0:4])
	frameLen := binary.BigEndian.Uint32(body[4:8])
	hdrSize := int(binary.BigEndian.Uint32(body[12:16]))
	if hdrProto != 1 || hdrSize <= 0 || 16+hdrSize > len(body) {
		return FlowRecord{}, false
	}
	pkt := body[16 : 16+hdrSize]

	rec := FlowRecord{
		TenantID:        tenantID,
		SiteID:          siteID,
		ExporterIP:      exporterIP,
		ProtocolVersion: "sflow_v5",
		InputIf:         inputIf,
		OutputIf:        outputIf,
		Packets:         uint64(samplingRate),
		Bytes:           uint64(frameLen) * uint64(samplingRate),
		SamplingRate:    samplingRate,
		Timestamp:       pktTime,
	}

	// Ethernet header (14 bytes)
	if len(pkt) < 14 {
		return FlowRecord{}, false
	}
	etherType := binary.BigEndian.Uint16(pkt[12:14])
	l3Off := 14
	if etherType == 0x8100 && len(pkt) >= 18 { // 802.1Q VLAN
		etherType = binary.BigEndian.Uint16(pkt[16:18])
		l3Off = 18
	}

	switch etherType {
	case 0x0800: // IPv4
		if len(pkt) < l3Off+20 {
			return FlowRecord{}, false
		}
		ihl := int(pkt[l3Off]&0x0F) * 4
		if ihl < 20 || len(pkt) < l3Off+ihl {
			return FlowRecord{}, false
		}
		rec.TOS = pkt[l3Off+1]
		rec.Protocol = pkt[l3Off+9]
		rec.SrcIP = net.IP(pkt[l3Off+12 : l3Off+16]).String()
		rec.DstIP = net.IP(pkt[l3Off+16 : l3Off+20]).String()
		dissectL4(pkt[l3Off+ihl:], &rec)
		return rec, true
	case 0x86DD: // IPv6
		if len(pkt) < l3Off+40 {
			return FlowRecord{}, false
		}
		rec.Protocol = pkt[l3Off+6]
		rec.SrcIP = net.IP(pkt[l3Off+8 : l3Off+24]).String()
		rec.DstIP = net.IP(pkt[l3Off+24 : l3Off+40]).String()
		dissectL4(pkt[l3Off+40:], &rec)
		return rec, true
	default:
		return FlowRecord{}, false
	}
}

func dissectL4(l4 []byte, rec *FlowRecord) {
	switch rec.Protocol {
	case 6: // TCP
		if len(l4) >= 14 {
			rec.SrcPort = binary.BigEndian.Uint16(l4[0:2])
			rec.DstPort = binary.BigEndian.Uint16(l4[2:4])
			rec.TCPFlags = l4[13]
		}
	case 17: // UDP
		if len(l4) >= 4 {
			rec.SrcPort = binary.BigEndian.Uint16(l4[0:2])
			rec.DstPort = binary.BigEndian.Uint16(l4[2:4])
		}
	}
}
