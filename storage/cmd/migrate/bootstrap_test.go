package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
)

func TestSeedFailClosed(t *testing.T) {
	ctx := context.Background()

	denied := []string{"", "hosted", "prod", "staging", "production"}
	for _, envVal := range denied {
		t.Run("denied_env_"+envVal, func(t *testing.T) {
			t.Setenv(envZenvoraEnv, envVal)
			err := run(ctx, []string{"seed"})
			if err == nil {
				t.Fatalf("expected seed to fail closed for %s=%q", envZenvoraEnv, envVal)
			}
			if !strings.Contains(err.Error(), "refusing to run seed") {
				t.Fatalf("unexpected error: %v", err)
			}
		})
	}

	allowed := []string{"dev", "local", "DEV", " local "}
	for _, envVal := range allowed {
		t.Run("allowed_env_"+strings.TrimSpace(envVal), func(t *testing.T) {
			t.Setenv(envZenvoraEnv, envVal)
			if err := checkSeedAllowed(false); err != nil {
				t.Fatalf("expected checkSeedAllowed(false) to allow %s=%q, got %v", envZenvoraEnv, envVal, err)
			}
			// --target clickhouse exits cleanly after passing the guard without DB connection.
			if err := run(ctx, []string{"seed", "--target", "clickhouse"}); err != nil {
				t.Fatalf("expected seed --target clickhouse to pass guard for %q, got %v", envVal, err)
			}
		})
	}

	t.Run("allowed_flag_override", func(t *testing.T) {
		t.Setenv(envZenvoraEnv, "hosted")
		if err := checkSeedAllowed(true); err != nil {
			t.Fatalf("expected --allow-dev-seed to pass guard, got %v", err)
		}
		if err := run(ctx, []string{"seed", "--allow-dev-seed", "--target", "clickhouse"}); err != nil {
			t.Fatalf("expected seed --allow-dev-seed --target clickhouse to succeed, got %v", err)
		}
	})
}

func TestBootstrapPasswordValidation(t *testing.T) {
	t.Run("empty_missing", func(t *testing.T) {
		t.Setenv(envAppDBPassword, "")
		t.Setenv(envAppDBPasswordFile, "")
		if _, err := readRequiredSecret(envAppDBPassword, envAppDBPasswordFile, forbiddenAppPasswords); err == nil {
			t.Fatal("expected error for missing password")
		}
	})

	t.Run("whitespace_only", func(t *testing.T) {
		t.Setenv(envAppDBPassword, "   ")
		t.Setenv(envAppDBPasswordFile, "")
		if _, err := readRequiredSecret(envAppDBPassword, envAppDBPasswordFile, forbiddenAppPasswords); err == nil {
			t.Fatal("expected error for whitespace-only password")
		}
	})

	t.Run("forbidden_dev_app_pw", func(t *testing.T) {
		t.Setenv(envAppDBPassword, "dev_app_pw")
		t.Setenv(envAppDBPasswordFile, "")
		if _, err := readRequiredSecret(envAppDBPassword, envAppDBPasswordFile, forbiddenAppPasswords); err == nil {
			t.Fatal("expected error for dev_app_pw")
		}
	})

	controlChars := []string{"abc\ndef", "abc\rdef", "abc\x7fdef"}
	for _, bad := range controlChars {
		t.Run("control_char", func(t *testing.T) {
			t.Setenv(envAppDBPassword, bad)
			t.Setenv(envAppDBPasswordFile, "")
			if _, err := readRequiredSecret(envAppDBPassword, envAppDBPasswordFile, forbiddenAppPasswords); err == nil {
				t.Fatalf("expected error for password containing control character %q", bad)
			}
		})
	}

	t.Run("control_char_nul", func(t *testing.T) {
		if _, err := validateSecret(envAppDBPassword, "abc\x00def", forbiddenAppPasswords); err == nil {
			t.Fatal("expected error for password containing NUL character")
		}
		dir := t.TempDir()
		pwFile := filepath.Join(dir, "app_pw_nul")
		if err := os.WriteFile(pwFile, []byte("abc\x00def\n"), 0o600); err != nil {
			t.Fatalf("write pw file: %v", err)
		}
		t.Setenv(envAppDBPassword, "")
		t.Setenv(envAppDBPasswordFile, pwFile)
		if _, err := readRequiredSecret(envAppDBPassword, envAppDBPasswordFile, forbiddenAppPasswords); err == nil {
			t.Fatal("expected error for password file containing NUL character")
		}
	})

	t.Run("file_fallback_trims_trailing_newline", func(t *testing.T) {
		dir := t.TempDir()
		pwFile := filepath.Join(dir, "app_pw")
		if err := os.WriteFile(pwFile, []byte("S3cure!Pass'Word\n"), 0o600); err != nil {
			t.Fatalf("write pw file: %v", err)
		}
		t.Setenv(envAppDBPassword, "")
		t.Setenv(envAppDBPasswordFile, pwFile)
		got, err := readRequiredSecret(envAppDBPassword, envAppDBPasswordFile, forbiddenAppPasswords)
		if err != nil {
			t.Fatalf("unexpected error reading secret file: %v", err)
		}
		if got != "S3cure!Pass'Word" {
			t.Fatalf("got %q, want %q", got, "S3cure!Pass'Word")
		}
	})
}

