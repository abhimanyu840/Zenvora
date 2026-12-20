package ssh

import (
	"context"
	"strings"
	"testing"

	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
	gossh "golang.org/x/crypto/ssh"
)

type mockSSHRunner struct {
	stdout  string
	gotAddr string
	gotUser string
}

func (m *mockSSHRunner) Run(_ context.Context, addr string, cfg *gossh.ClientConfig, _ string) (string, error) {
	m.gotAddr = addr
	m.gotUser = cfg.User
	return m.stdout, nil
}

func TestCollector_Collect(t *testing.T) {
	t.Parallel()

	creds := vault.NewStaticDevProvider(map[string]map[string]string{
		"tenants/t1/ssh/lnx01": {
			"username": "ops",
			"password": "ssh-secret-password",
		},
	})

	runner := &mockSSHRunner{
		stdout: "1.25 0.90 0.75 2/312 4512\nMemTotal:       16000000 kB\nMemFree:         2000000 kB\nMemAvailable:    4000000 kB\n",
	}
	c := NewCollector(creds, runner)

	// Without known_host_key and AllowInsecureHostKey=false, must fail closed.
	_, err := c.Collect(context.Background(), Target{
		TenantID:  "t1",
		SiteID:    "dc1",
		TargetID:  "lnx01",
		Host:      "10.0.2.15",
		SecretRef: "ssh/lnx01",
	})
	if err == nil || !strings.Contains(err.Error(), "known_host_key") {
		t.Fatalf("expected known_host_key error, got %v", err)
	}

	env, err := c.Collect(context.Background(), Target{
		TenantID:             "t1",
		SiteID:               "dc1",
		TargetID:             "lnx01",
		Host:                 "10.0.2.15",
		SecretRef:            "ssh/lnx01",
		AllowInsecureHostKey: true,
	})
	if err != nil {
		t.Fatalf("Collect: %v", err)
	}
	if runner.gotAddr != "10.0.2.15:22" || runner.gotUser != "ops" {
		t.Fatalf("unexpected ssh target/user: %s / %s", runner.gotAddr, runner.gotUser)
	}
	samples := env.GetMetrics().GetSamples()
	if len(samples) != 2 {
		t.Fatalf("got %d samples, want 2", len(samples))
	}
	if samples[0].GetValue() != 1.25 {
		t.Fatalf("load1 = %v, want 1.25", samples[0].GetValue())
	}
	if samples[1].GetValue() != 75.0 {
		t.Fatalf("memPct = %v, want 75.0", samples[1].GetValue())
	}
}
