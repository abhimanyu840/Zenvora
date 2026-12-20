package netflow

import (
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"time"
)

const (
	v5HeaderLen = 24
	v5RecordLen = 48
	v5MaxCount  = 30
)

var (
	ErrPacketTooShort = errors.New("netflow: packet too short")
	ErrInvalidVersion = errors.New("netflow: invalid protocol version")
	ErrInvalidCount   = errors.New("netflow: invalid record count")
)

// DecodeV5 parses a NetFlow v5 UDP payload into normalized FlowRecord structs.
// It validates version == 5, count <= 30, and exact byte length.
func DecodeV5(payload []byte, exporterIP, tenantID, siteID string, now time.Time) ([]FlowRecord, error) {
	if len(payload) < v5HeaderLen {
		return nil, fmt.Errorf("%w: got %d bytes, need at least %d", ErrPacketTooShort, len(payload), v5HeaderLen)
	}
	version := binary.BigEndian.Uint16(payload[0:2])
	if version != 5 {
		return nil, fmt.Errorf("%w: expected 5, got %d", ErrInvalidVersion, version)
	}
	count := int(binary.BigEndian.Uint16(payload[2:4]))
	if count == 0 || count > v5MaxCount {
		return nil, fmt.Errorf("%w: v5 count=%d (must be 1..%d)", ErrInvalidCount, count, v5MaxCount)
	}
	expectedLen := v5HeaderLen + count*v5RecordLen
	if len(payload) != expectedLen {
		return nil, fmt.Errorf("%w: expected %d bytes for %d records, got %d", ErrPacketTooShort, expectedLen, count, len(payload))
	}

	sysUptimeMs := binary.BigEndian.Uint32(payload[4:8])
	unixSecs := binary.BigEndian.Uint32(payload[8:12])
	unixNsecs := binary.BigEndian.Uint32(payload[12:16])
	samplingInterval := binary.BigEndian.Uint16(payload[22:24])
	samplingRate := uint32(samplingInterval & 0x3FFF)
	if samplingRate == 0 {
		samplingRate = 1
	}

	pktTime := time.Unix(int64(unixSecs), int64(unixNsecs)).UTC()
	if unixSecs == 0 {
		pktTime = now.UTC()
	}

	records := make([]FlowRecord, 0, count)
	for i := 0; i < count; i++ {
		off := v5HeaderLen + i*v5RecordLen
		rec := payload[off : off+v5RecordLen]

		srcIP := net.IPv4(rec[0], rec[1], rec[2], rec[3]).String()
		dstIP := net.IPv4(rec[4], rec[5], rec[6], rec[7]).String()
		inputIf := uint32(binary.BigEndian.Uint16(rec[12:14]))
		outputIf := uint32(binary.BigEndian.Uint16(rec[14:16]))
		packets := uint64(binary.BigEndian.Uint32(rec[16:20]))
		bytes := uint64(binary.BigEndian.Uint32(rec[20:24]))
		firstMs := binary.BigEndian.Uint32(rec[24:28])
		lastMs := binary.BigEndian.Uint32(rec[28:32])
		srcPort := binary.BigEndian.Uint16(rec[32:34])
		dstPort := binary.BigEndian.Uint16(rec[34:36])
		tcpFlags := rec[37]
		proto := rec[38]
		tos := rec[39]
		srcAS := uint32(binary.BigEndian.Uint16(rec[40:42]))
		dstAS := uint32(binary.BigEndian.Uint16(rec[42:44]))

		firstSwitched := pktTime.Add(-time.Duration(int64(sysUptimeMs)-int64(firstMs)) * time.Millisecond)
		lastSwitched := pktTime.Add(-time.Duration(int64(sysUptimeMs)-int64(lastMs)) * time.Millisecond)

		records = append(records, FlowRecord{
			TenantID:        tenantID,
			SiteID:          siteID,
			ExporterIP:      exporterIP,
			ProtocolVersion: "netflow_v5",
			SrcIP:           srcIP,
			DstIP:           dstIP,
			SrcPort:         srcPort,
			DstPort:         dstPort,
			Protocol:        proto,
			TOS:             tos,
			InputIf:         inputIf,
			OutputIf:        outputIf,
			SrcAS:           srcAS,
			DstAS:           dstAS,
			Packets:         packets,
			Bytes:           bytes,
			TCPFlags:        tcpFlags,
			SamplingRate:    samplingRate,
			FirstSwitched:   firstSwitched,
			LastSwitched:    lastSwitched,
			Timestamp:       pktTime,
		})
	}

	return records, nil
}
