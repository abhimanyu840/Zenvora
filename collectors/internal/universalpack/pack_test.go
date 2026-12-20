package universalpack

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/abhimanyu840/Zenvora/collectors/internal/storageprofile"
)

func generateTestKeypair(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	return pub, priv
}

func makeValidPack() *UniversalPack {
	cmd := "uname -a"
	sum := sha256.Sum256([]byte(cmd))
	cmdSHA := hex.EncodeToString(sum[:])

	return &UniversalPack{
		SchemaVersion: SchemaVersion,
		TenantID:      "11111111-1111-4111-8111-111111111111",
		APIVersion:    APIVersion,
		PackID:        "test-universal-pack",
		Version:       "1.0.0",
		Vendor:        "cisco",
		Product:       "nexus-nxos",
		Domain:        "network",
		SourceLevel:   "device",
		Status:        "supported",
		Protocols:     []string{"snmp_table", "ssh_command"},
		MatchRules: []MatchRule{
			{Kind: "snmp_sys_object_id_prefix", Pattern: "1.3.6.1.4.1.9.12", Priority: 100},
		},
		Auth: &Auth{
			Type:      "snmpv3_usm_ref",
			SecretRef: "collectors/dc-eu-1/snmpv3",
		},
		Allowlist: []AllowlistEntry{
			{
				Protocol:      "ssh_command",
				CommandSHA256: cmdSHA,
				Reads:         true,
			},
		},
		Budgets: Budgets{
			MaxCalls:           1000,
			MaxSeconds:         60,
			MaxFanout:          32,
			MaxPages:           50,
			MaxBytes:           4194304,
			CELCostLimit:       10000,
			MaxLabels:          16,
			MaxLabelValueBytes: 128,
		},
		Pipeline: []PipelineStep{
			{
				ID:   "check_uname",
				Type: "ssh_command",
				Command: &CommandSpec{
					CommandTemplate: cmd,
					CommandSHA256:   cmdSHA,
					TimeoutSeconds:  10,
				},
			},
		},
	}
}

func signPackWithEmbedded(t *testing.T, pack *UniversalPack, keyID string, priv ed25519.PrivateKey) ([]byte, []byte) {
	t.Helper()
	pack.Signature = nil
	rawNoSig, err := json.Marshal(pack)
	if err != nil {
		t.Fatalf("Marshal pack: %v", err)
	}
	canonical, err := canonicalPayloadWithoutSignature(rawNoSig)
	if err != nil {
		t.Fatalf("canonicalPayloadWithoutSignature: %v", err)
	}
	sum := sha256.Sum256(canonical)
	embSig := ed25519.Sign(priv, canonical)
	pack.Signature = &Ed25519Signature{
		Algorithm:       "ed25519",
		KeyID:           keyID,
		Signer:          "test@zenvora.io",
		ContentSHA256:   hex.EncodeToString(sum[:]),
		SignatureBase64: base64.StdEncoding.EncodeToString(embSig),
		SignedAt:        "2026-12-16T08:00:00Z",
	}
	raw, err := json.Marshal(pack)
	if err != nil {
		t.Fatalf("Marshal signed: %v", err)
	}
	detachedSig := ed25519.Sign(priv, raw)
	return raw, detachedSig
}

func TestUniversalPack_LoadSignedPack_Valid(t *testing.T) {
	pub, priv := generateTestKeypair(t)
	trust := TrustStore{"signer-1": pub}
	raw, sig := signPackWithEmbedded(t, makeValidPack(), "signer-1", priv)

	got, err := LoadSignedPack(raw, sig, trust, LoaderOptions{})
	if err != nil {
		t.Fatalf("LoadSignedPack failed: %v", err)
	}
	if got.PackID != "test-universal-pack" {
		t.Fatalf("unexpected pack_id: %s", got.PackID)
	}
}

func TestUniversalPack_LoadSignedPack_RejectsUnsigned(t *testing.T) {
	pub, _ := generateTestKeypair(t)
	trust := TrustStore{"signer-1": pub}
	raw, _ := json.Marshal(makeValidPack())

	_, err := LoadSignedPack(raw, nil, trust, LoaderOptions{DevAllowUnsigned: false})
	if !errors.Is(err, ErrInvalidSignature) {
		t.Fatalf("expected ErrInvalidSignature, got %v", err)
	}
}

