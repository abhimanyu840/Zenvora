package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	_ "github.com/ClickHouse/clickhouse-go/v2"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"github.com/abhimanyu840/Zenvora/storage"
)

const (
	defaultPGMigrateDSN = "postgres://zenvora_migrator:dev_migrator_pw@127.0.0.1:5432/zenvora?sslmode=disable"
	defaultCHDSN        = "clickhouse://default:dev_ch_pw@127.0.0.1:9000/zenvora"

	devTenantID    = "00000000-0000-0000-0000-000000000001"
	devAdminRoleID = "00000000-0000-0000-0000-000000000002"
	devAPITokenID  = "00000000-0000-0000-0000-000000000003"
	devRawToken    = "hb_dev_token_local_only_00000001"
	devTokenPrefix = "hb_dev_t"
)

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	if err := run(ctx, os.Args[1:]); err != nil {
		log.Fatalf("migrate failed: %v", err)
	}
}

func run(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: migrate <up|down|status|seed> [--target all|clickhouse|postgres]")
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
		return errors.New("missing subcommand: expected one of up, down, status, seed")
	}

	fsFlags := flag.NewFlagSet(cmd, flag.ContinueOnError)
	target := fsFlags.String("target", "all", "migration target: all, clickhouse, or postgres")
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
			if err := runGoose(ctx, "clickhouse", chDSN, storage.ClickHouseMigrations, "clickhouse/migrations", cmd); err != nil {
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
		if *target != "all" && *target != "postgres" {
			log.Printf("seed: skipping target %s (seed applies to postgres only)", *target)
			return nil
		}
		return seedPostgres(ctx, pgDSN)
	default:
		return fmt.Errorf("unknown subcommand %q: expected up, down, status, or seed", cmd)
	}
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
