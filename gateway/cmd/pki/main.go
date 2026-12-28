// [HUMAN REVIEW] Security-sensitive PKI generator (ADR-002, D-58-08).
// Human security review is required before production use and is deferred to
// docs/validation/real-server-validation-register.md.
package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"flag"
	"fmt"
	"io"
	"log"
	"math/big"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
)

const (
	defaultCADays   = 365
	defaultLeafDays = 90
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		log.Fatal(err)
	}
}

func run(args []string) error {
	fs := flag.NewFlagSet("pki", flag.ContinueOnError)
	fs.SetOutput(io.Discard)

	mode := fs.String("mode", "all", "Issuance mode: all (legacy dev-only; regenerates ca/gateway/agent), init (creates CA, refuses overwrite unless --force), subca (issues pathlen:0 enrollment sub-CA from --ca-dir), gateway (issues ServerAuth leaf from --ca-dir), client (issues ClientAuth SPIFFE leaf from --ca-dir)")
	outDir := fs.String("out-dir", "deploy/certs", "Output directory for generated certificates")
	caDir := fs.String("ca-dir", "", "Directory holding ca.crt and ca.key (defaults to --out-dir when empty)")
	days := fs.Int("days", 0, "Certificate validity in days (0 uses defaults: 365 for CA, 90 for gateway/client leaf)")
	dnsNames := fs.String("dns-names", "", "Comma-separated DNS SANs for gateway cert (defaults to localhost,gateway in all mode)")
	ipAddrs := fs.String("ip-addrs", "", "Comma-separated IP SANs for gateway cert (defaults to 127.0.0.1,::1 in all mode)")
	clientName := fs.String("client-name", "", "Basename for client certificate files (<client-name>.crt/.key) in client mode")
	tenantID := fs.String("tenant-id", "00000000-0000-0000-0000-000000000001", "Tenant UUID for client SPIFFE SAN URI")
	hostID := fs.String("host-id", "dev-host-01", "Host ID for client SPIFFE SAN URI (use collector-<site-id> for site collectors)")
	force := fs.Bool("force", false, "Allow init mode to overwrite an existing ca.key")

	if err := fs.Parse(args); err != nil {
		return fmt.Errorf("parse flags: %w", err)
	}

	if *days < 0 {
		return fmt.Errorf("--days must not be negative (got %d)", *days)
	}

	resolvedCADir := *caDir
	if resolvedCADir == "" {
		resolvedCADir = *outDir
	}

	now := time.Now().UTC()

	switch strings.ToLower(strings.TrimSpace(*mode)) {
	case "init":
		caDays := defaultCADays
		if *days > 0 {
			caDays = *days
		}
		caCert, _, err := issueCA(resolvedCADir, caDays, *force, now)
		if err != nil {
			return err
		}
		log.Printf("initialized CA in %s (notAfter=%s)", resolvedCADir, caCert.NotAfter.Format(time.RFC3339))
		return nil

	case "subca":
		caCert, caKey, err := loadCA(resolvedCADir)
		if err != nil {
			return err
		}
		subDays := defaultCADays
		if *days > 0 {
			subDays = *days
		}
		if err := os.MkdirAll(*outDir, 0o700); err != nil {
			return fmt.Errorf("create output directory %q: %w", *outDir, err)
		}
		subCert, err := issueSubCA(*outDir, caCert, caKey, subDays, now)
		if err != nil {
			return err
		}
		log.Printf("generated pathlen:0 enrollment sub-CA in %s (ca-dir=%s notAfter=%s)", *outDir, resolvedCADir, subCert.NotAfter.Format(time.RFC3339))
		return nil

	case "gateway":
		caCert, caKey, err := loadCA(resolvedCADir)
		if err != nil {
			return err
		}
		parsedDNS, parsedIPs, err := parseGatewaySANs(*dnsNames, *ipAddrs, false)
		if err != nil {
			return err
		}
		leafDays := defaultLeafDays
		if *days > 0 {
			leafDays = *days
		}
		if err := os.MkdirAll(*outDir, 0o700); err != nil {
			return fmt.Errorf("create output directory %q: %w", *outDir, err)
		}
		if err := issueGateway(*outDir, caCert, caKey, parsedDNS, parsedIPs, leafDays, now); err != nil {
			return err
		}
		log.Printf("generated gateway cert in %s (ca-dir=%s dns=%v ips=%v)", *outDir, resolvedCADir, parsedDNS, parsedIPs)
		return nil

	case "client":
		if err := validateClientName(*clientName); err != nil {
			return err
		}
		if _, err := uuid.Parse(*tenantID); err != nil {
			return fmt.Errorf("invalid --tenant-id %q: %w", *tenantID, err)
		}
		if strings.TrimSpace(*hostID) == "" {
			return fmt.Errorf("--host-id must not be empty")
		}
		caCert, caKey, err := loadCA(resolvedCADir)
		if err != nil {
			return err
		}
		leafDays := defaultLeafDays
		if *days > 0 {
			leafDays = *days
		}
		if err := os.MkdirAll(*outDir, 0o700); err != nil {
			return fmt.Errorf("create output directory %q: %w", *outDir, err)
		}
		spiffeURI, err := issueClient(*outDir, *clientName, *clientName, *tenantID, *hostID, caCert, caKey, leafDays, now)
		if err != nil {
			return err
		}
		log.Printf("generated client cert %s in %s (ca-dir=%s tenant=%s host=%s spiffe=%s)", *clientName, *outDir, resolvedCADir, *tenantID, *hostID, spiffeURI)
		return nil

	case "all":
		if _, err := uuid.Parse(*tenantID); err != nil {
			return fmt.Errorf("invalid --tenant-id %q: %w", *tenantID, err)
		}
		if strings.TrimSpace(*hostID) == "" {
			return fmt.Errorf("--host-id must not be empty")
		}
		parsedDNS, parsedIPs, err := parseGatewaySANs(*dnsNames, *ipAddrs, true)
		if err != nil {
			return err
		}
		caDays := defaultCADays
		leafDays := defaultLeafDays
		if *days > 0 {
			caDays = *days
			leafDays = *days
		}
		caCert, caKey, err := issueCA(*outDir, caDays, true, now)
		if err != nil {
			return err
		}
		if err := issueGateway(*outDir, caCert, caKey, parsedDNS, parsedIPs, leafDays, now); err != nil {
			return err
		}
		spiffeURI, err := issueClient(*outDir, "agent", fmt.Sprintf("agent-%s", *hostID), *tenantID, *hostID, caCert, caKey, leafDays, now)
		if err != nil {
			return err
		}
		log.Printf("generated dev PKI in %s (tenant=%s host=%s spiffe=%s)", *outDir, *tenantID, *hostID, spiffeURI)
		return nil

	default:
		return fmt.Errorf("invalid --mode %q: expected one of all, init, subca, gateway, client", *mode)
	}
}