func TestUniversalPack_LoadSignedPack_RejectsTampered(t *testing.T) {
	pub, priv := generateTestKeypair(t)
	trust := TrustStore{"signer-1": pub}
	raw, sig := signPackWithEmbedded(t, makeValidPack(), "signer-1", priv)

	tampered := make([]byte, len(raw))
	copy(tampered, raw)
	tampered[len(tampered)/2] ^= 0x01

	_, err := LoadSignedPack(tampered, sig, trust, LoaderOptions{})
	if !errors.Is(err, ErrInvalidSignature) {
		t.Fatalf("expected ErrInvalidSignature for tampered payload, got %v", err)
	}
}

func TestUniversalPack_LoadSignedPack_RejectsUnknownKeyID(t *testing.T) {
	pub, priv := generateTestKeypair(t)
	trust := TrustStore{"other-key": pub}
	raw, sig := signPackWithEmbedded(t, makeValidPack(), "unknown-key", priv)

	_, err := LoadSignedPack(raw, sig, trust, LoaderOptions{})
	if !errors.Is(err, ErrUntrustedKey) {
		t.Fatalf("expected ErrUntrustedKey, got %v", err)
	}
}

func TestUniversalPack_LoadSignedPack_RejectsTrailingAndUnknownFields(t *testing.T) {
	pub, priv := generateTestKeypair(t)
	trust := TrustStore{"signer-1": pub}

	raw, _ := signPackWithEmbedded(t, makeValidPack(), "signer-1", priv)
	trailing := append(append([]byte{}, raw...), []byte(`{"extra":1}`)...)
	sigTrailing := ed25519.Sign(priv, trailing)
	if _, err := LoadSignedPack(trailing, sigTrailing, trust, LoaderOptions{}); err == nil {
		t.Fatal("expected error for trailing JSON content")
	}

	unknownField := []byte(`{"schema_version":"1.0.0","unknown_field":true}`)
	sigUnknown := ed25519.Sign(priv, unknownField)
	if _, err := LoadSignedPack(unknownField, sigUnknown, trust, LoaderOptions{}); err == nil {
		t.Fatal("expected error for unknown JSON field")
	}
}

func TestUniversalPack_Validate_HardCapsAndAllowlist(t *testing.T) {
	tests := []struct {
		name   string
		mutate func(p *UniversalPack)
	}{
		{
			name:   "cel_cost_limit_exceeded",
			mutate: func(p *UniversalPack) { p.Budgets.CELCostLimit = 10001 },
		},
		{
			name:   "max_labels_exceeded",
			mutate: func(p *UniversalPack) { p.Budgets.MaxLabels = 17 },
		},
		{
			name:   "max_label_value_bytes_exceeded",
			mutate: func(p *UniversalPack) { p.Budgets.MaxLabelValueBytes = 129 },
		},
		{
			name: "local_json_max_body_bytes_exceeded",
			mutate: func(p *UniversalPack) {
				p.Pipeline = []PipelineStep{{
					ID:        "local_step",
					Type:      "local_json",
					LocalJSON: &LocalJsonSpec{LoopbackURL: "http://127.0.0.1:9100/metrics", MaxBodyBytes: 1048577},
				}}
			},
		},
		{
			name: "local_json_non_loopback_url",
			mutate: func(p *UniversalPack) {
				p.Pipeline = []PipelineStep{{
					ID:        "local_step",
					Type:      "local_json",
					LocalJSON: &LocalJsonSpec{LoopbackURL: "http://10.0.0.5:9100/metrics", MaxBodyBytes: 1024},
				}}
			},
		},
		{
			name: "ssh_command_sha256_mismatch",
			mutate: func(p *UniversalPack) {
				p.Pipeline[0].Command.CommandSHA256 = "0000000000000000000000000000000000000000000000000000000000000000"
			},
		},
		{
			name: "auth_secret_ref_traversal",
			mutate: func(p *UniversalPack) {
				p.Auth.SecretRef = "collectors/../secrets/root"
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			p := makeValidPack()
			tc.mutate(p)
			if err := p.Validate(); err == nil {
				t.Fatalf("expected Validate() to fail for %s", tc.name)
			}
		})
	}
}

