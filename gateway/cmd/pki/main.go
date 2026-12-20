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
	"log"
	"math/big"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"time"

	"github.com/google/uuid"
)

func main() {
	outDir := flag.String("out-dir", "deploy/certs", "Output directory for generated dev certificates")
	tenantID := flag.String("tenant-id", "00000000-0000-0000-0000-000000000001", "Tenant UUID for agent SPIFFE SAN URI")
	hostID := flag.String("host-id", "dev-host-01", "Host ID for agent SPIFFE SAN URI")
	flag.Parse()

	if _, err := uuid.Parse(*tenantID); err != nil {
		log.Fatalf("invalid --tenant-id %q: %v", *tenantID, err)
	}
	if *hostID == "" {
		log.Fatal("--host-id must not be empty")
	}

	if err := os.MkdirAll(*outDir, 0o755); err != nil {
		log.Fatalf("create output directory %q: %v", *outDir, err)
	}

	now := time.Now().UTC()

	// 1. Self-signed Dev CA
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		log.Fatalf("generate CA key: %v", err)
	}
	caSerial, err := randomSerial()
	if err != nil {
		log.Fatalf("generate CA serial: %v", err)
	}
	caTmpl := &x509.Certificate{
		SerialNumber: caSerial,
		Subject: pkix.Name{
			Organization: []string{"Zenvora Dev"},
			CommonName:   "Zenvora Dev Root CA",
		},
		NotBefore:             now.Add(-5 * time.Minute),
		NotAfter:              now.Add(365 * 24 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign | x509.KeyUsageDigitalSignature,
		BasicConstraintsValid: true,
		IsCA:                  true,
		MaxPathLenZero:        true,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, &caKey.PublicKey, caKey)
	if err != nil {
		log.Fatalf("create CA certificate: %v", err)
	}
	caCert, err := x509.ParseCertificate(caDER)
	if err != nil {
		log.Fatalf("parse CA certificate: %v", err)
	}
	if err := writeCertAndKey(*outDir, "ca", caDER, caKey); err != nil {
		log.Fatalf("write CA files: %v", err)
	}

	// 2. Gateway Server Cert (localhost, 127.0.0.1, ServerAuth)
	gwKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		log.Fatalf("generate gateway key: %v", err)
	}
	gwSerial, err := randomSerial()
	if err != nil {
		log.Fatalf("generate gateway serial: %v", err)
	}
	gwTmpl := &x509.Certificate{
		SerialNumber: gwSerial,
		Subject: pkix.Name{
			Organization: []string{"Zenvora Dev"},
			CommonName:   "zenvora-gateway",
		},
		NotBefore:   now.Add(-5 * time.Minute),
		NotAfter:    now.Add(90 * 24 * time.Hour),
		KeyUsage:    x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames:    []string{"localhost", "gateway"},
		IPAddresses: []net.IP{net.ParseIP("127.0.0.1"), net.IPv6loopback},
	}
	gwDER, err := x509.CreateCertificate(rand.Reader, gwTmpl, caCert, &gwKey.PublicKey, caKey)
	if err != nil {
		log.Fatalf("create gateway certificate: %v", err)
	}
	if err := writeCertAndKey(*outDir, "gateway", gwDER, gwKey); err != nil {
		log.Fatalf("write gateway files: %v", err)
	}

	// 3. Agent Client Cert (SPIFFE SAN URI, ClientAuth)
	spiffeURI, err := url.Parse(fmt.Sprintf("spiffe://zenvora/tenant/%s/host/%s", *tenantID, *hostID))
	if err != nil {
		log.Fatalf("build SPIFFE URI: %v", err)
	}
	agentKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		log.Fatalf("generate agent key: %v", err)
	}
	agentSerial, err := randomSerial()
	if err != nil {
		log.Fatalf("generate agent serial: %v", err)
	}
	agentTmpl := &x509.Certificate{
		SerialNumber: agentSerial,
		Subject: pkix.Name{
			Organization: []string{"Zenvora Dev"},
			CommonName:   fmt.Sprintf("agent-%s", *hostID),
		},
		NotBefore:   now.Add(-5 * time.Minute),
		NotAfter:    now.Add(90 * 24 * time.Hour),
		KeyUsage:    x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
		URIs:        []*url.URL{spiffeURI},
	}
	agentDER, err := x509.CreateCertificate(rand.Reader, agentTmpl, caCert, &agentKey.PublicKey, caKey)
	if err != nil {
		log.Fatalf("create agent certificate: %v", err)
	}
	if err := writeCertAndKey(*outDir, "agent", agentDER, agentKey); err != nil {
		log.Fatalf("write agent files: %v", err)
	}

	log.Printf("generated dev PKI in %s (tenant=%s host=%s spiffe=%s)", *outDir, *tenantID, *hostID, spiffeURI.String())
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