func parseCSV(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		trimmed := strings.TrimSpace(p)
		if trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func parseGatewaySANs(rawDNS, rawIPs string, useLegacyDefaults bool) ([]string, []net.IP, error) {
	dnsList := parseCSV(rawDNS)
	ipStrs := parseCSV(rawIPs)

	if useLegacyDefaults && len(dnsList) == 0 && len(ipStrs) == 0 {
		dnsList = []string{"localhost", "gateway"}
		ipStrs = []string{"127.0.0.1", "::1"}
	}

	ipList := make([]net.IP, 0, len(ipStrs))
	for _, s := range ipStrs {
		ip := net.ParseIP(s)
		if ip == nil {
			return nil, nil, fmt.Errorf("invalid IP address %q in --ip-addrs", s)
		}
		ipList = append(ipList, ip)
	}

	if len(dnsList) == 0 && len(ipList) == 0 {
		return nil, nil, fmt.Errorf("gateway mode requires at least one DNS name (--dns-names) or IP address (--ip-addrs)")
	}
	return dnsList, ipList, nil
}

func validateClientName(name string) error {
	if name == "" || strings.TrimSpace(name) == "" {
		return fmt.Errorf("--client-name must not be empty in client mode")
	}
	if name == "." || strings.Contains(name, "..") || strings.ContainsAny(name, `/\`) {
		return fmt.Errorf("invalid --client-name %q: must be a plain basename without path separators or '..'", name)
	}
	if filepath.Base(name) != name {
		return fmt.Errorf("invalid --client-name %q: must be a plain basename", name)
	}
	return nil
}

func issueCA(caDir string, caDays int, force bool, now time.Time) (*x509.Certificate, *ecdsa.PrivateKey, error) {
	keyPath := filepath.Join(caDir, "ca.key")
	if !force {
		if _, err := os.Stat(keyPath); err == nil {
			return nil, nil, fmt.Errorf("refusing to overwrite existing CA key %q (pass --force to replace)", keyPath)
		} else if !os.IsNotExist(err) {
			return nil, nil, fmt.Errorf("stat %q: %w", keyPath, err)
		}
	}

	if err := os.MkdirAll(caDir, 0o700); err != nil {
		return nil, nil, fmt.Errorf("create CA directory %q: %w", caDir, err)
	}

	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, fmt.Errorf("generate CA key: %w", err)
	}
	caSerial, err := randomSerial()
	if err != nil {
		return nil, nil, fmt.Errorf("generate CA serial: %w", err)
	}
	caTmpl := &x509.Certificate{
		SerialNumber: caSerial,
		Subject: pkix.Name{
			Organization: []string{"Zenvora Dev"},
			CommonName:   "Zenvora Dev Root CA",
		},
		NotBefore:             now.Add(-5 * time.Minute),
		NotAfter:              now.Add(time.Duration(caDays) * 24 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign | x509.KeyUsageDigitalSignature,
		BasicConstraintsValid: true,
		IsCA:                  true,
		MaxPathLen:            1,
		MaxPathLenZero:        false,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, &caKey.PublicKey, caKey)
	if err != nil {
		return nil, nil, fmt.Errorf("create CA certificate: %w", err)
	}
	caCert, err := x509.ParseCertificate(caDER)
	if err != nil {
		return nil, nil, fmt.Errorf("parse CA certificate: %w", err)
	}
	if err := writeCertAndKey(caDir, "ca", caDER, caKey); err != nil {
		return nil, nil, fmt.Errorf("write CA files: %w", err)
	}
	return caCert, caKey, nil
}

func issueSubCA(outDir string, rootCert *x509.Certificate, rootKey *ecdsa.PrivateKey, subDays int, now time.Time) (*x509.Certificate, error) {
	subKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, fmt.Errorf("generate enrollment sub-CA key: %w", err)
	}
	subSerial, err := randomSerial()
	if err != nil {
		return nil, fmt.Errorf("generate enrollment sub-CA serial: %w", err)
	}
	notAfter := now.Add(time.Duration(subDays) * 24 * time.Hour)
	if notAfter.After(rootCert.NotAfter) {
		notAfter = rootCert.NotAfter
	}
	tmpl := &x509.Certificate{
		SerialNumber: subSerial,
		Subject: pkix.Name{
			Organization: []string{"Zenvora"},
			CommonName:   "Zenvora Enrollment Sub-CA",
		},
		NotBefore:             now.Add(-5 * time.Minute),
		NotAfter:              notAfter,
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
		MaxPathLen:            0,
		MaxPathLenZero:        true,
	}
	subDER, err := x509.CreateCertificate(rand.Reader, tmpl, rootCert, &subKey.PublicKey, rootKey)
	if err != nil {
		return nil, fmt.Errorf("create enrollment sub-CA certificate: %w", err)
	}
	subCert, err := x509.ParseCertificate(subDER)
	if err != nil {
		return nil, fmt.Errorf("parse enrollment sub-CA certificate: %w", err)
	}
	if err := writeCertAndKey(outDir, "enroll-ca", subDER, subKey); err != nil {
		return nil, fmt.Errorf("write enrollment sub-CA files: %w", err)
	}
	return subCert, nil
}

func loadCA(caDir string) (*x509.Certificate, *ecdsa.PrivateKey, error) {
	certPath := filepath.Join(caDir, "ca.crt")
	certPEM, err := os.ReadFile(certPath)
	if err != nil {
		return nil, nil, fmt.Errorf("read CA certificate %q: %w", certPath, err)
	}
	certBlock, _ := pem.Decode(certPEM)
	if certBlock == nil || certBlock.Type != "CERTIFICATE" {
		return nil, nil, fmt.Errorf("invalid PEM CERTIFICATE in %q", certPath)
	}
	caCert, err := x509.ParseCertificate(certBlock.Bytes)
	if err != nil {
		return nil, nil, fmt.Errorf("parse CA certificate %q: %w", certPath, err)
	}
	if !caCert.IsCA {
		return nil, nil, fmt.Errorf("certificate %q is not a CA certificate (IsCA=false)", certPath)
	}

	keyPath := filepath.Join(caDir, "ca.key")
	keyPEM, err := os.ReadFile(keyPath)
	if err != nil {
		return nil, nil, fmt.Errorf("read CA key %q: %w", keyPath, err)
	}
	keyBlock, _ := pem.Decode(keyPEM)
	if keyBlock == nil {
		return nil, nil, fmt.Errorf("invalid PEM private key in %q", keyPath)
	}
	caKey, err := x509.ParseECPrivateKey(keyBlock.Bytes)
	if err != nil {
		return nil, nil, fmt.Errorf("parse EC CA private key %q: %w", keyPath, err)
	}
	return caCert, caKey, nil
}

func issueGateway(outDir string, caCert *x509.Certificate, caKey *ecdsa.PrivateKey, dnsNames []string, ipAddrs []net.IP, leafDays int, now time.Time) error {
	gwKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return fmt.Errorf("generate gateway key: %w", err)
	}
	gwSerial, err := randomSerial()
	if err != nil {
		return fmt.Errorf("generate gateway serial: %w", err)
	}
	gwTmpl := &x509.Certificate{
		SerialNumber: gwSerial,
		Subject: pkix.Name{
			Organization: []string{"Zenvora Dev"},
			CommonName:   "zenvora-gateway",
		},
		NotBefore:   now.Add(-5 * time.Minute),
		NotAfter:    now.Add(time.Duration(leafDays) * 24 * time.Hour),
		KeyUsage:    x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames:    dnsNames,
		IPAddresses: ipAddrs,
	}
	gwDER, err := x509.CreateCertificate(rand.Reader, gwTmpl, caCert, &gwKey.PublicKey, caKey)
	if err != nil {
		return fmt.Errorf("create gateway certificate: %w", err)
	}
	if err := writeCertAndKey(outDir, "gateway", gwDER, gwKey); err != nil {
		return fmt.Errorf("write gateway files: %w", err)
	}
	return nil
}

func issueClient(outDir, fileName, commonName, tenantID, hostID string, caCert *x509.Certificate, caKey *ecdsa.PrivateKey, leafDays int, now time.Time) (string, error) {
	spiffeStr := fmt.Sprintf("spiffe://zenvora/tenant/%s/host/%s", tenantID, hostID)
	spiffeURI, err := url.Parse(spiffeStr)
	if err != nil {
		return "", fmt.Errorf("build SPIFFE URI: %w", err)
	}
	clientKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return "", fmt.Errorf("generate client key: %w", err)
	}
	clientSerial, err := randomSerial()
	if err != nil {
		return "", fmt.Errorf("generate client serial: %w", err)
	}
	clientTmpl := &x509.Certificate{
		SerialNumber: clientSerial,
		Subject: pkix.Name{
			Organization: []string{"Zenvora Dev"},
			CommonName:   commonName,
		},
		NotBefore:   now.Add(-5 * time.Minute),
		NotAfter:    now.Add(time.Duration(leafDays) * 24 * time.Hour),
		KeyUsage:    x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
		URIs:        []*url.URL{spiffeURI},
	}
	clientDER, err := x509.CreateCertificate(rand.Reader, clientTmpl, caCert, &clientKey.PublicKey, caKey)
	if err != nil {
		return "", fmt.Errorf("create client certificate: %w", err)
	}
	if err := writeCertAndKey(outDir, fileName, clientDER, clientKey); err != nil {
		return "", fmt.Errorf("write client files: %w", err)
	}
	return spiffeURI.String(), nil
}

func randomSerial() (*big.Int, error) {
	limit := new(big.Int).Lsh(big.NewInt(1), 128)
	return rand.Int(rand.Reader, limit)
}

func writeCertAndKey(dir, name string, certDER []byte, key *ecdsa.PrivateKey) error {
	certPath := filepath.Join(dir, name+".crt")
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: certDER})
	if err := os.WriteFile(certPath, certPEM, 0o644); err != nil {
		return fmt.Errorf("write %s: %w", certPath, err)
	}

	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return fmt.Errorf("marshal %s key: %w", name, err)
	}
	keyPath := filepath.Join(dir, name+".key")
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
	if err := os.WriteFile(keyPath, keyPEM, 0o600); err != nil {
		return fmt.Errorf("write %s: %w", keyPath, err)
	}
	return nil
}
