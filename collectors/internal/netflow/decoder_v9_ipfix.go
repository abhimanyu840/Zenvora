package netflow

import (
	"encoding/binary"
	"fmt"
	"net"
	"time"
)

const (
	v9HeaderLen    = 20
	ipfixHeaderLen = 16
	varLenMarker   = 0xFFFF
)

// DecodeV9 parses a NetFlow v9 packet, updating cache with any Template/Options FlowSets
// and returning decoded FlowRecords from Data FlowSets.
func DecodeV9(payload []byte, exporterIP, tenantID, siteID string, cache *TemplateCache, now time.Time) ([]FlowRecord, error) {
	if len(payload) < v9HeaderLen {
		return nil, fmt.Errorf("%w: v9 header requires %d bytes, got %d", ErrPacketTooShort, v9HeaderLen, len(payload))
	}
	version := binary.BigEndian.Uint16(payload[0:2])
	if version != 9 {
		return nil, fmt.Errorf("%w: expected 9, got %d", ErrInvalidVersion, version)
	}
	unixSecs := binary.BigEndian.Uint32(payload[8:12])
	domainID := binary.BigEndian.Uint32(payload[16:20])

	pktTime := time.Unix(int64(unixSecs), 0).UTC()
	if unixSecs == 0 {
		pktTime = now.UTC()
	}

	var records []FlowRecord
	off := v9HeaderLen
	for off+4 <= len(payload) {
		flowSetID := binary.BigEndian.Uint16(payload[off : off+2])
		fsLen := int(binary.BigEndian.Uint16(payload[off+2 : off+4]))
		if fsLen < 4 || off+fsLen > len(payload) {
			return records, fmt.Errorf("%w: invalid v9 flowset length %d at offset %d", ErrPacketTooShort, fsLen, off)
		}
		body := payload[off+4 : off+fsLen]
		off += fsLen

		switch {
		case flowSetID == 0:
			parseV9Templates(body, exporterIP, domainID, cache, now)
		case flowSetID == 1:
			parseV9OptionsTemplates(body, exporterIP, domainID, cache, now)
		case flowSetID >= 256:
			tpl, ok := cache.Get(TemplateKey{ExporterIP: exporterIP, DomainID: domainID, TemplateID: flowSetID}, now)
			if !ok {
				continue
			}
			recs := decodeDataSet(body, tpl, "netflow_v9", exporterIP, tenantID, siteID, pktTime)
			records = append(records, recs...)
		}
	}
	return records, nil
}

// DecodeIPFIX parses an IPFIX (RFC 7011, version 10) packet, updating cache with any
// Template/Options Sets and returning decoded FlowRecords from Data Sets.
func DecodeIPFIX(payload []byte, exporterIP, tenantID, siteID string, cache *TemplateCache, now time.Time) ([]FlowRecord, error) {
	if len(payload) < ipfixHeaderLen {
		return nil, fmt.Errorf("%w: ipfix header requires %d bytes, got %d", ErrPacketTooShort, ipfixHeaderLen, len(payload))
	}
	version := binary.BigEndian.Uint16(payload[0:2])
	if version != 10 {
		return nil, fmt.Errorf("%w: expected 10, got %d", ErrInvalidVersion, version)
	}
	msgLen := int(binary.BigEndian.Uint16(payload[2:4]))
	if msgLen < ipfixHeaderLen || msgLen > len(payload) {
		return nil, fmt.Errorf("%w: ipfix length %d invalid for payload %d", ErrPacketTooShort, msgLen, len(payload))
	}
	exportTime := binary.BigEndian.Uint32(payload[4:8])
	domainID := binary.BigEndian.Uint32(payload[12:16])

	pktTime := time.Unix(int64(exportTime), 0).UTC()
	if exportTime == 0 {
		pktTime = now.UTC()
	}

	var records []FlowRecord
	off := ipfixHeaderLen
	for off+4 <= msgLen {
		setID := binary.BigEndian.Uint16(payload[off : off+2])
		setLen := int(binary.BigEndian.Uint16(payload[off+2 : off+4]))
		if setLen < 4 || off+setLen > msgLen {
			return records, fmt.Errorf("%w: invalid ipfix set length %d at offset %d", ErrPacketTooShort, setLen, off)
		}
		body := payload[off+4 : off+setLen]
		off += setLen

		switch {
		case setID == 2:
			parseIPFIXTemplates(body, exporterIP, domainID, false, cache, now)
		case setID == 3:
			parseIPFIXTemplates(body, exporterIP, domainID, true, cache, now)
		case setID >= 256:
			tpl, ok := cache.Get(TemplateKey{ExporterIP: exporterIP, DomainID: domainID, TemplateID: setID}, now)
			if !ok {
				continue
			}
			recs := decodeDataSet(body, tpl, "ipfix", exporterIP, tenantID, siteID, pktTime)
			records = append(records, recs...)
		}
	}
	return records, nil
}

