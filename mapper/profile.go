package mapper

import (
	"errors"
	"fmt"
	"strings"
)

const (
	DefaultMaxLabels      = 16
	DefaultMaxValueBytes  = 128
	MinValueBytes         = 16
	MaxRulesPerProfile    = 128
	MaxItemsPerPayload    = 10_000
	MaxRequestBodyBytes   = 64 * 1024
	DefaultHostID         = "universal-telemetry"
	MetricKindGauge       = "gauge"
	MetricKindCounter     = "counter"
)

// AuthConfig describes declarative authentication for REST/Redfish targets.
type AuthConfig struct {
	Type            string `json:"type"`
	LoginPath       string `json:"login_path,omitempty"`
	TokenGJSONPath  string `json:"token_gjson_path,omitempty"`
	HeaderName      string `json:"header_name,omitempty"`
	HeaderPrefix    string `json:"header_prefix,omitempty"`
}

// PaginationConfig describes declarative response pagination.
type PaginationConfig struct {
	Type        string `json:"type"`
	NextPath    string `json:"next_path,omitempty"`
	LimitParam  string `json:"limit_param,omitempty"`
	OffsetParam string `json:"offset_param,omitempty"`
	MaxPages    int    `json:"max_pages,omitempty"`
}

// MappingRule maps a JSON array/object into normalized MetricSample rows.
type MappingRule struct {
	ArrayPath     string            `json:"array_path,omitempty"`
	MetricName    string            `json:"metric_name"`
	Unit          string            `json:"unit,omitempty"`
	Kind          string            `json:"kind,omitempty"`
	ValueExpr     string            `json:"value_expr"`
	TimestampPath string            `json:"timestamp_path,omitempty"`
	HostIDPath    string            `json:"host_id_path,omitempty"`
	Labels        map[string]string `json:"labels,omitempty"`
}

// LabelBudget caps per-sample label cardinality and byte length.
type LabelBudget struct {
	MaxLabels     int `json:"max_labels"`
	MaxValueBytes int `json:"max_value_bytes"`
}

// Profile represents a stored telemetry_mapping_profiles record.
type Profile struct {
	ID               string            `json:"id"`
	Name             string            `json:"name"`
	VendorFamily     string            `json:"vendor_family"`
	AuthConfig       AuthConfig        `json:"auth_config"`
	PaginationConfig PaginationConfig  `json:"pagination_config"`
	RequestMethod    string            `json:"request_method,omitempty"`
	RequestBody      string            `json:"request_body,omitempty"`
	RequestHeaders   map[string]string `json:"request_headers,omitempty"`
	MappingRules     []MappingRule     `json:"mapping_rules"`
	LabelBudget      LabelBudget       `json:"label_budget"`
	Version          int               `json:"version"`
}

// Normalize clamps LabelBudget to safe ClickHouse bounds.
func (b LabelBudget) Normalize() LabelBudget {
	maxLabels := b.MaxLabels
	if maxLabels <= 0 || maxLabels > DefaultMaxLabels {
		maxLabels = DefaultMaxLabels
	}
	maxBytes := b.MaxValueBytes
	if maxBytes <= 0 || maxBytes > DefaultMaxValueBytes {
		maxBytes = DefaultMaxValueBytes
	}
	if maxBytes < MinValueBytes {
		maxBytes = MinValueBytes
	}
	return LabelBudget{
		MaxLabels:     maxLabels,
		MaxValueBytes: maxBytes,
	}
}

// Validate checks profile structure and returns a normalized copy.
func (p Profile) Validate() (Profile, error) {
	if len(p.MappingRules) == 0 {
		return Profile{}, errors.New("mapping_rules must contain at least one rule")
	}
	if len(p.MappingRules) > MaxRulesPerProfile {
		return Profile{}, fmt.Errorf("mapping_rules exceeds max %d", MaxRulesPerProfile)
	}
	out := p
	method := strings.ToUpper(strings.TrimSpace(p.RequestMethod))
	if method == "" {
		method = "GET"
	}
	if method != "GET" && method != "POST" {
		return Profile{}, fmt.Errorf("request_method must be GET or POST, got %q", p.RequestMethod)
	}
	if len(p.RequestBody) > MaxRequestBodyBytes {
		return Profile{}, fmt.Errorf("request_body exceeds max %d bytes", MaxRequestBodyBytes)
	}
	if method == "GET" && strings.TrimSpace(p.RequestBody) != "" {
		return Profile{}, errors.New("request_body is only allowed when request_method is POST")
	}
	out.RequestMethod = method
	out.LabelBudget = p.LabelBudget.Normalize()
	rules := make([]MappingRule, len(p.MappingRules))
	for i, r := range p.MappingRules {
		name := sanitizeMetricName(r.MetricName)
		if name == "" {
			return Profile{}, fmt.Errorf("rule[%d]: metric_name is required", i)
		}
		expr := strings.TrimSpace(r.ValueExpr)
		if expr == "" {
			return Profile{}, fmt.Errorf("rule[%d] (%s): value_expr is required", i, name)
		}
		kind := strings.ToLower(strings.TrimSpace(r.Kind))
		if kind == "" {
			kind = MetricKindGauge
		}
		if kind != MetricKindGauge && kind != MetricKindCounter {
			return Profile{}, fmt.Errorf("rule[%d] (%s): invalid kind %q", i, name, r.Kind)
		}
		r.MetricName = name
		r.ValueExpr = expr
		r.Kind = kind
		rules[i] = r
	}
	out.MappingRules = rules
	return out, nil
}

func sanitizeMetricName(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '.', r == '_', r == '-':
			b.WriteRune(r)
		case r == ' ' || r == '/':
			b.WriteByte('_')
		}
	}
	res := strings.Trim(b.String(), "._-")
	if len(res) > 128 {
		res = res[:128]
	}
	return res
}
