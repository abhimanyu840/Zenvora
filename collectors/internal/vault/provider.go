package vault

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"

	vaultapi "github.com/hashicorp/vault/api"
)

const redactedPlaceholder = "[REDACTED]"

var tenantPathPattern = regexp.MustCompile(`tenants/[^\s:;,)'"]+`)

var (
	// ErrInvalidPath indicates a malformed or unsafe tenant/secret reference.
	ErrInvalidPath = errors.New("invalid vault tenant or secret reference")
	// ErrSecretNotFound indicates the requested secret does not exist.
	ErrSecretNotFound = errors.New("secret not found")
)

// SecretRefSafeError wraps a credential failure with a redacted error message.
// Unwrap intentionally returns nil so callers cannot inspect underlying errors
// that may contain Vault paths or secret material, while Is preserves sentinel
// error matching (such as ErrSecretNotFound and ErrInvalidPath).
type SecretRefSafeError struct {
	msg       string
	sentinels []error
}

// Error returns the redacted error string.
func (e *SecretRefSafeError) Error() string {
	if e == nil {
		return ""
	}
	return e.msg
}

// Unwrap intentionally returns nil to block access to raw underlying errors.
func (e *SecretRefSafeError) Unwrap() error {
	return nil
}

// Is reports whether target matches any preserved sentinel error.
func (e *SecretRefSafeError) Is(target error) bool {
	if e == nil || target == nil {
		return false
	}
	for _, s := range e.sentinels {
		if s != nil && errors.Is(s, target) {
			return true
		}
	}
	return false
}

// RedactSecretError returns a SecretRefSafeError whose message has secretRef,
// any tenant Vault path segments (`tenants/...`), and all non-empty secretValues
// replaced with "[REDACTED]". Unwrap() on the returned error returns nil while
// errors.Is continues to match ErrSecretNotFound and ErrInvalidPath.
func RedactSecretError(err error, secretRef string, secretValues ...string) error {
	if err == nil {
		return nil
	}
	msg := err.Error()
	if ref := strings.TrimSpace(secretRef); ref != "" {
		msg = strings.ReplaceAll(msg, ref, redactedPlaceholder)
	}
	msg = tenantPathPattern.ReplaceAllString(msg, redactedPlaceholder)
	for _, val := range secretValues {
		if val != "" {
			msg = strings.ReplaceAll(msg, val, redactedPlaceholder)
		}
	}
	var sentinels []error
	if errors.Is(err, ErrSecretNotFound) {
		sentinels = append(sentinels, ErrSecretNotFound)
	}
	if errors.Is(err, ErrInvalidPath) {
		sentinels = append(sentinels, ErrInvalidPath)
	}
	return &SecretRefSafeError{
		msg:       msg,
		sentinels: sentinels,
	}
}

func safeNotFoundError() error {
	return &SecretRefSafeError{
		msg:       fmt.Sprintf("%s: %s", ErrSecretNotFound.Error(), redactedPlaceholder),
		sentinels: []error{ErrSecretNotFound},
	}
}

// CredentialProvider retrieves per-tenant credentials without exposing secret
// values in logs or errors.
type CredentialProvider interface {
	GetSecret(ctx context.Context, tenantID, secretRef string) (map[string]string, error)
}

// BuildTenantSecretPath validates tenantID and secretRef and constructs the
// canonical KV v2 path `tenants/<tenant_id>/<secret_ref>`.
func BuildTenantSecretPath(tenantID, secretRef string) (string, error) {
	t := strings.TrimSpace(tenantID)
	r := strings.TrimSpace(secretRef)
	if t == "" || r == "" {
		return "", ErrInvalidPath
	}
	if strings.Contains(t, "/") || strings.Contains(t, "\\") || strings.Contains(t, "..") {
		return "", ErrInvalidPath
	}
	if strings.Contains(r, "\\") || strings.HasPrefix(r, "/") || strings.HasSuffix(r, "/") {
		return "", ErrInvalidPath
	}
	for _, seg := range strings.Split(r, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return "", ErrInvalidPath
		}
	}
	return fmt.Sprintf("tenants/%s/%s", t, r), nil
}

// VaultKV2Provider fetches per-tenant secrets from HashiCorp Vault KV v2.
type VaultKV2Provider struct {
	client *vaultapi.Client
	mount  string
}

