package storageprofile

import (
	"bytes"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

// ErrInvalidSignature is returned when a profile pack signature is missing (and
// DevAllowUnsigned is false), malformed, tampered with, or signed by an untrusted key.
var ErrInvalidSignature = errors.New("storageprofile: invalid or untrusted signature")

// LoaderOptions configures LoadSignedPack behavior.
type LoaderOptions struct {
	// DevAllowUnsigned permits loading an unsigned pack when sig is empty.
	// It MUST remain false in production deployments.
	DevAllowUnsigned bool
}

// [HUMAN REVIEW] Security-critical Ed25519 pack signature verification gate (ST-15).
// Verifies the detached Ed25519 signature over the exact raw pack bytes BEFORE parsing JSON.
// Any empty, malformed, tampered, or untrusted signature returns ErrInvalidSignature unless
// opts.DevAllowUnsigned is explicitly enabled for an empty signature.
func verifyPackSignature(raw []byte, sig []byte, trustedKeys []ed25519.PublicKey, opts LoaderOptions) error {
	if len(sig) == 0 {
		if opts.DevAllowUnsigned {
			return nil
		}
		return ErrInvalidSignature
	}
	if len(sig) != ed25519.SignatureSize {
		return ErrInvalidSignature
	}
	for _, key := range trustedKeys {
		if len(key) != ed25519.PublicKeySize {
			continue
		}
		if ed25519.Verify(key, raw, sig) {
			return nil
		}
	}
	return ErrInvalidSignature
}

// LoadSignedPack verifies the detached Ed25519 signature over raw JSON pack bytes,
// decodes the pack strictly, and runs Validate().
//
// Signature verification ALWAYS runs before JSON decoding so untrusted payloads are
// never parsed.
func LoadSignedPack(raw []byte, sig []byte, trustedKeys []ed25519.PublicKey, opts LoaderOptions) (*ProfilePack, error) {
	if err := verifyPackSignature(raw, sig, trustedKeys, opts); err != nil {
		return nil, err
	}

	var pack ProfilePack
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&pack); err != nil {
		return nil, fmt.Errorf("storageprofile: decode pack JSON: %w", err)
	}
	// Reject trailing garbage after the single top-level JSON object.
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		return nil, fmt.Errorf("storageprofile: unexpected trailing JSON content")
	}

	if err := pack.Validate(); err != nil {
		return nil, err
	}
	return &pack, nil
}
