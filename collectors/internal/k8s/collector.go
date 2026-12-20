package k8s

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// Target describes a Kubernetes API server polling target.
type Target struct {
	TenantID  string
	SiteID    string
	TargetID  string
	APIServer string
	SecretRef string
	Insecure  bool
}

type nodeList struct {
	Items []struct {
		Status struct {
			Conditions []struct {
				Type   string `json:"type"`
				Status string `json:"status"`
			} `json:"conditions"`
		} `json:"status"`
	} `json:"items"`
}

type podList struct {
	Items []struct {
		Status struct {
			Phase string `json:"phase"`
		} `json:"status"`
	} `json:"items"`
}

// Collector polls Kubernetes /api/v1/nodes and /api/v1/pods using net/http.
type Collector struct {
	creds      vault.CredentialProvider
	httpClient *http.Client
}

// NewCollector creates a Kubernetes Collector.
func NewCollector(creds vault.CredentialProvider, httpClient *http.Client) *Collector {
	return &Collector{
		creds:      creds,
		httpClient: httpClient,
	}
}

// Collect fetches the Bearer token from CredentialProvider, queries nodes & pods,
// and returns an Envelope with cluster capacity/readiness metrics.
func (c *Collector) Collect(ctx context.Context, target Target) (*ingestv1.Envelope, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(target.TenantID) == "" || strings.TrimSpace(target.TargetID) == "" {
		return nil, errors.New("tenant_id and target_id are required")
	}
	baseURL := strings.TrimRight(strings.TrimSpace(target.APIServer), "/")
	if baseURL == "" {
		return nil, errors.New("api_server is required")
	}

	creds, err := c.creds.GetSecret(ctx, target.TenantID, target.SecretRef)
	if err != nil {
		return nil, fmt.Errorf("fetch k8s credentials for target %s: %w", target.TargetID, err)
	}
	token := creds["bearer_token"]
	if token == "" {
		token = creds["token"]
	}
	if token == "" {
		return nil, fmt.Errorf("k8s credentials for target %s missing bearer_token", target.TargetID)
	}

	client, err := c.clientFor(target, creds)
	if err != nil {
		return nil, fmt.Errorf("configure k8s http client for %s: %w", target.TargetID, err)
	}

	var nodes nodeList
	if err := getJSON(ctx, client, baseURL+"/api/v1/nodes", token, &nodes); err != nil {
		return nil, fmt.Errorf("k8s list nodes %s: %w", target.TargetID, err)
	}
	var pods podList
	if err := getJSON(ctx, client, baseURL+"/api/v1/pods", token, &pods); err != nil {
		return nil, fmt.Errorf("k8s list pods %s: %w", target.TargetID, err)
	}

	nodesReady := 0
	for _, n := range nodes.Items {
		for _, cond := range n.Status.Conditions {
			if cond.Type == "Ready" && cond.Status == "True" {
				nodesReady++
				break
			}
		}
	}
	podsRunning := 0
	for _, p := range pods.Items {
		if p.Status.Phase == "Running" {
			podsRunning++
		}
	}

	now := timestamppb.Now()
	labels := map[string]string{
		"collector": "k8s",
		"site_id":   target.SiteID,
	}
	samples := []*ingestv1.MetricSample{
		{
			MetricName: "k8s.nodes.total",
			Unit:       "count",
			Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
			Labels:     labels,
			Timestamp:  now,
			Value:      float64(len(nodes.Items)),
		},
		{
			MetricName: "k8s.nodes.ready",
			Unit:       "count",
			Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
			Labels:     labels,
			Timestamp:  now,
			Value:      float64(nodesReady),
		},
		{
			MetricName: "k8s.pods.total",
			Unit:       "count",
			Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
			Labels:     labels,
			Timestamp:  now,
			Value:      float64(len(pods.Items)),
		},
		{
			MetricName: "k8s.pods.running",
			Unit:       "count",
			Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
			Labels:     labels,
			Timestamp:  now,
			Value:      float64(podsRunning),
		},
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

func (c *Collector) clientFor(target Target, creds map[string]string) (*http.Client, error) {
	if c.httpClient != nil {
		return c.httpClient, nil
	}
	tlsCfg := &tls.Config{
		MinVersion:         tls.VersionTLS12,
		InsecureSkipVerify: target.Insecure, //nolint:gosec // explicit target opt-in for dev clusters
	}
	if caPEM := strings.TrimSpace(creds["ca_pem"]); caPEM != "" {
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM([]byte(caPEM)) {
			return nil, errors.New("invalid k8s ca_pem")
		}
		tlsCfg.RootCAs = pool
	}
	return &http.Client{
		Timeout: 15 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig: tlsCfg,
		},
	}, nil
}

func getJSON(ctx context.Context, client *http.Client, url, token string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer func() {
		_ = resp.Body.Close()
	}()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("unexpected HTTP status %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return err
	}
	return json.Unmarshal(body, out)
}
