package snmp

import (
	"context"
	"testing"

	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
	"github.com/gosnmp/gosnmp"
)

type mockSNMPClient struct {
	pkt       *gosnmp.SnmpPacket
	connected bool
	closed    bool
}

func (m *mockSNMPClient) Connect() error {
	m.connected = true
	return nil
}

func (m *mockSNMPClient) Close() error {
	m.closed = true
	return nil
}

func (m *mockSNMPClient) Get(_ []string) (*gosnmp.SnmpPacket, error) {
	return m.pkt, nil
}

func (m *mockSNMPClient) GetBulk(_ []string, _ uint8, _ uint32) (*gosnmp.SnmpPacket, error) {
	return m.pkt, nil
}

func TestCollector_Collect_V2cAndV3(t *testing.T) {
	t.Parallel()

	credsProvider := vault.NewStaticDevProvider(map[string]map[string]string{
		"tenants/t1/snmp/sw1": {"community": "ro-secret"},
		"tenants/t1/snmp/sw2": {
			"username":  "netops",
			"auth_pass": "auth-secret-123",
			"priv_pass": "priv-secret-456",
		},
	})

	cases := []struct {
		name      string
		target    Target
		wantUser  string
		wantCount int
	}{
		{
			name: "snmp v2c",
			target: Target{
				TenantID:  "t1",
				SiteID:    "dc1",
				TargetID:  "sw1",
				Host:      "10.0.0.10",
				Version:   "2c",
				SecretRef: "snmp/sw1",
				OIDs:      []string{".1.3.6.1.2.1.1.3.0", ".1.3.6.1.2.1.2.2.1.10.1"},
			},
			wantCount: 2,
		},
		{
			name: "snmp v3 authpriv",
			target: Target{
				TenantID:  "t1",
				SiteID:    "dc1",
				TargetID:  "sw2",
				Host:      "10.0.0.11",
				Version:   "3",
				SecretRef: "snmp/sw2",
				OIDs:      []string{".1.3.6.1.2.1.25.3.3.1.2.1"},
			},
			wantUser:  "netops",
			wantCount: 1,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			mockClient := &mockSNMPClient{
				pkt: &gosnmp.SnmpPacket{
					Variables: []gosnmp.SnmpPDU{
						{Name: ".1.3.6.1.2.1.1.3.0", Type: gosnmp.TimeTicks, Value: uint32(12345)},
						{Name: ".1.3.6.1.2.1.25.3.3.1.2.1", Type: gosnmp.Gauge32, Value: uint(42)},
					},
				},
			}
			if tc.wantCount == 1 {
				mockClient.pkt.Variables = mockClient.pkt.Variables[:1]
			}

			var capturedCreds map[string]string
			c := NewCollector(credsProvider, func(target Target, creds map[string]string) (SNMPClient, error) {
				capturedCreds = creds
				// Also verify DefaultClientFactory succeeds with these creds.
				if _, err := DefaultClientFactory(target, creds); err != nil {
					t.Fatalf("DefaultClientFactory failed: %v", err)
				}
				return mockClient, nil
			})

			env, err := c.Collect(context.Background(), tc.target)
			if err != nil {
				t.Fatalf("Collect: %v", err)
			}
			if !mockClient.connected || !mockClient.closed {
				t.Fatalf("expected Connect and Close to be called")
			}
			if tc.wantUser != "" && capturedCreds["username"] != tc.wantUser {
				t.Fatalf("got username %q, want %q", capturedCreds["username"], tc.wantUser)
			}
			if env.GetTenantId() != "t1" || env.GetHostId() != tc.target.TargetID {
				t.Fatalf("unexpected envelope identity: tenant=%s host=%s", env.GetTenantId(), env.GetHostId())
			}
			batch := env.GetMetrics()
			if batch == nil || len(batch.GetSamples()) != tc.wantCount {
				t.Fatalf("got %d samples, want %d", len(batch.GetSamples()), tc.wantCount)
			}
		})
	}
}
