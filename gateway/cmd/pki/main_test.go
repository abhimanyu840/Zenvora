package main

import (
	"bytes"
	"crypto/x509"
	"encoding/pem"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func mustReadCert(t *testing.T, path string) *x509.Certificate {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read cert %s: %v", path, err)
	}
	block, _ := pem.Decode(raw)
	if block == nil || block.Type != "CERTIFICATE" {
		t.Fatalf("invalid PEM certificate in %s", path)
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		t.Fatalf("parse cert %s: %v", path, err)
	}
	return cert
}

func assertModePOSIX(t *testing.T, path string, want os.FileMode) {
	t.Helper()
	if runtime.GOOS == "windows" {
		return
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat %s: %v", path, err)
	}
	if got := info.Mode().Perm(); got != want {
		t.Fatalf("%s mode = %04o, want %04o", path, got, want)
	}
}

func TestPKIInitAndOverwriteProtection(t *testing.T) {
	caDir := filepath.Join(t.TempDir(), "ca")

	if err := run([]string{"--mode", "init", "--ca-dir", caDir}); err != nil {
		t.Fatalf("init failed: %v", err)
	}

	caCertPath := filepath.Join(caDir, "ca.crt")
	caKeyPath := filepath.Join(caDir, "ca.key")
	assertModePOSIX(t, caCertPath, 0o644)
	assertModePOSIX(t, caKeyPath, 0o600)

	caCert := mustReadCert(t, caCertPath)
	if !caCert.IsCA || caCert.MaxPathLen != 1 || caCert.MaxPathLenZero {
		t.Fatalf("expected root CA cert with IsCA=true MaxPathLen=1 MaxPathLenZero=false, got IsCA=%v MaxPathLen=%d MaxPathLenZero=%v", caCert.IsCA, caCert.MaxPathLen, caCert.MaxPathLenZero)
	}
	ttl := caCert.NotAfter.Sub(caCert.NotBefore)
	if ttl < 364*24*time.Hour || ttl > 366*24*time.Hour {
		t.Fatalf("expected ~365d CA validity, got %v", ttl)
	}

	origKey, err := os.ReadFile(caKeyPath)
	if err != nil {
		t.Fatalf("read original ca.key: %v", err)
	}

	// Second init without --force must fail and leave ca.key untouched.
	if err := run([]string{"--mode", "init", "--ca-dir", caDir}); err == nil {
		t.Fatal("expected second init without --force to fail")
	}
	afterRefusalKey, err := os.ReadFile(caKeyPath)
	if err != nil {
		t.Fatalf("read ca.key after refusal: %v", err)
	}
	if !bytes.Equal(origKey, afterRefusalKey) {
		t.Fatal("ca.key changed after refused overwrite")
	}

	// Second init with --force must succeed and replace ca.key with custom --days.
	if err := run([]string{"--mode", "init", "--ca-dir", caDir, "--days", "180", "--force"}); err != nil {
		t.Fatalf("init --force failed: %v", err)
	}
	replacedKey, err := os.ReadFile(caKeyPath)
	if err != nil {
		t.Fatalf("read replaced ca.key: %v", err)
	}
	if bytes.Equal(origKey, replacedKey) {
		t.Fatal("expected ca.key to be replaced after --force")
	}
	replacedCert := mustReadCert(t, caCertPath)
	replacedTTL := replacedCert.NotAfter.Sub(replacedCert.NotBefore)
	if replacedTTL < 179*24*time.Hour || replacedTTL > 181*24*time.Hour {
		t.Fatalf("expected ~180d CA validity, got %v", replacedTTL)
	}
}

func TestPKISubCAIssuesPathLenZeroIntermediate(t *testing.T) {
	base := t.TempDir()
	caDir := filepath.Join(base, "ca")
	subDir := filepath.Join(base, "enroll")
	if err := run([]string{"--mode", "init", "--ca-dir", caDir}); err != nil {
		t.Fatalf("init failed: %v", err)
	}
	if err := run([]string{"--mode", "subca", "--ca-dir", caDir, "--out-dir", subDir}); err != nil {
		t.Fatalf("subca failed: %v", err)
	}
	rootCert := mustReadCert(t, filepath.Join(caDir, "ca.crt"))
	subCert := mustReadCert(t, filepath.Join(subDir, "enroll-ca.crt"))
	assertModePOSIX(t, filepath.Join(subDir, "enroll-ca.key"), 0o600)
	if !subCert.IsCA || !subCert.MaxPathLenZero {
		t.Fatalf("expected sub-CA with IsCA=true MaxPathLenZero=true, got IsCA=%v MaxPathLenZero=%v", subCert.IsCA, subCert.MaxPathLenZero)
	}
	if err := subCert.CheckSignatureFrom(rootCert); err != nil {
		t.Fatalf("sub-CA signature check against root CA failed: %v", err)
	}
}

