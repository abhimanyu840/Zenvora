package cloud

import (
	"context"
	"testing"

	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
)

type mockCloudAdapter struct {
	instances []InstanceMetric
}

func (m *mockCloudAdapter) Collect(_ context.Context, _ Target, _ map[string]string) ([]InstanceMetric, error) {
	return m.instances, nil
}

func TestCollector_Collect_Providers(t *testing.T) {
	t.Parallel()

	creds := vault.NewStaticDevProvider(map[string]map[string]string{
		"tenants/t1/cloud/aws-prod": {
			"access_key_id":     "AKIAEXAMPLE",
			"secret_access_key": "aws-secret",
		},
		"tenants/t1/cloud/azure-prod": {
			"tenant_id":     "az-t",
			"client_id":     "az-c",
			"client_secret": "az-s",
		},
		"tenants/t1/cloud/gcp-prod": {
			"service_account_json": `{"type":"service_account"}`,
		},
	})

	c := NewCollector(creds, map[string]CloudAdapter{
		"aws": &mockCloudAdapter{
			instances: []InstanceMetric{
				{InstanceID: "i-0abc", Region: "us-east-1", Healthy: true, CPUPercent: 44.5},
			},
		},
	})

	for _, tc := range []Target{
		{TenantID: "t1", SiteID: "cloud", TargetID: "aws-prod", Provider: "aws", Region: "us-east-1", SecretRef: "cloud/aws-prod"},
		{TenantID: "t1", SiteID: "cloud", TargetID: "azure-prod", Provider: "azure", Region: "eastus", SecretRef: "cloud/azure-prod"},
		{TenantID: "t1", SiteID: "cloud", TargetID: "gcp-prod", Provider: "gcp", Region: "us-central1", SecretRef: "cloud/gcp-prod"},
	} {
		env, err := c.Collect(context.Background(), tc)
		if err != nil {
			t.Fatalf("Collect(%s): %v", tc.Provider, err)
		}
		if env.GetTenantId() != "t1" || env.GetHostId() != tc.TargetID {
			t.Fatalf("unexpected envelope identity for %s", tc.Provider)
		}
		if len(env.GetMetrics().GetSamples()) != 2 {
			t.Fatalf("got %d samples for %s, want 2", len(env.GetMetrics().GetSamples()), tc.Provider)
		}
	}
}
