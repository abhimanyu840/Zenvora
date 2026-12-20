package storageprofile

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"testing"
)

func validPack() ProfilePack {
	return ProfilePack{
		APIVersion:  APIVersion,
		ID:          "test-array",
		Vendor:      "acme",
		Product:     "storex",
		SourceLevel: "array",
		Status:      "experimental",
		Auth: AuthSpec{
			Type: "session_login",
			Login: &LoginSpec{
				Method:      "GET",
				Path:        "/api/rest/login_session",
				Credentials: "basic",
			},
			Apply: &ApplySpec{
				CookieJar:      true,
				CSRFEchoHeader: "DELL-EMC-TOKEN",
			},
		},
		Allowlist: []AllowlistEntry{
			{Method: "GET", Path: "/pools", Reads: true},
			{Method: "GET", Path: "/pools/{id}", Reads: true},
			{Method: "POST", Path: "/metrics/generate", Reads: true, Rationale: "read-only metrics query"},
		},
		Budgets: Budgets{
			MaxCalls:   1000,
			MaxSeconds: 60,
			MaxFanout:  32,
			MaxPages:   50,
			MaxBytes:   8388608,
		},
		Pipeline: []PipelineStep{
			{
				ID:   "list_pools",
				Type: "request",
				Request: &HTTPRequest{
					Method: "GET",
					Path:   "/pools",
				},
			},
			{
				ID:   "emit_pools",
				Type: "emit",
				From: "list_pools",
				Emit: &EmitSpec{Kind: "pool"},
			},
		},
	}
}

func mustMarshal(t *testing.T, p ProfilePack) []byte {
	t.Helper()
	b, err := json.Marshal(p)
	if err != nil {
		t.Fatalf("marshal pack: %v", err)
	}
	return b
}

func mustKeyPair(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate ed25519 key: %v", err)
	}
	return pub, priv
}

func TestLoadSignedPack_ValidSignature(t *testing.T) {
	pub, priv := mustKeyPair(t)
	raw := mustMarshal(t, validPack())
	sig := ed25519.Sign(priv, raw)

	pack, err := LoadSignedPack(raw, sig, []ed25519.PublicKey{pub}, LoaderOptions{})
	if err != nil {
		t.Fatalf("expected valid pack to load, got error: %v", err)
	}
	if pack.ID != "test-array" {
		t.Fatalf("expected id test-array, got %q", pack.ID)
	}
}

func TestLoadSignedPack_TamperedPayload(t *testing.T) {
	pub, priv := mustKeyPair(t)
	raw := mustMarshal(t, validPack())
	sig := ed25519.Sign(priv, raw)

	tampered := append([]byte(nil), raw...)
	tampered[len(tampered)-2] ^= 0x01 // flip 1 bit

	_, err := LoadSignedPack(tampered, sig, []ed25519.PublicKey{pub}, LoaderOptions{})
	if !errors.Is(err, ErrInvalidSignature) {
		t.Fatalf("expected ErrInvalidSignature for tampered payload, got: %v", err)
	}
}

func TestLoadSignedPack_UnsignedPack(t *testing.T) {
	pub, _ := mustKeyPair(t)
	raw := mustMarshal(t, validPack())

	if _, err := LoadSignedPack(raw, nil, []ed25519.PublicKey{pub}, LoaderOptions{}); !errors.Is(err, ErrInvalidSignature) {
		t.Fatalf("expected ErrInvalidSignature for unsigned pack by default, got: %v", err)
	}

	pack, err := LoadSignedPack(raw, nil, []ed25519.PublicKey{pub}, LoaderOptions{DevAllowUnsigned: true})
	if err != nil {
		t.Fatalf("expected unsigned pack to load with DevAllowUnsigned, got: %v", err)
	}
	if pack.APIVersion != APIVersion {
		t.Fatalf("unexpected apiVersion: %q", pack.APIVersion)
	}
}