func TestUniversalPack_FromStorageProfile_Lossless(t *testing.T) {
	src := &storageprofile.ProfilePack{
		APIVersion:  storageprofile.APIVersion,
		ID:          "hitachi-vsp-rest",
		Vendor:      "hitachi",
		Product:     "vsp",
		SourceLevel: "array",
		Status:      "supported",
		Auth:        storageprofile.AuthSpec{Type: "session_login"},
		Allowlist: []storageprofile.AllowlistEntry{
			{Method: "GET", Path: "/ConfigurationManager/v1/objects/storages"},
		},
		Budgets: storageprofile.Budgets{
			MaxCalls:   500,
			MaxSeconds: 60,
			MaxFanout:  16,
			MaxPages:   20,
			MaxBytes:   1048576,
		},
		Pipeline: []storageprofile.PipelineStep{
			{ID: "get_arrays", Type: "request"},
		},
	}

	got, err := FromStorageProfile(src, "11111111-1111-4111-8111-111111111111", Ed25519Signature{})
	if err != nil {
		t.Fatalf("FromStorageProfile failed: %v", err)
	}
	if err := got.Validate(); err != nil {
		t.Fatalf("adapted pack Validate() failed: %v", err)
	}
	if got.LegacyCompat == nil || !got.LegacyCompat.Lossless || got.LegacyCompat.OriginalID != "hitachi-vsp-rest" {
		t.Fatalf("unexpected legacy_compat: %+v", got.LegacyCompat)
	}
	if len(got.Allowlist) != 1 || !got.Allowlist[0].Reads || got.Allowlist[0].Protocol != "rest_pipeline" {
		t.Fatalf("unexpected allowlist: %+v", got.Allowlist)
	}
}

func TestUniversalPack_MatchDevice_PriorityOrdering(t *testing.T) {
	lowPrio := makeValidPack()
	lowPrio.PackID = "generic-snmp"
	lowPrio.MatchRules = []MatchRule{
		{Kind: "snmp_sys_descr_regex", Pattern: "Cisco NX-OS", Priority: 200},
	}

	highPrio := makeValidPack()
	highPrio.PackID = "cisco-nxos-specific"
	highPrio.MatchRules = []MatchRule{
		{Kind: "snmp_sys_object_id_prefix", Pattern: "1.3.6.1.4.1.9.12.3", Priority: 50},
	}

	fp := DeviceFingerprint{
		SysObjectID: "1.3.6.1.4.1.9.12.3.1.3",
		SysDescr:    "Cisco NX-OS(tm) nxos.9.3.8.bin",
	}

	matched, rule, ok := MatchDevice([]*UniversalPack{lowPrio, highPrio}, fp)
	if !ok {
		t.Fatal("expected MatchDevice to match")
	}
	if matched.PackID != "cisco-nxos-specific" || rule.Priority != 50 {
		t.Fatalf("expected cisco-nxos-specific (priority 50), got %s (priority %d)", matched.PackID, rule.Priority)
	}
}

func TestUniversalPack_ContractFixtures(t *testing.T) {
	posPath := filepath.Join("..", "..", "..", "tests", "contracts", "fixtures", "v1", "positive", "universal-profile-pack.v1__snmp_if_getbulk.json")
	if raw, err := os.ReadFile(posPath); err == nil {
		pack, err := LoadSignedPack(raw, nil, nil, LoaderOptions{DevAllowUnsigned: true})
		if err != nil {
			t.Fatalf("positive fixture failed: %v", err)
		}
		if pack.PackID != "cisco-nxos-if-mib" {
			t.Fatalf("unexpected fixture pack_id: %s", pack.PackID)
		}
	} else {
		t.Logf("skipping positive fixture (%s): %v", posPath, err)
	}

	negPath := filepath.Join("..", "..", "..", "tests", "contracts", "fixtures", "v1", "negative", "universal-profile-pack.v1__cel_cost_exceeded.json")
	if raw, err := os.ReadFile(negPath); err == nil {
		if _, err := LoadSignedPack(raw, nil, nil, LoaderOptions{DevAllowUnsigned: true}); err == nil {
			t.Fatalf("expected negative fixture %s to fail validation", negPath)
		}
	} else {
		t.Logf("skipping negative fixture (%s): %v", negPath, err)
	}
}
