package snmp

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/gosnmp/gosnmp"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// SNMPClient abstracts gosnmp.GoSNMP for unit testing.
type SNMPClient interface {
	Connect() error
	Close() error
	Get(oids []string) (*gosnmp.SnmpPacket, error)
	GetBulk(oids []string, nonRepeaters uint8, maxRepetitions uint32) (*gosnmp.SnmpPacket, error)
}

type gosnmpAdapter struct {
	client *gosnmp.GoSNMP
}

func (a *gosnmpAdapter) Connect() error {
	return a.client.Connect()
}

func (a *gosnmpAdapter) Close() error {
	if a.client.Conn == nil {
		return nil
	}
	return a.client.Conn.Close()
}

func (a *gosnmpAdapter) Get(oids []string) (*gosnmp.SnmpPacket, error) {
	return a.client.Get(oids)
}

func (a *gosnmpAdapter) GetBulk(oids []string, nonRepeaters uint8, maxRepetitions uint32) (*gosnmp.SnmpPacket, error) {
	return a.client.GetBulk(oids, nonRepeaters, maxRepetitions)
}

// ClientFactory constructs an SNMPClient for a target and its resolved credentials.
type ClientFactory func(target Target, creds map[string]string) (SNMPClient, error)

// Target describes an SNMP v2c or v3 polling target.
type Target struct {
	TenantID  string
	SiteID    string
	TargetID  string
	Host      string
	Port      uint16
	Version   string // "2c" or "3"
	SecretRef string
	OIDs      []string
}

// DefaultClientFactory builds a real gosnmp.GoSNMP client for SNMP v2c or v3 USM AuthPriv.
func DefaultClientFactory(target Target, creds map[string]string) (SNMPClient, error) {
	port := target.Port
	if port == 0 {
		port = 161
	}
	g := &gosnmp.GoSNMP{
		Target:    target.Host,
		Port:      port,
		Transport: "udp",
		Timeout:   5 * time.Second,
		Retries:   2,
	}

	switch strings.ToLower(strings.TrimSpace(target.Version)) {
	case "", "2c":
		community := creds["community"]
		if community == "" {
			community = "public"
		}
		g.Version = gosnmp.Version2c
		g.Community = community
	case "3":
		username := creds["username"]
		authPass := creds["auth_pass"]
		privPass := creds["priv_pass"]
		if username == "" || authPass == "" || privPass == "" {
			return nil, errors.New("snmp v3 requires username, auth_pass, and priv_pass")
		}
		g.Version = gosnmp.Version3
		g.SecurityModel = gosnmp.UserSecurityModel
		g.MsgFlags = gosnmp.AuthPriv
		g.SecurityParameters = &gosnmp.UsmSecurityParameters{
			UserName:                 username,
			AuthenticationProtocol:   gosnmp.SHA256,
			AuthenticationPassphrase: authPass,
			PrivacyProtocol:          gosnmp.AES,
			PrivacyPassphrase:        privPass,
		}
	default:
		return nil, fmt.Errorf("unsupported snmp version %q", target.Version)
	}

	return &gosnmpAdapter{client: g}, nil
}

// Collector polls SNMP targets and produces canonical Envelope batches.
type Collector struct {
	creds   vault.CredentialProvider
	factory ClientFactory
}

// NewCollector constructs an SNMP Collector.
func NewCollector(creds vault.CredentialProvider, factory ClientFactory) *Collector {
	if factory == nil {
		factory = DefaultClientFactory
	}
	return &Collector{
		creds:   creds,
		factory: factory,
	}
}

// Collect fetches per-tenant credentials, polls target OIDs, and returns an Envelope.
func (c *Collector) Collect(ctx context.Context, target Target) (*ingestv1.Envelope, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(target.TenantID) == "" || strings.TrimSpace(target.TargetID) == "" {
		return nil, errors.New("tenant_id and target_id are required")
	}
	if len(target.OIDs) == 0 {
		return nil, errors.New("at least one OID is required")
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

	pkt, err := client.Get(target.OIDs)
	if err != nil {
		return nil, fmt.Errorf("snmp get %s: %w", target.TargetID, err)
	}
	if pkt == nil {
		return nil, fmt.Errorf("snmp get %s: empty packet", target.TargetID)
	}

	now := timestamppb.Now()
	samples := make([]*ingestv1.MetricSample, 0, len(pkt.Variables))
	for _, pdu := range pkt.Variables {
		sample, ok := pduToSample(pdu, target, now)
		if ok {
			samples = append(samples, sample)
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

func pduToSample(pdu gosnmp.SnmpPDU, target Target, ts *timestamppb.Timestamp) (*ingestv1.MetricSample, bool) {
	labels := map[string]string{
		"collector": "snmp",
		"site_id":   target.SiteID,
		"oid":       pdu.Name,
	}

	switch pdu.Type {
	case gosnmp.Counter32, gosnmp.Counter64, gosnmp.TimeTicks:
		val := gosnmp.ToBigInt(pdu.Value).Uint64()
		return &ingestv1.MetricSample{
			MetricName:   "snmp.oid.counter",
			Unit:         "count",
			Kind:         ingestv1.MetricKind_METRIC_KIND_COUNTER,
			Labels:       labels,
			Timestamp:    ts,
			CounterValue: val,
		}, true
	case gosnmp.Integer, gosnmp.Gauge32, gosnmp.Uinteger32:
		val, _ := gosnmp.ToBigInt(pdu.Value).Float64()
		return &ingestv1.MetricSample{
			MetricName: "snmp.oid.gauge",
			Unit:       "1",
			Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
			Labels:     labels,
			Timestamp:  ts,
			Value:      val,
		}, true
	default:
		return nil, false
	}
}
