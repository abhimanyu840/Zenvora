package universalpack

import (
	"fmt"

	"github.com/abhimanyu840/Zenvora/collectors/internal/storageprofile"
)

const (
	// LegacyStorageAdapterName identifies the lossless v1 storage-profile adapter.
	LegacyStorageAdapterName = "storage-profile-v1-to-universal-v1"
)

// FromStorageProfile losslessly adapts a legacy zenvora/storage-profile/v1 pack
// to zenvora/universal-profile-pack/v1.
func FromStorageProfile(src *storageprofile.ProfilePack, tenantID string, sig Ed25519Signature) (*UniversalPack, error) {
	if src == nil {
		return nil, fmt.Errorf("universalpack: source storageprofile is nil")
	}

	allowlist := make([]AllowlistEntry, 0, len(src.Allowlist))
	for _, a := range src.Allowlist {
		allowlist = append(allowlist, AllowlistEntry{
			Protocol: "rest_pipeline",
			Method:   a.Method,
			Path:     a.Path,
			Reads:    true,
		})
	}

	pipeline := make([]PipelineStep, 0, len(src.Pipeline))
	for _, s := range src.Pipeline {
		step := PipelineStep{
			ID:   s.ID,
			Type: s.Type,
			From: s.From,
		}
		if s.Emit != nil {
			step.Emit = &EmitSpec{Kind: s.Emit.Kind}
		}
		pipeline = append(pipeline, step)
	}

	var minVer, maxVer *string
	if src.MinVersion != "" {
		v := src.MinVersion
		minVer = &v
	}
	if src.MaxVersion != "" {
		v := src.MaxVersion
		maxVer = &v
	}

	budgets := Budgets{
		MaxCalls:           clampPositive(src.Budgets.MaxCalls, MaxCallsCeiling),
		MaxSeconds:         clampPositive(src.Budgets.MaxSeconds, MaxSecondsCeiling),
		MaxFanout:          clampPositive(src.Budgets.MaxFanout, MaxFanoutCeiling),
		MaxPages:           clampPositive(src.Budgets.MaxPages, MaxPagesCeiling),
		MaxBytes:           clampPositive(src.Budgets.MaxBytes, MaxBytesCeiling),
		CELCostLimit:       MaxCELCostLimit,
		MaxLabels:          MaxLabels,
		MaxLabelValueBytes: MaxLabelValueBytes,
	}

	var sigCopy *Ed25519Signature
	if sig.Algorithm != "" || sig.KeyID != "" || sig.SignatureBase64 != "" {
		s := sig
		sigCopy = &s
	}

	pack := &UniversalPack{
		SchemaVersion: SchemaVersion,
		TenantID:      tenantID,
		APIVersion:    APIVersion,
		PackID:        src.ID,
		Version:       "1.0.0",
		Vendor:        src.Vendor,
		Product:       src.Product,
		Description:   src.Description,
		Domain:        "storage",
		SourceLevel:   src.SourceLevel,
		Status:        src.Status,
		MinVersion:    minVer,
		MaxVersion:    maxVer,
		Protocols:     []string{"rest_pipeline"},
		Headers:       src.Headers,
		Auth:          &Auth{Type: src.Auth.Type},
		Allowlist:     allowlist,
		Budgets:       budgets,
		Pipeline:      pipeline,
		LegacyCompat: &LegacyStorageCompat{
			SourceAPIVersion: storageprofile.APIVersion,
			Adapter:          LegacyStorageAdapterName,
			Lossless:         true,
			OriginalID:       src.ID,
		},
		Signature: sigCopy,
	}

	return pack, nil
}

func clampPositive(val, ceiling int) int {
	if val <= 0 {
		return ceiling
	}
	if val > ceiling {
		return ceiling
	}
	return val
}
