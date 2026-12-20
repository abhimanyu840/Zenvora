package universalpack

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
)

var (
	// ErrInvalidSignature is returned when a pack signature is missing (and
	// DevAllowUnsigned is false), malformed, tampered with, or fails verification.
	ErrInvalidSignature = errors.New("universalpack: invalid or missing signature")

	// ErrUntrustedKey is returned when a signature references a key_id not in TrustStore.
	ErrUntrustedKey = errors.New("universalpack: untrusted key_id")

	// ErrContentHashMismatch is returned when embedded content_sha256 does not match the canonical payload.
	ErrContentHashMismatch = errors.New("universalpack: content_sha256 mismatch")
)

// TrustStore maps pinned key_id strings to Ed25519 public keys.
type TrustStore map[string]ed25519.PublicKey

// LoaderOptions configures LoadSignedPack behavior.
type LoaderOptions struct {
	// DevAllowUnsigned permits loading an unsigned pack when sig is empty.
	// It MUST remain false in production deployments.
	DevAllowUnsigned bool
}

// [HUMAN REVIEW] Security-critical Ed25519 pack signature verification gate (SEC-15).
// Verifies the detached Ed25519 signature over the exact raw pack bytes BEFORE parsing JSON.
func verifyDetachedSignature(raw []byte, sig []byte, trustStore TrustStore, opts LoaderOptions) error {
	if len(sig) == 0 {
		if opts.DevAllowUnsigned {
			return nil
		}
		return ErrInvalidSignature
	}
	if len(sig) != ed25519.SignatureSize {
		return ErrInvalidSignature
	}
	if len(trustStore) == 0 {
		return ErrUntrustedKey
	}
	for _, key := range trustStore {
		if len(key) != ed25519.PublicKeySize {
			continue
		}
		if ed25519.Verify(key, raw, sig) {
			return nil
		}
	}
	return ErrInvalidSignature
}

// [HUMAN REVIEW] Security-critical embedded Ed25519 + content_sha256 verification (SEC-15).
func verifyEmbeddedSignature(raw []byte, sig *Ed25519Signature, trustStore TrustStore) error {
	if sig.Algorithm != "ed25519" {
		return ErrInvalidSignature
	}
	pub, ok := trustStore[sig.KeyID]
	if !ok || len(pub) != ed25519.PublicKeySize {
		return ErrUntrustedKey
	}
	sigBytes, err := base64.StdEncoding.DecodeString(sig.SignatureBase64)
	if err != nil || len(sigBytes) != ed25519.SignatureSize {
		return ErrInvalidSignature
	}

	canonical, err := canonicalPayloadWithoutSignature(raw)
	if err != nil {
		return fmt.Errorf("universalpack: canonicalize payload: %w", err)
	}

	sum := sha256.Sum256(canonical)
	actualHash := hex.EncodeToString(sum[:])
	if !strings.EqualFold(actualHash, sig.ContentSHA256) {
		return ErrContentHashMismatch
	}

	if !ed25519.Verify(pub, canonical, sigBytes) {
		return ErrInvalidSignature
	}
	return nil
}

func canonicalPayloadWithoutSignature(raw []byte) ([]byte, error) {
	var m map[string]json.RawMessage
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, err
	}
	delete(m, "signature")
	return json.Marshal(m)
}

// LoadSignedPack verifies the detached Ed25519 signature over raw JSON pack bytes
// BEFORE decoding, decodes strictly with DisallowUnknownFields, verifies any embedded
// signature block against trustStore, and runs Validate().
func LoadSignedPack(raw []byte, sig []byte, trustStore TrustStore, opts LoaderOptions) (*UniversalPack, error) {
	if err := verifyDetachedSignature(raw, sig, trustStore, opts); err != nil {
		return nil, err
	}

	var pack UniversalPack
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&pack); err != nil {
		return nil, fmt.Errorf("universalpack: decode pack JSON: %w", err)
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		return nil, fmt.Errorf("universalpack: unexpected trailing JSON content")
	}

	if pack.Signature != nil && !opts.DevAllowUnsigned {
		if err := verifyEmbeddedSignature(raw, pack.Signature, trustStore); err != nil {
			return nil, err
		}
	}

	if err := pack.Validate(); err != nil {
		return nil, err
	}
	return &pack, nil
}