func TestQuoteSQLLiteral(t *testing.T) {
	got, err := quoteSQLLiteral("p'a''ss")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	want := "'p''a''''ss'"
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}

	for _, bad := range []string{"a\x00b", "a\nb", "a\rb", "a\tb", "a\x1fb", "a\x7fb"} {
		if _, err := quoteSQLLiteral(bad); err == nil {
			t.Fatalf("expected error for control char in %q", bad)
		}
	}
}

func TestGenerateBootstrapTokenAndWriteFile(t *testing.T) {
	prefixRE := regexp.MustCompile(`^zv_[0-9a-f]{8}$`)

	raw1, prefix1, hash1, err := generateBootstrapToken()
	if err != nil {
		t.Fatalf("generateBootstrapToken #1: %v", err)
	}
	raw2, prefix2, _, err := generateBootstrapToken()
	if err != nil {
		t.Fatalf("generateBootstrapToken #2: %v", err)
	}

	if !prefixRE.MatchString(prefix1) {
		t.Fatalf("prefix1 %q does not match %s", prefix1, prefixRE.String())
	}
	if !strings.HasPrefix(raw1, prefix1+"_") {
		t.Fatalf("rawToken %q does not start with %q", raw1, prefix1+"_")
	}
	if raw1 == raw2 || prefix1 == prefix2 {
		t.Fatal("expected distinct random tokens and prefixes")
	}

	sum := sha256.Sum256([]byte(raw1))
	wantHash := hex.EncodeToString(sum[:])
	if hash1 != wantHash {
		t.Fatalf("hash mismatch: got %q, want %q", hash1, wantHash)
	}

	outPath := filepath.Join(t.TempDir(), "pilot.token")
	if err := writeTokenFile(outPath, raw1); err != nil {
		t.Fatalf("writeTokenFile: %v", err)
	}

	content, err := os.ReadFile(outPath)
	if err != nil {
		t.Fatalf("read token file: %v", err)
	}
	if strings.TrimSpace(string(content)) != raw1 {
		t.Fatalf("token file content mismatch")
	}

	if runtime.GOOS == "windows" {
		t.Log("skipping POSIX 0600 mode assertion on windows")
		return
	}
	info, err := os.Stat(outPath)
	if err != nil {
		t.Fatalf("stat token file: %v", err)
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Fatalf("expected file mode 0600, got %04o", mode)
	}
}

func TestBootstrapCLIFlagValidation(t *testing.T) {
	ctx := context.Background()
	tokenOut := filepath.Join(t.TempDir(), "tok")
	t.Setenv(envAppDBPassword, "StrongPilotPassword!123")
	t.Setenv(envAppDBPasswordFile, "")

	cases := []struct {
		name string
		args []string
	}{
		{
			name: "missing_tenant_name",
			args: []string{"bootstrap-hosted", "--tenant-slug", "pilot-co", "--token-out", tokenOut},
		},
		{
			name: "missing_tenant_slug",
			args: []string{"bootstrap-hosted", "--tenant-name", "Pilot Co", "--token-out", tokenOut},
		},
		{
			name: "invalid_tenant_slug_uppercase",
			args: []string{"bootstrap-hosted", "--tenant-name", "Pilot Co", "--tenant-slug", "Pilot_Co", "--token-out", tokenOut},
		},
		{
			name: "invalid_tenant_slug_leading_dash",
			args: []string{"bootstrap-hosted", "--tenant-name", "Pilot Co", "--tenant-slug", "-pilot", "--token-out", tokenOut},
		},
		{
			name: "missing_token_out",
			args: []string{"bootstrap-hosted", "--tenant-name", "Pilot Co", "--tenant-slug", "pilot-co"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if err := run(ctx, tc.args); err == nil {
				t.Fatalf("expected validation error for %s", tc.name)
			}
		})
	}
}
