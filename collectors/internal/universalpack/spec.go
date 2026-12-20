package universalpack

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"regexp"
	"strings"
)

const (
	// APIVersion is the required apiVersion for v1 universal profile packs.
	APIVersion = "zenvora/universal-profile-pack/v1"
	// SchemaVersion is the required schema_version for v1 universal profile packs.
	SchemaVersion = "1.0.0"

	// Engine-enforced hard budget ceilings matching universal-profile-pack.v1.schema.json.
	MaxCallsCeiling       = 5000
	MaxSecondsCeiling     = 300
	MaxFanoutCeiling      = 128
	MaxPagesCeiling       = 100
	MaxBytesCeiling       = 16777216 // 16 MiB
	MaxCELCostLimit       = 10000
	MaxLabels             = 16
	MaxLabelValueBytes    = 128
	MaxLocalJSONBodyBytes = 1048576 // 1 MiB
)

var (
	packIDRe      = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,127}$`)
	versionRe     = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.-]+)?$`)
	stepIDRe      = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]*$`)
	loopbackURLRe = regexp.MustCompile(`^https?://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]+)?/`)

	validDomains = map[string]bool{
		"storage":        true,
		"network":        true,
		"compute":        true,
		"virtualization": true,
		"cloud":          true,
		"kubernetes":     true,
		"application":    true,
		"power_env":      true,
	}
	validSourceLevels = map[string]bool{
		"device":  true,
		"array":   true,
		"manager": true,
		"cluster": true,
		"host":    true,
		"service": true,
	}
	validStatuses = map[string]bool{
		"experimental": true,
		"supported":    true,
		"deprecated":   true,
	}
	validProtocols = map[string]bool{
		"snmp_scalar":   true,
		"snmp_table":    true,
		"snmp_trap":     true,
		"rest_pipeline": true,
		"redfish":       true,
		"ssh_command":   true,
		"winrm_query":   true,
		"local_json":    true,
	}
	validMatchKinds = map[string]bool{
		"snmp_sys_object_id_prefix": true,
		"snmp_sys_descr_regex":      true,
		"http_banner_regex":         true,
		"redfish_odata_type":        true,
		"api_version_probe":         true,
		"ssh_uname_regex":           true,
		"winrm_os_regex":            true,
	}
)

// UniversalPack represents a zenvora/universal-profile-pack/v1 signed profile pack.
type UniversalPack struct {
	SchemaVersion    string               `json:"schema_version"`
	TenantID         string               `json:"tenant_id"`
	SourceInstanceID *string              `json:"source_instance_id,omitempty"`
	APIVersion       string               `json:"apiVersion"`
	PackID           string               `json:"pack_id"`
	Version          string               `json:"version"`
	Vendor           string               `json:"vendor"`
	Product          string               `json:"product"`
	Description      string               `json:"description,omitempty"`
	Domain           string               `json:"domain"`
	SourceLevel      string               `json:"source_level,omitempty"`
	Status           string               `json:"status"`
	MinVersion       *string              `json:"min_version,omitempty"`
	MaxVersion       *string              `json:"max_version,omitempty"`
	Protocols        []string             `json:"protocols"`
	MatchRules       []MatchRule          `json:"match_rules,omitempty"`
	Headers          map[string]string    `json:"headers,omitempty"`
	Auth             *Auth                `json:"auth,omitempty"`
	Allowlist        []AllowlistEntry     `json:"allowlist,omitempty"`
	Budgets          Budgets              `json:"budgets"`
	Pagination       *Pagination          `json:"pagination,omitempty"`
	Pipeline         []PipelineStep       `json:"pipeline"`
	TrapMappings     []TrapMapping        `json:"trap_mappings,omitempty"`
	HealthRules      []HealthRuleRef      `json:"health_rules,omitempty"`
	LegacyCompat     *LegacyStorageCompat `json:"legacy_compat,omitempty"`
	Signature        *Ed25519Signature    `json:"signature,omitempty"`
}

// MatchRule defines a device-to-pack fingerprinting rule.
type MatchRule struct {
	Kind     string `json:"kind"`
	Pattern  string `json:"pattern"`
	Priority int    `json:"priority"`
}

