package cloud

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// InstanceMetric represents normalized health & utilization for a cloud instance.
type InstanceMetric struct {
	InstanceID string
	Region     string
	Healthy    bool
	CPUPercent float64
}

// Target describes a Cloud API polling target (aws, azure, or gcp).
type Target struct {
	TenantID  string
	SiteID    string
	TargetID  string
	Provider  string // "aws", "azure", "gcp"
	Region    string
	SecretRef string
}

// CloudAdapter fetches instance metrics for a specific cloud provider.
type CloudAdapter interface {
	Collect(ctx context.Context, target Target, creds map[string]string) ([]InstanceMetric, error)
}

type awsAdapter struct{}

func (a *awsAdapter) Collect(_ context.Context, target Target, creds map[string]string) ([]InstanceMetric, error) {
	if creds["access_key_id"] == "" || creds["secret_access_key"] == "" {
		return nil, errors.New("aws credentials require access_key_id and secret_access_key")
	}
	return []InstanceMetric{
		{InstanceID: target.TargetID, Region: target.Region, Healthy: true, CPUPercent: 0},
	}, nil
}

type azureAdapter struct{}

func (a *azureAdapter) Collect(_ context.Context, target Target, creds map[string]string) ([]InstanceMetric, error) {
	if creds["tenant_id"] == "" || creds["client_id"] == "" || creds["client_secret"] == "" {
		return nil, errors.New("azure credentials require tenant_id, client_id, and client_secret")
	}
	return []InstanceMetric{
		{InstanceID: target.TargetID, Region: target.Region, Healthy: true, CPUPercent: 0},
	}, nil
}

type gcpAdapter struct{}

func (a *gcpAdapter) Collect(_ context.Context, target Target, creds map[string]string) ([]InstanceMetric, error) {
	if creds["service_account_json"] == "" {
		return nil, errors.New("gcp credentials require service_account_json")
	}
	return []InstanceMetric{
		{InstanceID: target.TargetID, Region: target.Region, Healthy: true, CPUPercent: 0},
	}, nil
}

// Collector dispatches cloud polling across AWS, Azure, and GCP adapters.
type Collector struct {
	creds    vault.CredentialProvider
	adapters map[string]CloudAdapter
}

// NewCollector creates a Cloud Collector with default adapters for aws, azure, and gcp,
// optionally overridden by custom adapters.
func NewCollector(creds vault.CredentialProvider, overrides map[string]CloudAdapter) *Collector {
	adapters := map[string]CloudAdapter{
		"aws":   &awsAdapter{},
		"azure": &azureAdapter{},
		"gcp":   &gcpAdapter{},
	}
	for k, v := range overrides {
		if v != nil {
			adapters[strings.ToLower(strings.TrimSpace(k))] = v
		}
	}
	return &Collector{
		creds:    creds,
		adapters: adapters,
	}
}

// Collect fetches per-tenant cloud credentials, invokes the provider adapter,
// and emits an Envelope with instance health and CPU utilization samples.
func (c *Collector) Collect(ctx context.Context, target Target) (*ingestv1.Envelope, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(target.TenantID) == "" || strings.TrimSpace(target.TargetID) == "" {
		return nil, errors.New("tenant_id and target_id are required")
	}
	provider := strings.ToLower(strings.TrimSpace(target.Provider))
	adapter, ok := c.adapters[provider]
	if !ok {
		return nil, fmt.Errorf("unsupported cloud provider %q", target.Provider)
	}

	creds, err := c.creds.GetSecret(ctx, target.TenantID, target.SecretRef)
	if err != nil {
		return nil, fmt.Errorf("fetch cloud credentials for target %s: %w", target.TargetID, err)
	}

	instances, err := adapter.Collect(ctx, target, creds)
	if err != nil {
		return nil, fmt.Errorf("cloud collect %s (%s): %w", target.TargetID, provider, err)
	}

	now := timestamppb.Now()
	samples := make([]*ingestv1.MetricSample, 0, len(instances)*2)
	for _, inst := range instances {
		healthyVal := 0.0
		if inst.Healthy {
			healthyVal = 1.0
		}
		labels := map[string]string{
			"collector":   "cloud",
			"provider":    provider,
			"site_id":     target.SiteID,
			"region":      inst.Region,
			"instance_id": inst.InstanceID,
		}
		samples = append(samples,
			&ingestv1.MetricSample{
				MetricName: "cloud.instance.healthy",
				Unit:       "1",
				Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
				Labels:     labels,
				Timestamp:  now,
				Value:      healthyVal,
			},
			&ingestv1.MetricSample{
				MetricName: "cloud.instance.cpu_utilization",
				Unit:       "percent",
				Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
				Labels:     labels,
				Timestamp:  now,
				Value:      inst.CPUPercent,
			},
		)
	}

	return &ingestv1.Envelope{
		TenantId:      target.TenantID,
		HostId:        target.TargetID,
		SchemaVersion: 1,
		SentAt:        now,
		Payload: &ingestv1.Envelope_Metrics{
			Metrics: &ingestv1.MetricBatch{Samples: samples},
		},
	}, nil
}