func parseV9Templates(body []byte, exporterIP string, domainID uint32, cache *TemplateCache, now time.Time) {
	off := 0
	for off+4 <= len(body) {
		tplID := binary.BigEndian.Uint16(body[off : off+2])
		fieldCount := int(binary.BigEndian.Uint16(body[off+2 : off+4]))
		off += 4
		if fieldCount == 0 || off+fieldCount*4 > len(body) {
			break
		}
		fields := make([]TemplateField, 0, fieldCount)
		for i := 0; i < fieldCount; i++ {
			ft := binary.BigEndian.Uint16(body[off : off+2])
			fl := binary.BigEndian.Uint16(body[off+2 : off+4])
			off += 4
			fields = append(fields, TemplateField{Type: ft, Length: fl})
		}
		cache.Put(Template{
			Key:    TemplateKey{ExporterIP: exporterIP, DomainID: domainID, TemplateID: tplID},
			Fields: fields,
		}, now)
	}
}

func parseV9OptionsTemplates(body []byte, exporterIP string, domainID uint32, cache *TemplateCache, now time.Time) {
	off := 0
	for off+6 <= len(body) {
		tplID := binary.BigEndian.Uint16(body[off : off+2])
		scopeLen := int(binary.BigEndian.Uint16(body[off+2 : off+4]))
		optLen := int(binary.BigEndian.Uint16(body[off+4 : off+6]))
		off += 6
		totalBytes := scopeLen + optLen
		if totalBytes == 0 || off+totalBytes > len(body) || totalBytes%4 != 0 {
			break
		}
		fieldCount := totalBytes / 4
		fields := make([]TemplateField, 0, fieldCount)
		for i := 0; i < fieldCount; i++ {
			ft := binary.BigEndian.Uint16(body[off : off+2])
			fl := binary.BigEndian.Uint16(body[off+2 : off+4])
			off += 4
			fields = append(fields, TemplateField{Type: ft, Length: fl})
		}
		cache.Put(Template{
			Key:       TemplateKey{ExporterIP: exporterIP, DomainID: domainID, TemplateID: tplID},
			Fields:    fields,
			IsOptions: true,
			ScopeLen:  scopeLen / 4,
		}, now)
	}
}

func parseIPFIXTemplates(body []byte, exporterIP string, domainID uint32, isOptions bool, cache *TemplateCache, now time.Time) {
	off := 0
	hdrSize := 4
	if isOptions {
		hdrSize = 6
	}
	for off+hdrSize <= len(body) {
		tplID := binary.BigEndian.Uint16(body[off : off+2])
		fieldCount := int(binary.BigEndian.Uint16(body[off+2 : off+4]))
		scopeCount := 0
		if isOptions {
			scopeCount = int(binary.BigEndian.Uint16(body[off+4 : off+6]))
		}
		off += hdrSize
		if fieldCount == 0 {
			break
		}
		fields := make([]TemplateField, 0, fieldCount)
		valid := true
		for i := 0; i < fieldCount; i++ {
			if off+4 > len(body) {
				valid = false
				break
			}
			rawType := binary.BigEndian.Uint16(body[off : off+2])
			fl := binary.BigEndian.Uint16(body[off+2 : off+4])
			off += 4
			isEnt := (rawType & 0x8000) != 0
			ft := rawType & 0x7FFF
			var entID uint32
			if isEnt {
				if off+4 > len(body) {
					valid = false
					break
				}
				entID = binary.BigEndian.Uint32(body[off : off+4])
				off += 4
			}
			fields = append(fields, TemplateField{
				Type:         ft,
				Length:       fl,
				EnterpriseID: entID,
				IsEnterprise: isEnt,
			})
		}
		if !valid {
			break
		}
		cache.Put(Template{
			Key:       TemplateKey{ExporterIP: exporterIP, DomainID: domainID, TemplateID: tplID},
			Fields:    fields,
			IsOptions: isOptions,
			ScopeLen:  scopeCount,
		}, now)
	}
}

