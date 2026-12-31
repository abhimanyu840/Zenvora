package main

// [HUMAN REVIEW]
// This CLI manages database role password rotation (`ALTER ROLE zenvora_app`,
// optional `ALTER ROLE zenvora_migrator`) and initial pilot admin API token
// minting (`["*"]` permissions). Changes require human security review before
// merge per AGENTS.md.

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"

	_ "github.com/ClickHouse/clickhouse-go/v2"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"github.com/abhimanyu840/Zenvora/storage"
	chmigrate "github.com/abhimanyu840/Zenvora/storage/clickhouse"
)

const (
	defaultPGMigrateDSN = "postgres://zenvora_migrator:dev_migrator_pw@127.0.0.1:5432/zenvora?sslmode=disable"
	defaultCHDSN        = "clickhouse://default:dev_ch_pw@127.0.0.1:9000/zenvora"

	devTenantID    = "00000000-0000-0000-0000-000000000001"
	devAdminRoleID = "00000000-0000-0000-0000-000000000002"
	devAPITokenID  = "00000000-0000-0000-0000-000000000003"
	devRawToken    = "hb_dev_token_local_only_00000001"
	devTokenPrefix = "hb_dev_t"

	envZenvoraEnv          = "ZENVORA_ENV"
	envAppDBPassword       = "ZENVORA_APP_DB_PASSWORD"
	envAppDBPasswordFile   = "ZENVORA_APP_DB_PASSWORD_FILE"
	envMigratorPassword    = "ZENVORA_MIGRATOR_DB_PASSWORD"
	envMigratorPasswordDir = "ZENVORA_MIGRATOR_DB_PASSWORD_FILE"
	envCHReplicated        = "ZENVORA_CH_REPLICATED"

	defaultCHCluster          = "zenvora_ha"
	defaultBootstrapTokenName = "hosted-pilot-admin"
	bootstrapTokenPrefixBytes = 4
	bootstrapTokenSecretBytes = 32
)

var (
	tenantSlugRegexp = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)

	forbiddenAppPasswords      = []string{"dev_app_pw"}
	forbiddenMigratorPasswords = []string{"dev_migrator_pw"}
)

type bootstrapOptions struct {
	tenantName string
	tenantSlug string
	tokenName  string
	tokenOut   string
}

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	if err := run(ctx, os.Args[1:]); err != nil {
		log.Fatalf("migrate failed: %v", err)
	}
}