// NewVaultKV2Provider creates a VaultKV2Provider from Vault address, token, and KV mount.
func NewVaultKV2Provider(addr, token, mount string) (*VaultKV2Provider, error) {
	cfg := vaultapi.DefaultConfig()
	if strings.TrimSpace(addr) != "" {
		cfg.Address = addr
	}
	client, err := vaultapi.NewClient(cfg)
	if err != nil {
		return nil, fmt.Errorf("init vault client: %w", err)
	}
	if strings.TrimSpace(token) != "" {
		client.SetToken(token)
	}
	return NewVaultKV2ProviderFromClient(client, mount)
}

// NewVaultKV2ProviderFromClient wraps an existing Vault API client.
func NewVaultKV2ProviderFromClient(client *vaultapi.Client, mount string) (*VaultKV2Provider, error) {
	if client == nil {
		return nil, errors.New("vault client is required")
	}
	m := strings.TrimSpace(mount)
	if m == "" {
		m = "secret"
	}
	return &VaultKV2Provider{
		client: client,
		mount:  m,
	}, nil
}

// String redacts sensitive provider state.
func (p *VaultKV2Provider) String() string {
	return fmt.Sprintf("VaultKV2Provider{mount:%q,token:[REDACTED]}", p.mount)
}

// GetSecret retrieves a secret from `tenants/<tenant_id>/<secret_ref>`.
func (p *VaultKV2Provider) GetSecret(ctx context.Context, tenantID, secretRef string) (map[string]string, error) {
	path, err := BuildTenantSecretPath(tenantID, secretRef)
	if err != nil {
		return nil, err
	}
	secret, err := p.client.KVv2(p.mount).Get(ctx, path)
	if err != nil {
		if errors.Is(err, vaultapi.ErrSecretNotFound) {
			return nil, safeNotFoundError()
		}
		return nil, RedactSecretError(fmt.Errorf("vault kvv2 get %s: %w", redactedPlaceholder, err), path, secretRef)
	}
	if secret == nil || secret.Data == nil {
		return nil, safeNotFoundError()
	}

	out := make(map[string]string, len(secret.Data))
	for k, v := range secret.Data {
		if v == nil {
			continue
		}
		if s, ok := v.(string); ok {
			out[k] = s
		} else {
			out[k] = fmt.Sprint(v)
		}
	}
	return out, nil
}

// StaticDevProvider is an in-memory CredentialProvider for local dev and unit tests.
type StaticDevProvider struct {
	mu      sync.RWMutex
	secrets map[string]map[string]string
}

// NewStaticDevProvider initializes an in-memory secret store keyed by `tenants/<tenant_id>/<secret_ref>`.
func NewStaticDevProvider(initial map[string]map[string]string) *StaticDevProvider {
	copied := make(map[string]map[string]string, len(initial))
	for k, v := range initial {
		inner := make(map[string]string, len(v))
		for ik, iv := range v {
			inner[ik] = iv
		}
		copied[k] = inner
	}
	return &StaticDevProvider{secrets: copied}
}

// String redacts all stored secret values.
func (p *StaticDevProvider) String() string {
	return "StaticDevProvider{secrets:[REDACTED]}"
}

// Set stores a secret under `tenants/<tenant_id>/<secret_ref>`.
func (p *StaticDevProvider) Set(tenantID, secretRef string, data map[string]string) error {
	path, err := BuildTenantSecretPath(tenantID, secretRef)
	if err != nil {
		return err
	}
	inner := make(map[string]string, len(data))
	for k, v := range data {
		inner[k] = v
	}
	p.mu.Lock()
	p.secrets[path] = inner
	p.mu.Unlock()
	return nil
}

// GetSecret retrieves a defensive copy of the secret for `tenants/<tenant_id>/<secret_ref>`.
func (p *StaticDevProvider) GetSecret(_ context.Context, tenantID, secretRef string) (map[string]string, error) {
	path, err := BuildTenantSecretPath(tenantID, secretRef)
	if err != nil {
		return nil, err
	}
	p.mu.RLock()
	entry, ok := p.secrets[path]
	p.mu.RUnlock()
	if !ok {
		return nil, safeNotFoundError()
	}
	out := make(map[string]string, len(entry))
	for k, v := range entry {
		out[k] = v
	}
	return out, nil
}
