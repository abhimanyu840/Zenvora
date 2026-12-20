package jsoningest

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/abhimanyu840/Zenvora/mapper"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	defaultProfileCacheTTL        = 30 * time.Second
	defaultProfileCacheMaxEntries = 4096
)

// ErrProfileNotFound indicates the requested profile or json_ingest_endpoint slug does not exist or is disabled.
var ErrProfileNotFound = errors.New("telemetry mapping profile not found")

// ProfileResolver resolves a tenant's mapping profile by endpoint slug, profile UUID, or profile name.
type ProfileResolver interface {
	ResolveProfile(ctx context.Context, tenantID, key string) (*mapper.CompiledProfile, error)
}

type cachedProfile struct {
	compiled    *mapper.CompiledProfile
	cachedUntil time.Time
}

// PostgresProfileResolver resolves and caches RLS-scoped Mapping Profiles from PostgreSQL.
type PostgresProfileResolver struct {
	pool *pgxpool.Pool
	ttl  time.Duration

	mu    sync.RWMutex
	cache map[string]cachedProfile
}

// NewPostgresProfileResolver constructs a Postgres-backed ProfileResolver.
func NewPostgresProfileResolver(pool *pgxpool.Pool) *PostgresProfileResolver {
	return &PostgresProfileResolver{
		pool:  pool,
		ttl:   defaultProfileCacheTTL,
		cache: make(map[string]cachedProfile),
	}
}

func (r *PostgresProfileResolver) ResolveProfile(ctx context.Context, tenantID, key string) (*mapper.CompiledProfile, error) {
	if r == nil || r.pool == nil {
		return nil, ErrProfileNotFound
	}

	cacheKey := tenantID + ":" + key
	now := time.Now()
	r.mu.RLock()
	if entry, ok := r.cache[cacheKey]; ok && now.Before(entry.cachedUntil) {
		r.mu.RUnlock()
		return entry.compiled, nil
	}
	r.mu.RUnlock()

	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, fmt.Errorf("begin profile lookup tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT set_config('app.tenant_id', $1, true)`, tenantID); err != nil {
		return nil, fmt.Errorf("set app.tenant_id: %w", err)
	}

	var (
		prof       mapper.Profile
		authRaw    []byte
		pageRaw    []byte
		rulesRaw   []byte
		budgetRaw  []byte
		epEnabled  bool
		hasProfile bool
	)

	// 1. Check json_ingest_endpoints by slug first.
	err = tx.QueryRow(ctx, `
		SELECT e.enabled, p.id::text, p.name, p.vendor_family,
		       p.auth_config, p.pagination_config, p.mapping_rules, p.label_budget, p.version
		FROM json_ingest_endpoints e
		LEFT JOIN telemetry_mapping_profiles p ON p.id = e.profile_id
		WHERE e.slug = $1
	`, key).Scan(
		&epEnabled, &prof.ID, &prof.Name, &prof.VendorFamily,
		&authRaw, &pageRaw, &rulesRaw, &budgetRaw, &prof.Version,
	)
	if err == nil {
		if !epEnabled || prof.ID == "" {
			return nil, ErrProfileNotFound
		}
		hasProfile = true
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return nil, fmt.Errorf("lookup json_ingest_endpoints: %w", err)
	}

	// 2. Fallback to direct profile UUID or name lookup.
	if !hasProfile {
		err = tx.QueryRow(ctx, `
			SELECT id::text, name, vendor_family,
			       auth_config, pagination_config, mapping_rules, label_budget, version
			FROM telemetry_mapping_profiles
			WHERE id::text = $1 OR name = $1
			LIMIT 1
		`, key).Scan(
			&prof.ID, &prof.Name, &prof.VendorFamily,
			&authRaw, &pageRaw, &rulesRaw, &budgetRaw, &prof.Version,
		)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, ErrProfileNotFound
			}
			return nil, fmt.Errorf("lookup telemetry_mapping_profiles: %w", err)
		}
	}

	_ = json.Unmarshal(authRaw, &prof.AuthConfig)
	_ = json.Unmarshal(pageRaw, &prof.PaginationConfig)
	if err := json.Unmarshal(rulesRaw, &prof.MappingRules); err != nil {
		return nil, fmt.Errorf("decode mapping_rules: %w", err)
	}
	_ = json.Unmarshal(budgetRaw, &prof.LabelBudget)

	compiled, err := mapper.CompileProfile(prof)
	if err != nil {
		return nil, fmt.Errorf("compile profile %q: %w", prof.Name, err)
	}

	r.mu.Lock()
	if len(r.cache) >= defaultProfileCacheMaxEntries {
		clear(r.cache)
	}
	r.cache[cacheKey] = cachedProfile{compiled: compiled, cachedUntil: now.Add(r.ttl)}
	r.mu.Unlock()

	return compiled, nil
}