func run(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: migrate <up|down|status|seed|bootstrap-hosted> [flags]")
	}

	var cmd string
	var flagArgs []string
	for _, a := range args {
		if cmd == "" && len(a) > 0 && a[0] != '-' {
			cmd = a
			continue
		}
		flagArgs = append(flagArgs, a)
	}
	if cmd == "" {
		return errors.New("missing subcommand: expected one of up, down, status, seed, bootstrap-hosted")
	}

	fsFlags := flag.NewFlagSet(cmd, flag.ContinueOnError)
	target := fsFlags.String("target", "all", "migration target: all, clickhouse, or postgres")
	chReplicated := fsFlags.Bool("ch-replicated", strings.EqualFold(strings.TrimSpace(os.Getenv(envCHReplicated)), "true"), "rewrite ClickHouse 00001..00004 migrations to Replicated*MergeTree + ON CLUSTER (opt-in HA)")
	chCluster := fsFlags.String("ch-cluster", defaultCHCluster, "ClickHouse cluster name used when --ch-replicated is enabled")
	allowDevSeed := fsFlags.Bool("allow-dev-seed", false, "explicitly allow inserting hardcoded dev seed credentials outside dev/local")
	tenantName := fsFlags.String("tenant-name", "", "pilot tenant display name (required for bootstrap-hosted)")
	tenantSlug := fsFlags.String("tenant-slug", "", "pilot tenant slug matching ^[a-z0-9][a-z0-9-]{0,62}$ (required for bootstrap-hosted)")
	tokenName := fsFlags.String("token-name", defaultBootstrapTokenName, "pilot admin API token name (for bootstrap-hosted)")
	tokenOut := fsFlags.String("token-out", "", "path to write initial pilot admin token once with mode 0600 (required for bootstrap-hosted)")
	if err := fsFlags.Parse(flagArgs); err != nil {
		return err
	}

	switch *target {
	case "all", "clickhouse", "postgres":
	default:
		return fmt.Errorf("invalid --target %q: must be all, clickhouse, or postgres", *target)
	}

	pgDSN := envOrDefault("ZENVORA_PG_MIGRATE_DSN", defaultPGMigrateDSN)
	chDSN := envOrDefault("ZENVORA_CH_DSN", defaultCHDSN)

	switch cmd {
	case "up", "down", "status":
		if *target == "all" || *target == "clickhouse" {
			var chFS fs.FS = storage.ClickHouseMigrations
			if *chReplicated {
				var err error
				chFS, err = chmigrate.WrapReplicatedFS(storage.ClickHouseMigrations, "clickhouse/migrations", *chCluster)
				if err != nil {
					return fmt.Errorf("clickhouse replicated wrapper: %w", err)
				}
			}
			if err := runGoose(ctx, "clickhouse", chDSN, chFS, "clickhouse/migrations", cmd); err != nil {
				return fmt.Errorf("clickhouse %s: %w", cmd, err)
			}
		}
		if *target == "all" || *target == "postgres" {
			if err := runGoose(ctx, "postgres", pgDSN, storage.PostgresMigrations, "postgres/migrations", cmd); err != nil {
				return fmt.Errorf("postgres %s: %w", cmd, err)
			}
		}
		return nil
	case "seed":
		if err := checkSeedAllowed(*allowDevSeed); err != nil {
			return err
		}
		if *target != "all" && *target != "postgres" {
			log.Printf("seed: skipping target %s (seed applies to postgres only)", *target)
			return nil
		}
		return seedPostgres(ctx, pgDSN)
	case "bootstrap-hosted":
		opts, err := validateBootstrapOptions(bootstrapOptions{
			tenantName: *tenantName,
			tenantSlug: *tenantSlug,
			tokenName:  *tokenName,
			tokenOut:   *tokenOut,
		})
		if err != nil {
			return err
		}
		appPassword, err := readRequiredSecret(envAppDBPassword, envAppDBPasswordFile, forbiddenAppPasswords)
		if err != nil {
			return err
		}
		migratorPassword, hasMigratorPassword, err := readOptionalSecret(envMigratorPassword, envMigratorPasswordDir, forbiddenMigratorPasswords)
		if err != nil {
			return err
		}
		if *target != "all" && *target != "postgres" {
			log.Printf("bootstrap-hosted: skipping target %s (bootstrap applies to postgres only)", *target)
			return nil
		}
		return bootstrapHostedPostgres(ctx, pgDSN, opts, appPassword, migratorPassword, hasMigratorPassword)
	default:
		return fmt.Errorf("unknown subcommand %q: expected up, down, status, seed, or bootstrap-hosted", cmd)
	}
}

// checkSeedAllowed fails closed unless ZENVORA_ENV is explicitly "dev" or "local",
// or the operator passes --allow-dev-seed.
func checkSeedAllowed(allowDevSeed bool) error {
	if allowDevSeed {
		return nil
	}
	envVal := strings.ToLower(strings.TrimSpace(os.Getenv(envZenvoraEnv)))
	if envVal == "dev" || envVal == "local" {
		return nil
	}
	return fmt.Errorf("refusing to run seed: %s=%q is not dev or local (set %s=dev|local or pass --allow-dev-seed)", envZenvoraEnv, envVal, envZenvoraEnv)
}

