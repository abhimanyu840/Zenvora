package winrm

import (
	"context"
	"strings"
	"testing"

	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
)

type mockWinRMRunner struct {
	stdout   string
	exitCode int
	err      error
	gotUser  string
}

func (m *mockWinRMRunner) Run(_ context.Context, _ string, _ int, _, _ bool, user, _, _ string) (string, string, int, error) {
	m.gotUser = user
	return m.stdout, "", m.exitCode, m.err
}

func TestCollector_Collect(t *testing.T) {
	t.Parallel()

	const secretPass = "winrm-super-secret-pw"
	creds := vault.NewStaticDevProvider(map[string]map[string]string{
		"tenants/t1/winrm/win01": {
			"username": "svc_monitor",
			"password": secretPass,
		},
	})

	runner := &mockWinRMRunner{
		stdout: `{"cpu_percent":37.5,"total_kb":16777216,"free_kb":4194304}`,
	}
	c := NewCollector(creds, runner)

	env, err := c.Collect(context.Background(), Target{
		TenantID:  "t1",
		SiteID:    "dc1",
		TargetID:  "win01",
		Host:      "10.0.1.20",
		UseTLS:    true,
		SecretRef: "winrm/win01",
	})
	if err != nil {
		t.Fatalf("Collect: %v", err)
	}
	if runner.gotUser != "svc_monitor" {
		t.Fatalf("got user %q, want svc_monitor", runner.gotUser)
	}
	if env.GetTenantId() != "t1" || env.GetHostId() != "win01" {
		t.Fatalf("unexpected envelope identity")
	}
	samples := env.GetMetrics().GetSamples()
	if len(samples) != 2 {
		t.Fatalf("got %d samples, want 2", len(samples))
	}
	if samples[0].GetValue() != 37.5 {
		t.Fatalf("cpu = %v, want 37.5", samples[0].GetValue())
	}
	if samples[1].GetValue() != 75.0 {
		t.Fatalf("mem = %v, want 75.0", samples[1].GetValue())
	}

	// Ensure errors never leak secret password.
	runner.exitCode = 1
	_, err = c.Collect(context.Background(), Target{
		TenantID:  "t1",
		TargetID:  "win01",
		Host:      "10.0.1.20",
		SecretRef: "winrm/win01",
	})
	if err == nil || strings.Contains(err.Error(), secretPass) {
		t.Fatalf("expected non-leaking error, got %v", err)
	}
}
