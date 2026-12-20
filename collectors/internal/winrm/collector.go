package winrm

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	"github.com/masterzen/winrm"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const cimQuery = `$os = Get-CimInstance Win32_OperatingSystem | Select-Object TotalVisibleMemorySize,FreePhysicalMemory; $cpu = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average; @{cpu_percent=$cpu; total_kb=$os.TotalVisibleMemorySize; free_kb=$os.FreePhysicalMemory} | ConvertTo-Json -Compress`

// WinRMRunner abstracts remote WinRM command execution for unit testing.
type WinRMRunner interface {
	Run(ctx context.Context, host string, port int, useTLS, insecure bool, user, pass, cmd string) (stdout, stderr string, exitCode int, err error)
}

// MasterzenRunner executes commands over WinRM using github.com/masterzen/winrm.
type MasterzenRunner struct {
	Timeout time.Duration
}

// Run executes a PowerShell command on the remote Windows host.
func (r *MasterzenRunner) Run(ctx context.Context, host string, port int, useTLS, insecure bool, user, pass, cmd string) (string, string, int, error) {
	timeout := r.Timeout
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	endpoint := winrm.NewEndpoint(host, port, useTLS, insecure, nil, nil, nil, timeout)
	client, err := winrm.NewClient(endpoint, user, pass)
	if err != nil {
		return "", "", -1, fmt.Errorf("create winrm client: %w", err)
	}
	return client.RunWithContextWithString(ctx, winrm.Powershell(cmd), "")
}

// Target describes a Windows host polled via WinRM/WMI.
type Target struct {
	TenantID  string
	SiteID    string
	TargetID  string
	Host      string
	Port      int
	UseTLS    bool
	Insecure  bool
	SecretRef string
}

type cimPayload struct {
	CPUPercent float64 `json:"cpu_percent"`
	TotalKB    float64 `json:"total_kb"`
	FreeKB     float64 `json:"free_kb"`
}

// Collector polls Windows hosts via WinRM and emits Envelope batches.
type Collector struct {
	creds  vault.CredentialProvider
	runner WinRMRunner
}

// NewCollector creates a WinRM Collector.
func NewCollector(creds vault.CredentialProvider, runner WinRMRunner) *Collector {
	if runner == nil {
		runner = &MasterzenRunner{Timeout: 30 * time.Second}
	}
	return &Collector{
		creds:  creds,
		runner: runner,
	}
}

// Collect fetches credentials from Vault, runs the CIM query, and maps metrics into an Envelope.
func (c *Collector) Collect(ctx context.Context, target Target) (*ingestv1.Envelope, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(target.TenantID) == "" || strings.TrimSpace(target.TargetID) == "" {
		return nil, errors.New("tenant_id and target_id are required")
	}

	creds, err := c.creds.GetSecret(ctx, target.TenantID, target.SecretRef)
	if err != nil {
		return nil, fmt.Errorf("fetch winrm credentials for target %s: %w", target.TargetID, err)
	}
	user := creds["username"]
	pass := creds["password"]
	if user == "" || pass == "" {
		return nil, fmt.Errorf("winrm credentials for target %s missing username or password", target.TargetID)
	}

	port := target.Port
	if port == 0 {
		if target.UseTLS {
			port = 5986
		} else {
			port = 5985
		}
	}

	stdout, _, exitCode, err := c.runner.Run(ctx, target.Host, port, target.UseTLS, target.Insecure, user, pass, cimQuery)
	if err != nil {
		return nil, fmt.Errorf("winrm exec %s: %w", target.TargetID, err)
	}
	if exitCode != 0 {
		return nil, fmt.Errorf("winrm exec %s exited with code %d", target.TargetID, exitCode)
	}

	var parsed cimPayload
	if err := json.Unmarshal([]byte(strings.TrimSpace(stdout)), &parsed); err != nil {
		return nil, fmt.Errorf("parse winrm CIM output for %s: %w", target.TargetID, err)
	}

	var memUsedPct float64
	if parsed.TotalKB > 0 {
		memUsedPct = ((parsed.TotalKB - parsed.FreeKB) / parsed.TotalKB) * 100.0
	}

	now := timestamppb.Now()
	labels := map[string]string{
		"collector": "winrm",
		"site_id":   target.SiteID,
	}
	samples := []*ingestv1.MetricSample{
		{
			MetricName: "winrm.cpu.utilization",
			Unit:       "percent",
			Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
			Labels:     labels,
			Timestamp:  now,
			Value:      parsed.CPUPercent,
		},
		{
			MetricName: "winrm.memory.utilization",
			Unit:       "percent",
			Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
			Labels:     labels,
			Timestamp:  now,
			Value:      memUsedPct,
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