// Auth defines authentication metadata using Vault secret_ref only.
type Auth struct {
	Type      string `json:"type"`
	SecretRef string `json:"secret_ref,omitempty"`
}

// AllowlistEntry defines an allowed read-only protocol operation.
type AllowlistEntry struct {
	Protocol      string `json:"protocol"`
	Method        string `json:"method,omitempty"`
	Path          string `json:"path,omitempty"`
	OIDPrefix     string `json:"oid_prefix,omitempty"`
	CommandSHA256 string `json:"command_sha256,omitempty"`
	Reads         bool   `json:"reads"`
}

// Budgets defines hard-capped execution and cardinality budgets.
type Budgets struct {
	MaxCalls           int `json:"max_calls"`
	MaxSeconds         int `json:"max_seconds"`
	MaxFanout          int `json:"max_fanout"`
	MaxPages           int `json:"max_pages"`
	MaxBytes           int `json:"max_bytes"`
	CELCostLimit       int `json:"cel_cost_limit"`
	MaxLabels          int `json:"max_labels"`
	MaxLabelValueBytes int `json:"max_label_value_bytes"`
}

// Pagination defines protocol pagination settings.
type Pagination struct {
	Type           string `json:"type"`
	MaxRepetitions int    `json:"max_repetitions,omitempty"`
	MaxPages       int    `json:"max_pages,omitempty"`
}

// PipelineStep defines a single step in the collection pipeline.
type PipelineStep struct {
	ID        string         `json:"id"`
	Type      string         `json:"type"`
	From      string         `json:"from,omitempty"`
	Method    string         `json:"method,omitempty"`
	Path      string         `json:"path,omitempty"`
	SNMP      *SNMPSpec      `json:"snmp,omitempty"`
	Command   *CommandSpec   `json:"command,omitempty"`
	LocalJSON *LocalJsonSpec `json:"local_json,omitempty"`
	Emit      *EmitSpec      `json:"emit,omitempty"`
}

// SNMPSpec defines SNMP scalar/table polling parameters.
type SNMPSpec struct {
	Operation       string   `json:"operation"`
	OIDs            []string `json:"oids"`
	MaxRepetitions  int      `json:"max_repetitions,omitempty"`
	CounterWrap     string   `json:"counter_wrap,omitempty"`
	IntervalSeconds int      `json:"interval_seconds,omitempty"`
}

// CommandSpec defines a read-only SSH or WinRM command template with pinned SHA-256.
type CommandSpec struct {
	CommandTemplate string `json:"command_template"`
	CommandSHA256   string `json:"command_sha256"`
	TimeoutSeconds  int    `json:"timeout_seconds,omitempty"`
}

// LocalJsonSpec defines a loopback-only local JSON puller step.
type LocalJsonSpec struct {
	LoopbackURL  string `json:"loopback_url"`
	MaxBodyBytes int    `json:"max_body_bytes"`
}

// EmitSpec defines emitted entity/metric/health kind.
type EmitSpec struct {
	Kind string `json:"kind"`
}

// TrapMapping maps an SNMP trap OID to a Zenvora event.
type TrapMapping struct {
	TrapOID   string `json:"trap_oid"`
	EventType string `json:"event_type"`
	Severity  string `json:"severity"`
	ClearOID  string `json:"clear_oid,omitempty"`
}

// HealthRuleRef references a CEL health rule with a bounded cost limit.
type HealthRuleRef struct {
	ID        string `json:"id"`
	Expr      string `json:"expr,omitempty"`
	CostLimit int    `json:"cost_limit,omitempty"`
}

// LegacyStorageCompat records lossless adaptation from zenvora/storage-profile/v1.
type LegacyStorageCompat struct {
	SourceAPIVersion string `json:"source_api_version"`
	Adapter          string `json:"adapter"`
	Lossless         bool   `json:"lossless"`
	OriginalID       string `json:"original_id"`
}

// Ed25519Signature holds embedded Ed25519 signing metadata (SEC-15).
type Ed25519Signature struct {
	Algorithm       string `json:"algorithm"`
	KeyID           string `json:"key_id"`
	Signer          string `json:"signer,omitempty"`
	ContentSHA256   string `json:"content_sha256"`
	SignatureBase64 string `json:"signature_base64"`
	SignedAt        string `json:"signed_at,omitempty"`
}