func TestPKIGatewayCustomSANs(t *testing.T) {
	base := t.TempDir()
	caDir := filepath.Join(base, "ca")
	outDir := filepath.Join(base, "gw")

	if err := run([]string{"--mode", "init", "--ca-dir", caDir}); err != nil {
		t.Fatalf("init failed: %v", err)
	}
	caKeyBefore, err := os.ReadFile(filepath.Join(caDir, "ca.key"))
	if err != nil {
		t.Fatalf("read ca.key: %v", err)
	}

	// Invalid IP must fail.
	if err := run([]string{"--mode", "gateway", "--ca-dir", caDir, "--out-dir", outDir, "--ip-addrs", "not-an-ip"}); err == nil {
		t.Fatal("expected invalid IP to fail")
	}
	// Empty SANs must fail.
	if err := run([]string{"--mode", "gateway", "--ca-dir", caDir, "--out-dir", outDir}); err == nil {
		t.Fatal("expected empty SANs in gateway mode to fail")
	}

	if err := run([]string{
		"--mode", "gateway",
		"--ca-dir", caDir,
		"--out-dir", outDir,
		"--dns-names", "zenvora.example.com, gw.internal",
		"--ip-addrs", "203.0.113.10, 127.0.0.1",
		"--days", "30",
	}); err != nil {
		t.Fatalf("gateway mode failed: %v", err)
	}

	caKeyAfter, err := os.ReadFile(filepath.Join(caDir, "ca.key"))
	if err != nil {
		t.Fatalf("read ca.key after gateway: %v", err)
	}
	if !bytes.Equal(caKeyBefore, caKeyAfter) {
		t.Fatal("gateway mode modified ca.key")
	}

	assertModePOSIX(t, filepath.Join(outDir, "gateway.key"), 0o600)
	gwCert := mustReadCert(t, filepath.Join(outDir, "gateway.crt"))
	if len(gwCert.ExtKeyUsage) != 1 || gwCert.ExtKeyUsage[0] != x509.ExtKeyUsageServerAuth {
		t.Fatalf("unexpected ExtKeyUsage: %v", gwCert.ExtKeyUsage)
	}

	pool := x509.NewCertPool()
	caPEM, err := os.ReadFile(filepath.Join(caDir, "ca.crt"))
	if err != nil {
		t.Fatalf("read ca.crt: %v", err)
	}
	pool.AppendCertsFromPEM(caPEM)

	if _, err := gwCert.Verify(x509.VerifyOptions{
		Roots:     pool,
		DNSName:   "zenvora.example.com",
		KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}); err != nil {
		t.Fatalf("gateway cert failed DNS verification: %v", err)
	}
	if _, err := gwCert.Verify(x509.VerifyOptions{
		Roots:     pool,
		DNSName:   "203.0.113.10",
		KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}); err != nil {
		t.Fatalf("gateway cert failed IP verification: %v", err)
	}
}

func TestPKIClientDistinctSPIFFECerts(t *testing.T) {
	base := t.TempDir()
	caDir := filepath.Join(base, "ca")
	outDir := filepath.Join(base, "clients")
	tenantID := "11111111-2222-3333-4444-555555555555"

	if err := run([]string{"--mode", "init", "--ca-dir", caDir}); err != nil {
		t.Fatalf("init failed: %v", err)
	}

	// Reject unsafe client names and invalid tenant/host IDs.
	for _, bad := range []string{"", "../evil", "dir/agent", `dir\agent`, ".."} {
		if err := run([]string{"--mode", "client", "--ca-dir", caDir, "--out-dir", outDir, "--client-name", bad, "--tenant-id", tenantID, "--host-id", "h1"}); err == nil {
			t.Fatalf("expected bad --client-name %q to fail", bad)
		}
	}
	if err := run([]string{"--mode", "client", "--ca-dir", caDir, "--out-dir", outDir, "--client-name", "ok", "--tenant-id", "not-a-uuid", "--host-id", "h1"}); err == nil {
		t.Fatal("expected invalid UUID to fail")
	}
	if err := run([]string{"--mode", "client", "--ca-dir", caDir, "--out-dir", outDir, "--client-name", "ok", "--tenant-id", tenantID, "--host-id", " "}); err == nil {
		t.Fatal("expected empty host-id to fail")
	}

	if err := run([]string{
		"--mode", "client",
		"--ca-dir", caDir,
		"--out-dir", outDir,
		"--client-name", "pilot-host-01",
		"--tenant-id", tenantID,
		"--host-id", "pilot-host-01",
	}); err != nil {
		t.Fatalf("issue pilot client failed: %v", err)
	}
	if err := run([]string{
		"--mode", "client",
		"--ca-dir", caDir,
		"--out-dir", outDir,
		"--client-name", "collector-site-a",
		"--tenant-id", tenantID,
		"--host-id", "collector-site-a",
	}); err != nil {
		t.Fatalf("issue collector client failed: %v", err)
	}

	assertModePOSIX(t, filepath.Join(outDir, "pilot-host-01.key"), 0o600)
	assertModePOSIX(t, filepath.Join(outDir, "collector-site-a.key"), 0o600)

	pilotCert := mustReadCert(t, filepath.Join(outDir, "pilot-host-01.crt"))
	collCert := mustReadCert(t, filepath.Join(outDir, "collector-site-a.crt"))

	if pilotCert.SerialNumber.Cmp(collCert.SerialNumber) == 0 {
		t.Fatal("expected distinct serial numbers for distinct client certs")
	}

	pool := x509.NewCertPool()
	caPEM, err := os.ReadFile(filepath.Join(caDir, "ca.crt"))
	if err != nil {
		t.Fatalf("read ca.crt: %v", err)
	}
	pool.AppendCertsFromPEM(caPEM)

	cases := []struct {
		cert      *x509.Certificate
		wantURI   string
		wantLabel string
	}{
		{pilotCert, "spiffe://zenvora/tenant/" + tenantID + "/host/pilot-host-01", "pilot"},
		{collCert, "spiffe://zenvora/tenant/" + tenantID + "/host/collector-site-a", "collector"},
	}
	for _, tc := range cases {
		if len(tc.cert.ExtKeyUsage) != 1 || tc.cert.ExtKeyUsage[0] != x509.ExtKeyUsageClientAuth {
			t.Fatalf("%s unexpected ExtKeyUsage: %v", tc.wantLabel, tc.cert.ExtKeyUsage)
		}
		if len(tc.cert.URIs) != 1 || tc.cert.URIs[0].String() != tc.wantURI {
			t.Fatalf("%s URI SAN = %v, want %s", tc.wantLabel, tc.cert.URIs, tc.wantURI)
		}
		if _, err := tc.cert.Verify(x509.VerifyOptions{
			Roots:     pool,
			KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
		}); err != nil {
			t.Fatalf("%s cert failed chain verification: %v", tc.wantLabel, err)
		}
	}
}

