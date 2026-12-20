package snmp

import (
	"context"
	"errors"
	"fmt"
	"strings"

	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/gosnmp/gosnmp"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	// MaxBulkRepetitions caps GetBulk max-repetitions per request (T-50-06).
	MaxBulkRepetitions uint32 = 50

	// MaxBulkPages caps GetBulk pagination depth per walk (T-50-06).
	MaxBulkPages = 100
)

// BulkOptions configures bounded SNMP GetBulk table polling.
type BulkOptions struct {
	MaxRepetitions uint32
	MaxPages       int
	OIDAllowlist   []string
	CounterWrap    string // "", "auto", or "none"
}

func (o BulkOptions) normalized() BulkOptions {
	if o.MaxRepetitions == 0 {
		o.MaxRepetitions = 25
	} else if o.MaxRepetitions > MaxBulkRepetitions {
		o.MaxRepetitions = MaxBulkRepetitions
	}
	if o.MaxPages <= 0 {
		o.MaxPages = 20
	} else if o.MaxPages > MaxBulkPages {
		o.MaxPages = MaxBulkPages
	}
	return o
}

func isOIDAllowed(oid string, allowlist []string) bool {
	if len(allowlist) == 0 {
		return true
	}
	cleanOID := strings.TrimPrefix(strings.TrimSpace(oid), ".")
	for _, prefix := range allowlist {
		cleanPrefix := strings.TrimPrefix(strings.TrimSpace(prefix), ".")
		if cleanPrefix == "" {
			continue
		}
		if cleanOID == cleanPrefix || strings.HasPrefix(cleanOID, cleanPrefix+".") {
			return true
		}
	}
	return false
}

func oidInSubtree(oid, root string) bool {
	cleanOID := strings.TrimPrefix(strings.TrimSpace(oid), ".")
	cleanRoot := strings.TrimPrefix(strings.TrimSpace(root), ".")
	if cleanRoot == "" {
		return false
	}
	return cleanOID == cleanRoot || strings.HasPrefix(cleanOID, cleanRoot+".")
}

// CollectBulk performs bounded GetBulk walks for each target OID, enforcing
// MaxRepetitions <= 50, MaxPages <= 100, and OIDAllowlist when configured.
func (c *Collector) CollectBulk(ctx context.Context, target Target, opts BulkOptions, tracker *CounterTracker) (*ingestv1.Envelope, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(target.TenantID) == "" || strings.TrimSpace(target.TargetID) == "" {
		return nil, errors.New("tenant_id and target_id are required")
	}
	if len(target.OIDs) == 0 {
		return nil, errors.New("at least one OID is required")
	}

	opts = opts.normalized()
	for _, rootOID := range target.OIDs {
		if !isOIDAllowed(rootOID, opts.OIDAllowlist) {
			return nil, fmt.Errorf("oid %q is outside configured allowlist", rootOID)
		}
	}

	creds, err := c.creds.GetSecret(ctx, target.TenantID, target.SecretRef)
	if err != nil {
		return nil, fmt.Errorf("fetch snmp credentials for target %s: %w", target.TargetID, err)
	}

	client, err := c.factory(target, creds)
	if err != nil {
		return nil, fmt.Errorf("create snmp client for target %s: %w", target.TargetID, err)
	}
	if err := client.Connect(); err != nil {
		return nil, fmt.Errorf("snmp connect %s: %w", target.TargetID, err)
	}
	defer func() {
		_ = client.Close()
	}()

	now := timestamppb.Now()
	samples := make([]*ingestv1.MetricSample, 0)

	for _, rootOID := range target.OIDs {
		cursorOID := rootOID
		for page := 0; page < opts.MaxPages; page++ {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			pkt, err := client.GetBulk([]string{cursorOID}, 0, opts.MaxRepetitions)
			if err != nil {
				return nil, fmt.Errorf("snmp getbulk %s (%s): %w", target.TargetID, cursorOID, err)
			}
			if pkt == nil || len(pkt.Variables) == 0 {
				break
			}

			advanced := false
			stopSubtree := false
			for _, pdu := range pkt.Variables {
				if pdu.Type == gosnmp.EndOfMibView || pdu.Type == gosnmp.NoSuchObject || pdu.Type == gosnmp.NoSuchInstance {
					stopSubtree = true
					break
				}
				if !oidInSubtree(pdu.Name, rootOID) {
					stopSubtree = true
					break
				}
				if !isOIDAllowed(pdu.Name, opts.OIDAllowlist) {
					return nil, fmt.Errorf("oid %q is outside configured allowlist", pdu.Name)
				}

				if sample, ok := pduToSample(pdu, target, now); ok {
					samples = append(samples, sample)
				}

				if tracker != nil && opts.CounterWrap != "none" && (pdu.Type == gosnmp.Counter32 || pdu.Type == gosnmp.Counter64) {
					kind := CounterKind32
					if pdu.Type == gosnmp.Counter64 {
						kind = CounterKind64
					}
					val := gosnmp.ToBigInt(pdu.Value).Uint64()
					key := CounterKey{
						TenantID: target.TenantID,
						SiteID:   target.SiteID,
						TargetID: target.TargetID,
						OID:      pdu.Name,
					}
					if delta, hasDelta, _ := tracker.ComputeDelta(key, kind, val); hasDelta {
						samples = append(samples, &ingestv1.MetricSample{
							MetricName: "snmp.oid.counter.delta",
							Unit:       "count",
							Kind:       ingestv1.MetricKind_METRIC_KIND_COUNTER,
							Labels: map[string]string{
								"collector": "snmp",
								"site_id":   target.SiteID,
								"oid":       pdu.Name,
							},
							Timestamp:    now,
							CounterValue: delta,
						})
					}
				}

				if pdu.Name != cursorOID {
					cursorOID = pdu.Name
					advanced = true
				}
			}

			if stopSubtree || !advanced {
				break
			}
		}
	}

	return &ingestv1.Envelope{
		TenantId:      target.TenantID,
		HostId:        target.TargetID,
		SchemaVersion: 1,
		SentAt:        now,
		Payload: &ingestv1.Envelope_Metrics{
			Metrics: &ingestv1.MetricBatch{
				Samples: samples,
			},
		},
	}, nil
}