// Validate enforces all schema constraints, hard budget ceilings, allowlists, and path safety.
func (p *UniversalPack) Validate() error {
	if p.SchemaVersion != SchemaVersion {
		return fmt.Errorf("universalpack: schema_version must be %q, got %q", SchemaVersion, p.SchemaVersion)
	}
	if strings.TrimSpace(p.TenantID) == "" {
		return fmt.Errorf("universalpack: tenant_id is required")
	}
	if p.APIVersion != APIVersion {
		return fmt.Errorf("universalpack: apiVersion must be %q, got %q", APIVersion, p.APIVersion)
	}
	if !packIDRe.MatchString(p.PackID) {
		return fmt.Errorf("universalpack: invalid pack_id %q", p.PackID)
	}
	if !versionRe.MatchString(p.Version) {
		return fmt.Errorf("universalpack: invalid semver version %q", p.Version)
	}
	if strings.TrimSpace(p.Vendor) == "" || len(p.Vendor) > 128 {
		return fmt.Errorf("universalpack: vendor must be 1..128 chars")
	}
	if strings.TrimSpace(p.Product) == "" || len(p.Product) > 128 {
		return fmt.Errorf("universalpack: product must be 1..128 chars")
	}
	if !validDomains[p.Domain] {
		return fmt.Errorf("universalpack: invalid domain %q", p.Domain)
	}
	if p.SourceLevel != "" && !validSourceLevels[p.SourceLevel] {
		return fmt.Errorf("universalpack: invalid source_level %q", p.SourceLevel)
	}
	if !validStatuses[p.Status] {
		return fmt.Errorf("universalpack: invalid status %q", p.Status)
	}
	if len(p.Protocols) == 0 || len(p.Protocols) > 8 {
		return fmt.Errorf("universalpack: protocols must have 1..8 entries")
	}
	seenProto := make(map[string]bool, len(p.Protocols))
	for _, proto := range p.Protocols {
		if !validProtocols[proto] {
			return fmt.Errorf("universalpack: invalid protocol %q", proto)
		}
		if seenProto[proto] {
			return fmt.Errorf("universalpack: duplicate protocol %q", proto)
		}
		seenProto[proto] = true
	}

	if err := p.Budgets.Validate(); err != nil {
		return err
	}

	if p.Auth != nil && p.Auth.SecretRef != "" {
		if !isSafePath(p.Auth.SecretRef) {
			return fmt.Errorf("universalpack: unsafe auth.secret_ref %q", p.Auth.SecretRef)
		}
	}

	for i, rule := range p.MatchRules {
		if !validMatchKinds[rule.Kind] {
			return fmt.Errorf("universalpack: match_rules[%d] invalid kind %q", i, rule.Kind)
		}
		if strings.TrimSpace(rule.Pattern) == "" {
			return fmt.Errorf("universalpack: match_rules[%d] pattern is required", i)
		}
		if rule.Priority < 1 {
			return fmt.Errorf("universalpack: match_rules[%d] priority must be >= 1", i)
		}
	}

	if len(p.Pipeline) == 0 {
		return fmt.Errorf("universalpack: pipeline must have at least 1 step")
	}
	seenSteps := make(map[string]bool, len(p.Pipeline))
	for i, step := range p.Pipeline {
		if !stepIDRe.MatchString(step.ID) {
			return fmt.Errorf("universalpack: pipeline[%d] invalid id %q", i, step.ID)
		}
		if seenSteps[step.ID] {
			return fmt.Errorf("universalpack: duplicate pipeline step id %q", step.ID)
		}
		seenSteps[step.ID] = true

		if step.Path != "" && !isSafePath(step.Path) {
			return fmt.Errorf("universalpack: pipeline[%d] unsafe path %q", i, step.Path)
		}

		switch step.Type {
		case "local_json":
			if step.LocalJSON == nil {
				return fmt.Errorf("universalpack: pipeline[%d] local_json spec is required", i)
			}
			if !loopbackURLRe.MatchString(step.LocalJSON.LoopbackURL) {
				return fmt.Errorf("universalpack: pipeline[%d] local_json.loopback_url must target loopback", i)
			}
			if step.LocalJSON.MaxBodyBytes < 1 || step.LocalJSON.MaxBodyBytes > MaxLocalJSONBodyBytes {
				return fmt.Errorf("universalpack: pipeline[%d] local_json.max_body_bytes %d out of [1, %d]", i, step.LocalJSON.MaxBodyBytes, MaxLocalJSONBodyBytes)
			}
		case "ssh_command", "winrm_query":
			if step.Command == nil {
				return fmt.Errorf("universalpack: pipeline[%d] command spec is required for %s", i, step.Type)
			}
			sum := sha256.Sum256([]byte(step.Command.CommandTemplate))
			actualSHA := hex.EncodeToString(sum[:])
			if !strings.EqualFold(actualSHA, step.Command.CommandSHA256) {
				return fmt.Errorf("universalpack: pipeline[%d] command_sha256 mismatch: got %s, computed %s", i, step.Command.CommandSHA256, actualSHA)
			}
			if !p.hasReadAllowlistCommand(step.Type, actualSHA) {
				return fmt.Errorf("universalpack: pipeline[%d] %s command_sha256 %s not in allowlist with reads=true", i, step.Type, actualSHA)
			}
		}
	}

	for i, hr := range p.HealthRules {
		if hr.CostLimit > MaxCELCostLimit {
			return fmt.Errorf("universalpack: health_rules[%d] cost_limit %d exceeds %d", i, hr.CostLimit, MaxCELCostLimit)
		}
	}

	return nil
}