func validateBootstrapOptions(opts bootstrapOptions) (bootstrapOptions, error) {
	opts.tenantName = strings.TrimSpace(opts.tenantName)
	opts.tenantSlug = strings.TrimSpace(opts.tenantSlug)
	opts.tokenName = strings.TrimSpace(opts.tokenName)
	opts.tokenOut = strings.TrimSpace(opts.tokenOut)

	if opts.tenantName == "" {
		return bootstrapOptions{}, errors.New("bootstrap-hosted requires --tenant-name")
	}
	if opts.tenantSlug == "" {
		return bootstrapOptions{}, errors.New("bootstrap-hosted requires --tenant-slug")
	}
	if !tenantSlugRegexp.MatchString(opts.tenantSlug) {
		return bootstrapOptions{}, fmt.Errorf("invalid --tenant-slug %q: must match %s", opts.tenantSlug, tenantSlugRegexp.String())
	}
	if opts.tokenName == "" {
		return bootstrapOptions{}, errors.New("bootstrap-hosted requires non-empty --token-name")
	}
	if opts.tokenOut == "" {
		return bootstrapOptions{}, errors.New("bootstrap-hosted requires --token-out")
	}
	return opts, nil
}

func validateSecret(envKey, val string, forbidden []string) (string, error) {
	if strings.TrimSpace(val) == "" {
		return "", fmt.Errorf("%s must not be empty or whitespace", envKey)
	}
	for _, r := range val {
		if r < 0x20 || r == 0x7f {
			return "", fmt.Errorf("%s contains disallowed control character", envKey)
		}
	}
	for _, bad := range forbidden {
		if val == bad {
			return "", fmt.Errorf("%s must not use forbidden default value", envKey)
		}
	}
	return val, nil
}

func readRequiredSecret(envKey, fileKey string, forbidden []string) (string, error) {
	raw, ok := os.LookupEnv(envKey)
	if !ok || raw == "" {
		filePath := strings.TrimSpace(os.Getenv(fileKey))
		if filePath == "" {
			return "", fmt.Errorf("%s (or %s) is required", envKey, fileKey)
		}
		data, err := os.ReadFile(filePath)
		if err != nil {
			return "", fmt.Errorf("read %s: %w", fileKey, err)
		}
		raw = strings.TrimRight(string(data), "\r\n")
	}
	return validateSecret(envKey, raw, forbidden)
}

func readOptionalSecret(envKey, fileKey string, forbidden []string) (string, bool, error) {
	raw, ok := os.LookupEnv(envKey)
	if !ok || raw == "" {
		filePath := strings.TrimSpace(os.Getenv(fileKey))
		if filePath == "" {
			return "", false, nil
		}
		data, err := os.ReadFile(filePath)
		if err != nil {
			return "", false, fmt.Errorf("read %s: %w", fileKey, err)
		}
		raw = strings.TrimRight(string(data), "\r\n")
	}
	val, err := validateSecret(envKey, raw, forbidden)
	if err != nil {
		return "", false, err
	}
	return val, true, nil
}

// quoteSQLLiteral safely quotes a value for PostgreSQL DDL statements such as
// ALTER ROLE that do not accept $1 bind parameters. Rejects ASCII control chars.
func quoteSQLLiteral(s string) (string, error) {
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			return "", errors.New("SQL literal contains disallowed control character")
		}
	}
	return "'" + strings.ReplaceAll(s, "'", "''") + "'", nil
}

// generateBootstrapToken returns a random prefix (`zv_<8-hex>`), full bearer
// token (`<prefix>_<base64url-32-bytes>`), and lowercase hex SHA-256 hash.
// Mirrors the random-prefix convention in api/app/routers/enterprise.py:805-806.
func generateBootstrapToken() (rawToken, prefix, hashHex string, err error) {
	var prefixBuf [bootstrapTokenPrefixBytes]byte
	if _, err := rand.Read(prefixBuf[:]); err != nil {
		return "", "", "", fmt.Errorf("generate token prefix: %w", err)
	}
	var secretBuf [bootstrapTokenSecretBytes]byte
	if _, err := rand.Read(secretBuf[:]); err != nil {
		return "", "", "", fmt.Errorf("generate token secret: %w", err)
	}
	prefix = "zv_" + hex.EncodeToString(prefixBuf[:])
	secret := base64.RawURLEncoding.EncodeToString(secretBuf[:])
	rawToken = prefix + "_" + secret
	sum := sha256.Sum256([]byte(rawToken))
	hashHex = hex.EncodeToString(sum[:])
	return rawToken, prefix, hashHex, nil
}