func decodeDataSet(body []byte, tpl Template, protoVer, exporterIP, tenantID, siteID string, pktTime time.Time) []FlowRecord {
	if len(tpl.Fields) == 0 {
		return nil
	}
	var records []FlowRecord
	off := 0
	for off < len(body) {
		rec := FlowRecord{
			TenantID:        tenantID,
			SiteID:          siteID,
			ExporterIP:      exporterIP,
			ProtocolVersion: protoVer,
			SamplingRate:    1,
			Timestamp:       pktTime,
		}
		recStart := off
		ok := true
		for _, f := range tpl.Fields {
			var flen int
			if f.Length == varLenMarker {
				if off >= len(body) {
					ok = false
					break
				}
				b0 := body[off]
				off++
				if b0 < 255 {
					flen = int(b0)
				} else {
					if off+2 > len(body) {
						ok = false
						break
					}
					flen = int(binary.BigEndian.Uint16(body[off : off+2]))
					off += 2
				}
			} else {
				flen = int(f.Length)
			}
			if off+flen > len(body) {
				ok = false
				break
			}
			val := body[off : off+flen]
			off += flen
			if !f.IsEnterprise {
				applyIEField(&rec, f.Type, val)
			}
		}
		if !ok || off == recStart {
			break
		}
		records = append(records, rec)
	}
	return records
}

func applyIEField(rec *FlowRecord, ieType uint16, val []byte) {
	switch ieType {
	case 1: // IN_BYTES
		rec.Bytes = readUint(val)
	case 2: // IN_PKTS
		rec.Packets = readUint(val)
	case 4: // PROTOCOL
		if len(val) >= 1 {
			rec.Protocol = val[0]
		}
	case 5: // SRC_TOS
		if len(val) >= 1 {
			rec.TOS = val[0]
		}
	case 6: // TCP_FLAGS
		if len(val) >= 1 {
			rec.TCPFlags = val[0]
		}
	case 7: // L4_SRC_PORT
		if len(val) == 2 {
			rec.SrcPort = binary.BigEndian.Uint16(val)
		}
	case 8: // IPV4_SRC_ADDR
		if len(val) == 4 {
			rec.SrcIP = net.IP(val).String()
		}
	case 10: // INPUT_SNMP
		rec.InputIf = uint32(readUint(val))
	case 11: // L4_DST_PORT
		if len(val) == 2 {
			rec.DstPort = binary.BigEndian.Uint16(val)
		}
	case 12: // IPV4_DST_ADDR
		if len(val) == 4 {
			rec.DstIP = net.IP(val).String()
		}
	case 14: // OUTPUT_SNMP
		rec.OutputIf = uint32(readUint(val))
	case 16: // SRC_AS
		rec.SrcAS = uint32(readUint(val))
	case 17: // DST_AS
		rec.DstAS = uint32(readUint(val))
	case 27: // IPV6_SRC_ADDR
		if len(val) == 16 {
			rec.SrcIP = net.IP(val).String()
		}
	case 28: // IPV6_DST_ADDR
		if len(val) == 16 {
			rec.DstIP = net.IP(val).String()
		}
	}
}

func readUint(b []byte) uint64 {
	switch len(b) {
	case 1:
		return uint64(b[0])
	case 2:
		return uint64(binary.BigEndian.Uint16(b))
	case 4:
		return uint64(binary.BigEndian.Uint32(b))
	case 8:
		return binary.BigEndian.Uint64(b)
	default:
		var v uint64
		for _, x := range b {
			v = (v << 8) | uint64(x)
		}
		return v
	}
}