// Validate checks all hard budget ceilings.
func (b Budgets) Validate() error {
	if b.MaxCalls < 1 || b.MaxCalls > MaxCallsCeiling {
		return fmt.Errorf("universalpack: budgets.max_calls %d out of [1, %d]", b.MaxCalls, MaxCallsCeiling)
	}
	if b.MaxSeconds < 1 || b.MaxSeconds > MaxSecondsCeiling {
		return fmt.Errorf("universalpack: budgets.max_seconds %d out of [1, %d]", b.MaxSeconds, MaxSecondsCeiling)
	}
	if b.MaxFanout < 1 || b.MaxFanout > MaxFanoutCeiling {
		return fmt.Errorf("universalpack: budgets.max_fanout %d out of [1, %d]", b.MaxFanout, MaxFanoutCeiling)
	}
	if b.MaxPages < 1 || b.MaxPages > MaxPagesCeiling {
		return fmt.Errorf("universalpack: budgets.max_pages %d out of [1, %d]", b.MaxPages, MaxPagesCeiling)
	}
	if b.MaxBytes < 1 || b.MaxBytes > MaxBytesCeiling {
		return fmt.Errorf("universalpack: budgets.max_bytes %d out of [1, %d]", b.MaxBytes, MaxBytesCeiling)
	}
	if b.CELCostLimit < 1 || b.CELCostLimit > MaxCELCostLimit {
		return fmt.Errorf("universalpack: budgets.cel_cost_limit %d out of [1, %d]", b.CELCostLimit, MaxCELCostLimit)
	}
	if b.MaxLabels < 1 || b.MaxLabels > MaxLabels {
		return fmt.Errorf("universalpack: budgets.max_labels %d out of [1, %d]", b.MaxLabels, MaxLabels)
	}
	if b.MaxLabelValueBytes < 1 || b.MaxLabelValueBytes > MaxLabelValueBytes {
		return fmt.Errorf("universalpack: budgets.max_label_value_bytes %d out of [1, %d]", b.MaxLabelValueBytes, MaxLabelValueBytes)
	}
	return nil
}

func (p *UniversalPack) hasReadAllowlistCommand(protocol, sha string) bool {
	for _, entry := range p.Allowlist {
		if entry.Reads && entry.Protocol == protocol && strings.EqualFold(entry.CommandSHA256, sha) {
			return true
		}
	}
	return false
}

func isSafePath(p string) bool {
	lower := strings.ToLower(p)
	if strings.Contains(lower, "..") || strings.Contains(lower, "%2e%2e") {
		return false
	}
	if strings.ContainsRune(p, '\x00') || strings.ContainsRune(p, '\\') {
		return false
	}
	return true
}