func writeTokenFile(path, token string) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".zv-token-*")
	if err != nil {
		return fmt.Errorf("create temp token file: %w", err)
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("chmod token file: %w", err)
	}
	if _, err := tmp.WriteString(token + "\n"); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("write token file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close token file: %w", err)
	}
	if err := os.Rename(tmpName, path); err != nil {
		return fmt.Errorf("rename token file: %w", err)
	}
	cleanup = false
	return nil
}

func runGoose(ctx context.Context, dialect, dsn string, fsys fs.FS, dir, cmd string) error {
	driver := dialect
	if dialect == "postgres" {
		driver = "pgx"
	}

	db, err := openWithRetry(ctx, driver, dsn, dialect)
	if err != nil {
		return err
	}
	defer db.Close()

	goose.SetBaseFS(fsys)
	if dialect == "clickhouse" {
		if err := goose.SetDialect("clickhouse"); err != nil {
			return err
		}
	} else {
		if err := goose.SetDialect("postgres"); err != nil {
			return err
		}
	}

	switch cmd {
	case "up":
		return goose.UpContext(ctx, db, dir)
	case "down":
		return goose.DownContext(ctx, db, dir)
	case "status":
		return goose.StatusContext(ctx, db, dir)
	default:
		return fmt.Errorf("unsupported goose command %q", cmd)
	}
}

func seedPostgres(ctx context.Context, pgDSN string) error {
	db, err := openWithRetry(ctx, "pgx", pgDSN, "postgres")
	if err != nil {
		return err
	}
	defer db.Close()

	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin seed tx: %w", err)
	}
	defer func() {
		_ = tx.Rollback()
	}()

	if _, err := tx.ExecContext(
		ctx,
		`INSERT INTO tenants (id, name, slug) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`,
		devTenantID, "Default Dev Tenant", "dev-default",
	); err != nil {
		return fmt.Errorf("seed dev tenant: %w", err)
	}

	if _, err := tx.ExecContext(
		ctx,
		`INSERT INTO roles (id, tenant_id, name, permissions) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (id) DO NOTHING`,
		devAdminRoleID, devTenantID, "admin", `["*"]`,
	); err != nil {
		return fmt.Errorf("seed dev admin role: %w", err)
	}

	sum := sha256.Sum256([]byte(devRawToken))
	tokenHash := hex.EncodeToString(sum[:])

	if _, err := tx.ExecContext(
		ctx,
		`INSERT INTO api_tokens (id, tenant_id, role_id, name, token_hash, token_prefix) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING`,
		devAPITokenID, devTenantID, devAdminRoleID, "dev-local-token", tokenHash, devTokenPrefix,
	); err != nil {
		return fmt.Errorf("seed dev api token: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit seed tx: %w", err)
	}

	log.Printf("seed: idempotent dev tenant (%s), admin role (%s), and api token (%s) ensured", devTenantID, devAdminRoleID, devAPITokenID)
	return nil
}