func TestPKIAllLegacyMode(t *testing.T) {
	outDir := filepath.Join(t.TempDir(), "legacy")
	tenantID := "00000000-0000-0000-0000-000000000001"
	hostID := "dev-host-01"

	if err := run([]string{"--out-dir", outDir, "--tenant-id", tenantID, "--host-id", hostID}); err != nil {
		t.Fatalf("legacy all mode failed: %v", err)
	}

	caCert := mustReadCert(t, filepath.Join(outDir, "ca.crt"))
	gwCert := mustReadCert(t, filepath.Join(outDir, "gateway.crt"))
	agentCert := mustReadCert(t, filepath.Join(outDir, "agent.crt"))

	if !caCert.IsCA {
		t.Fatal("expected ca.crt to be a CA")
	}

	dnsSet := map[string]bool{}
	for _, d := range gwCert.DNSNames {
		dnsSet[d] = true
	}
	if !dnsSet["localhost"] || !dnsSet["gateway"] {
		t.Fatalf("expected localhost and gateway DNS SANs, got %v", gwCert.DNSNames)
	}
	var hasV4, hasV6 bool
	for _, ip := range gwCert.IPAddresses {
		if ip.Equal(net.ParseIP("127.0.0.1")) {
			hasV4 = true
		}
		if ip.Equal(net.ParseIP("::1")) {
			hasV6 = true
		}
	}
	if !hasV4 || !hasV6 {
		t.Fatalf("expected 127.0.0.1 and ::1 IP SANs, got %v", gwCert.IPAddresses)
	}

	wantURI := "spiffe://zenvora/tenant/" + tenantID + "/host/" + hostID
	if len(agentCert.URIs) != 1 || agentCert.URIs[0].String() != wantURI {
		t.Fatalf("agent URI SAN = %v, want %s", agentCert.URIs, wantURI)
	}
}

func TestPKIInvalidModeAndMissingCA(t *testing.T) {
	dir := t.TempDir()

	if err := run([]string{"--mode", "bogus", "--out-dir", dir}); err == nil {
		t.Fatal("expected unknown mode to fail")
	}
	if err := run([]string{"--mode", "init", "--ca-dir", dir, "--days", "-1"}); err == nil {
		t.Fatal("expected negative --days to fail")
	}
	if err := run([]string{"--mode", "gateway", "--ca-dir", dir, "--out-dir", dir, "--dns-names", "gw.local"}); err == nil {
		t.Fatal("expected gateway mode with missing CA to fail")
	} else if !strings.Contains(err.Error(), "ca.crt") {
		t.Fatalf("expected error mentioning ca.crt, got: %v", err)
	}
	if err := run([]string{"--mode", "client", "--ca-dir", dir, "--out-dir", dir, "--client-name", "host1"}); err == nil {
		t.Fatal("expected client mode with missing CA to fail")
	} else if !strings.Contains(err.Error(), "ca.crt") {
		t.Fatalf("expected error mentioning ca.crt, got: %v", err)
	}
}
