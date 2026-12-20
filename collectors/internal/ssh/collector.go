package ssh

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/abhimanyu840/Zenvora/collectors/internal/vault"
	ingestv1 "github.com/abhimanyu840/Zenvora/proto/gen/go/zenvora/ingest/v1"
	gossh "golang.org/x/crypto/ssh"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const procQueryCmd = "cat /proc/loadavg /proc/meminfo"

// SSHRunner abstracts SSH command execution for unit testing.
type SSHRunner interface {
	Run(ctx context.Context, addr string, cfg *gossh.ClientConfig, cmd string) (string, error)
}

// CryptoSSHRunner executes commands over SSH using golang.org/x/crypto/ssh.
type CryptoSSHRunner struct{}

// Run dials the SSH server with context awareness and executes cmd.
func (r *CryptoSSHRunner) Run(ctx context.Context, addr string, cfg *gossh.ClientConfig, cmd string) (string, error) {
	dialer := net.Dialer{Timeout: cfg.Timeout}
	conn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return "", fmt.Errorf("ssh tcp dial: %w", err)
	}
	c, chans, reqs, err := gossh.NewClientConn(conn, addr, cfg)
	if err != nil {
		_ = conn.Close()
		return "", fmt.Errorf("ssh handshake: %w", err)
	}
	client := gossh.NewClient(c, chans, reqs)
	defer func() {
		_ = client.Close()
	}()

	session, err := client.NewSession()
	if err != nil {
		return "", fmt.Errorf("ssh new session: %w", err)
	}
	defer func() {
		_ = session.Close()
	}()

	out, err := session.Output(cmd)
	if err != nil {
		return "", fmt.Errorf("ssh run command: %w", err)
	}
	return string(out), nil
}

// Target describes a Linux/Unix host polled over SSH.
type Target struct {
	TenantID             string
	SiteID               string
	TargetID             string
	Host                 string
	Port                 int
	SecretRef            string
	AllowInsecureHostKey bool
}

// Collector polls SSH targets and emits Envelope batches.
type Collector struct {
	creds  vault.CredentialProvider
	runner SSHRunner
}

// NewCollector creates an SSH Collector.
func NewCollector(creds vault.CredentialProvider, runner SSHRunner) *Collector {
	if runner == nil {
		runner = &CryptoSSHRunner{}
	}
	return &Collector{
		creds:  creds,
		runner: runner,
	}
}

// Collect fetches per-tenant SSH credentials, queries /proc/loadavg & /proc/meminfo,
// and returns an Envelope with CPU load and memory utilization metrics.
func (c *Collector) Collect(ctx context.Context, target Target) (*ingestv1.Envelope, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(target.TenantID) == "" || strings.TrimSpace(target.TargetID) == "" {
		return nil, errors.New("tenant_id and target_id are required")
	}

	creds, err := c.creds.GetSecret(ctx, target.TenantID, target.SecretRef)
	if err != nil {
		return nil, fmt.Errorf("fetch ssh credentials for target %s: %w", target.TargetID, err)
	}

	cfg, err := buildClientConfig(creds, target.AllowInsecureHostKey)
	if err != nil {
		return nil, fmt.Errorf("configure ssh client for target %s: %w", target.TargetID, err)
	}

	port := target.Port
	if port == 0 {
		port = 22
	}
	addr := fmt.Sprintf("%s:%d", target.Host, port)

	stdout, err := c.runner.Run(ctx, addr, cfg, procQueryCmd)
	if err != nil {
		return nil, fmt.Errorf("ssh collect %s: %w", target.TargetID, err)
	}

	load1, memPct, err := parseProcOutput(stdout)
	if err != nil {
		return nil, fmt.Errorf("parse ssh proc output for %s: %w", target.TargetID, err)
	}

	now := timestamppb.Now()
	labels := map[string]string{
		"collector": "ssh",
		"site_id":   target.SiteID,
	}
	samples := []*ingestv1.MetricSample{
		{
			MetricName: "ssh.cpu.load1",
			Unit:       "1",
			Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
			Labels:     labels,
			Timestamp:  now,
			Value:      load1,
		},
		{
			MetricName: "ssh.memory.utilization",
			Unit:       "percent",
			Kind:       ingestv1.MetricKind_METRIC_KIND_GAUGE,
			Labels:     labels,
			Timestamp:  now,
			Value:      memPct,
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

func buildClientConfig(creds map[string]string, allowInsecure bool) (*gossh.ClientConfig, error) {
	user := creds["username"]
	if user == "" {
		return nil, errors.New("missing ssh username")
	}

	var authMethods []gossh.AuthMethod
	if pemKey := creds["private_key"]; pemKey != "" {
		signer, err := gossh.ParsePrivateKey([]byte(pemKey))
		if err != nil {
			return nil, fmt.Errorf("parse private key: %w", err)
		}
		authMethods = append(authMethods, gossh.PublicKeys(signer))
	}
	if pw := creds["password"]; pw != "" {
		authMethods = append(authMethods, gossh.Password(pw))
	}
	if len(authMethods) == 0 {
		return nil, errors.New("missing ssh private_key or password")
	}

	var hostKeyCB gossh.HostKeyCallback
	if hk := strings.TrimSpace(creds["known_host_key"]); hk != "" {
		pubKey, _, _, _, err := gossh.ParseAuthorizedKey([]byte(hk))
		if err != nil {
			return nil, fmt.Errorf("parse known_host_key: %w", err)
		}
		hostKeyCB = gossh.FixedHostKey(pubKey)
	} else if allowInsecure {
		hostKeyCB = gossh.InsecureIgnoreHostKey()
	} else {
		return nil, errors.New("known_host_key is required unless AllowInsecureHostKey is set")
	}

	return &gossh.ClientConfig{
		User:            user,
		Auth:            authMethods,
		HostKeyCallback: hostKeyCB,
		Timeout:         15 * time.Second,
	}, nil
}

func parseProcOutput(stdout string) (float64, float64, error) {
	scanner := bufio.NewScanner(strings.NewReader(stdout))
	if !scanner.Scan() {
		return 0, 0, errors.New("empty /proc/loadavg output")
	}
	loadFields := strings.Fields(scanner.Text())
	if len(loadFields) == 0 {
		return 0, 0, errors.New("invalid /proc/loadavg line")
	}
	load1, err := strconv.ParseFloat(loadFields[0], 64)
	if err != nil {
		return 0, 0, fmt.Errorf("parse load1: %w", err)
	}

	var memTotal, memAvail, memFree float64
	var hasTotal, hasAvail, hasFree bool
	for scanner.Scan() {
		line := scanner.Text()
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		key := strings.TrimSuffix(fields[0], ":")
		val, err := strconv.ParseFloat(fields[1], 64)
		if err != nil {
			continue
		}
		switch key {
		case "MemTotal":
			memTotal = val
			hasTotal = true
		case "MemAvailable":
			memAvail = val
			hasAvail = true
		case "MemFree":
			memFree = val
			hasFree = true
		}
	}
	if !hasTotal || memTotal <= 0 {
		return 0, 0, errors.New("missing MemTotal in /proc/meminfo")
	}
	avail := memAvail
	if !hasAvail && hasFree {
		avail = memFree
	}
	memPct := ((memTotal - avail) / memTotal) * 100.0
	return load1, memPct, nil
}