func bootstrapHostedPostgres(
	ctx context.Context,
	pgDSN string,
	opts bootstrapOptions,
	appPassword string,
	migratorPassword string,
	hasMigratorPassword bool,
) error {
	quotedAppPW, err := quoteSQLLiteral(appPassword)
	if err != nil {
		return fmt.Errorf("quote app db password: %w", err)
	}
	var quotedMigratorPW string
	if hasMigratorPassword {
		quotedMigratorPW, err = quoteSQLLiteral(migratorPassword)
		if err != nil {
			return fmt.Errorf("quote migrator db password: %w", err)
		}
	}

	db, err := openWithRetry(ctx, "pgx", pgDSN, "postgres")
	if err != nil {
		return err
	}
	defer db.Close()

	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin bootstrap-hosted tx: %w", err)
	}
	defer func() {
		_ = tx.Rollback()
	}()

	// Safe DDL quoting: PostgreSQL ALTER ROLE does not support bind parameters.
	if _, err := tx.ExecContext(
		ctx,
		"ALTER ROLE zenvora_app WITH LOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD "+quotedAppPW,
	); err != nil {
		return fmt.Errorf("rotate zenvora_app role password: %w", err)
	}
	if hasMigratorPassword {
		if _, err := tx.ExecContext(
			ctx,
			"ALTER ROLE zenvora_migrator WITH PASSWORD "+quotedMigratorPW,
		); err != nil {
			return fmt.Errorf("rotate zenvora_migrator role password: %w", err)
		}
	}

	var tenantID string
	if err := tx.QueryRowContext(
		ctx,
		`INSERT INTO tenants (name, slug) VALUES ($1, $2) ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, updated_at = now() RETURNING id`,
		opts.tenantName, opts.tenantSlug,
	).Scan(&tenantID); err != nil {
		return fmt.Errorf("upsert pilot tenant: %w", err)
	}

	var roleID string
	if err := tx.QueryRowContext(
		ctx,
		`INSERT INTO roles (tenant_id, name, permissions) VALUES ($1, 'admin', '["*"]'::jsonb) ON CONFLICT (tenant_id, name) DO UPDATE SET permissions = '["*"]'::jsonb RETURNING id`,
		tenantID,
	).Scan(&roleID); err != nil {
		return fmt.Errorf("upsert pilot admin role: %w", err)
	}

	var existingTokenID string
	err = tx.QueryRowContext(
		ctx,
		`SELECT id FROM api_tokens WHERE tenant_id = $1 AND name = $2 AND (expires_at IS NULL OR expires_at > now()) LIMIT 1`,
		tenantID, opts.tokenName,
	).Scan(&existingTokenID)
	if err == nil {
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit bootstrap-hosted tx: %w", err)
		}
		log.Printf("bootstrap-hosted: tenant (%s) and admin role (%s) ensured; token %q already exists; leaving unchanged", tenantID, roleID, opts.tokenName)
		return nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("check existing pilot api token: %w", err)
	}

	rawToken, tokenPrefix, tokenHash, err := generateBootstrapToken()
	if err != nil {
		return err
	}

	if _, err := tx.ExecContext(
		ctx,
		`INSERT INTO api_tokens (tenant_id, role_id, name, token_hash, token_prefix) VALUES ($1, $2, $3, $4, $5)`,
		tenantID, roleID, opts.tokenName, tokenHash, tokenPrefix,
	); err != nil {
		return fmt.Errorf("insert pilot api token: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit bootstrap-hosted tx: %w", err)
	}

	if err := writeTokenFile(opts.tokenOut, rawToken); err != nil {
		return err
	}

	log.Printf("bootstrap-hosted: tenant (%s), admin role (%s), and token %q ensured; plaintext written to %s", tenantID, roleID, opts.tokenName, opts.tokenOut)
	return nil
}

func openWithRetry(ctx context.Context, driver, dsn, name string) (*sql.DB, error) {
	db, err := sql.Open(driver, dsn)
	if err != nil {
		return nil, fmt.Errorf("open %s: %w", name, err)
	}

	const maxAttempts = 15
	backoff := 500 * time.Millisecond
	var lastErr error

	for attempt := 1; attempt <= maxAttempts; attempt++ {
		pingCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		lastErr = db.PingContext(pingCtx)
		cancel()
		if lastErr == nil {
			return db, nil
		}

		if attempt == maxAttempts {
			break
		}

		log.Printf("waiting for %s (%d/%d): %v", name, attempt, maxAttempts, lastErr)
		select {
		case <-ctx.Done():
			_ = db.Close()
			return nil, ctx.Err()
		case <-time.After(backoff):
		}
		if backoff < 3*time.Second {
			backoff *= 2
			if backoff > 3*time.Second {
				backoff = 3 * time.Second
			}
		}
	}

	_ = db.Close()
	return nil, fmt.Errorf("ping %s after %d attempts: %w", name, maxAttempts, lastErr)
}

func envOrDefault(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
