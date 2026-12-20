package mapper

import (
	"strings"
	"testing"
)

func TestProfileValidateRequestMethodAndBody(t *testing.T) {
	baseRule := MappingRule{
		MetricName: "switch.interface.rx_bps",
		ValueExpr:  "rxBitRate",
	}

	t.Run("default empty request_method normalizes to GET", func(t *testing.T) {
		got, err := (Profile{MappingRules: []MappingRule{baseRule}}).Validate()
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if got.RequestMethod != "GET" {
			t.Fatalf("RequestMethod = %q, want GET", got.RequestMethod)
		}
	})

	t.Run("lowercase post normalizes to POST", func(t *testing.T) {
		got, err := (Profile{
			RequestMethod:  " post ",
			RequestBody:    `{"jsonrpc":"2.0","method":"cli","params":{"cmd":"show interface"}}`,
			RequestHeaders: map[string]string{"Content-Type": "application/json-rpc"},
			MappingRules:   []MappingRule{baseRule},
		}).Validate()
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if got.RequestMethod != "POST" {
			t.Fatalf("RequestMethod = %q, want POST", got.RequestMethod)
		}
	})

	t.Run("rejects unsupported request_method", func(t *testing.T) {
		_, err := (Profile{
			RequestMethod: "DELETE",
			MappingRules:  []MappingRule{baseRule},
		}).Validate()
		if err == nil {
			t.Fatal("expected error for DELETE request_method")
		}
	})

	t.Run("rejects GET with non-empty request_body", func(t *testing.T) {
		_, err := (Profile{
			RequestMethod: "GET",
			RequestBody:   `{"query":"test"}`,
			MappingRules:  []MappingRule{baseRule},
		}).Validate()
		if err == nil {
			t.Fatal("expected error for GET with request_body")
		}
	})

	t.Run("rejects oversized request_body", func(t *testing.T) {
		_, err := (Profile{
			RequestMethod: "POST",
			RequestBody:   strings.Repeat("a", MaxRequestBodyBytes+1),
			MappingRules:  []MappingRule{baseRule},
		}).Validate()
		if err == nil {
			t.Fatal("expected error for oversized request_body")
		}
	})
}