func TestLoadSignedPack_UntrustedKey(t *testing.T) {
	_, signingPriv := mustKeyPair(t)
	otherPub, _ := mustKeyPair(t)
	raw := mustMarshal(t, validPack())
	sig := ed25519.Sign(signingPriv, raw)

	if _, err := LoadSignedPack(raw, sig, []ed25519.PublicKey{otherPub}, LoaderOptions{}); !errors.Is(err, ErrInvalidSignature) {
		t.Fatalf("expected ErrInvalidSignature for untrusted key, got: %v", err)
	}
	if _, err := LoadSignedPack(raw, sig, nil, LoaderOptions{}); !errors.Is(err, ErrInvalidSignature) {
		t.Fatalf("expected ErrInvalidSignature for empty trustedKeys, got: %v", err)
	}
}

func TestLoadSignedPack_VerifiesBeforeParsing(t *testing.T) {
	pub, _ := mustKeyPair(t)
	invalidJSON := []byte("{not valid json")
	badSig := make([]byte, ed25519.SignatureSize)

	_, err := LoadSignedPack(invalidJSON, badSig, []ed25519.PublicKey{pub}, LoaderOptions{})
	if !errors.Is(err, ErrInvalidSignature) {
		t.Fatalf("expected ErrInvalidSignature before JSON decode error, got: %v", err)
	}
}

func TestPermits_AllowlistAndTraversal(t *testing.T) {
	p := validPack()
	p.Allowlist = append(p.Allowlist, AllowlistEntry{Method: "POST", Path: "/write", Reads: false})

	tests := []struct {
		name   string
		method string
		path   string
		want   bool
	}{
		{"template match", "GET", "/pools/p1", true},
		{"template match with query", "GET", "/pools/p1?limit=10", true},
		{"lowercase method normalized", "get", "/pools/p1", true},
		{"allowlisted POST", "POST", "/metrics/generate", true},
		{"DELETE denied", "DELETE", "/pools/p1", false},
		{"POST reads=false denied", "POST", "/write", false},
		{"unlisted path denied", "GET", "/volumes/v1", false},
		{"multi-segment rejected", "GET", "/pools/p1/extra", false},
		{"dot-dot traversal rejected", "GET", "/pools/../admin", false},
		{"encoded traversal rejected", "GET", "/pools/%2e%2e", false},
		{"dot segment rejected", "GET", "/pools/.", false},
		{"backslash rejected", "GET", "/pools/p1\\x", false},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := p.Permits(tc.method, tc.path); got != tc.want {
				t.Fatalf("Permits(%q, %q) = %v, want %v", tc.method, tc.path, got, tc.want)
			}
		})
	}
}

func TestValidate_ConstraintsAndBudgets(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(*ProfilePack)
	}{
		{"wrong apiVersion", func(p *ProfilePack) { p.APIVersion = "v0" }},
		{"missing login method", func(p *ProfilePack) { p.Auth.Login.Method = "" }},
		{"invalid login method", func(p *ProfilePack) { p.Auth.Login.Method = "DELETE" }},
		{"reads false in allowlist", func(p *ProfilePack) { p.Allowlist[0].Reads = false }},
		{"invalid step type", func(p *ProfilePack) { p.Pipeline[0].Type = "exec" }},
		{"unlisted pipeline request", func(p *ProfilePack) { p.Pipeline[0].Request.Path = "/secret" }},
		{"max_calls overflow", func(p *ProfilePack) { p.Budgets.MaxCalls = MaxCallsCeiling + 1 }},
		{"max_seconds overflow", func(p *ProfilePack) { p.Budgets.MaxSeconds = MaxSecondsCeiling + 1 }},
		{"max_fanout overflow", func(p *ProfilePack) { p.Budgets.MaxFanout = MaxFanoutCeiling + 1 }},
		{"max_pages overflow", func(p *ProfilePack) { p.Budgets.MaxPages = MaxPagesCeiling + 1 }},
		{"max_bytes overflow", func(p *ProfilePack) { p.Budgets.MaxBytes = MaxBytesCeiling + 1 }},
		{"zero budget", func(p *ProfilePack) { p.Budgets.MaxCalls = 0 }},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := validPack()
			tc.mutate(&p)
			if err := p.Validate(); err == nil {
				t.Fatalf("expected Validate() error for %s, got nil", tc.name)
			}
		})
	}
}
