# Phase 44 Context — Storage Module Phase S1 (Auth Runner, Pipeline Engine & Signed Pack Loader)

**Spec:** [04-storage-module.md](../../../ai-workspace/prompts/specs/04-storage-module.md) (`ST-10..ST-15`)  
**ADR:** [ADR-002-storage-module-architecture.md](../../../docs/adr/ADR-002-storage-module-architecture.md)  
**Profile Spec:** [storage-profile-spec.md](../../../docs/storage-profile-spec.md)  
**Baseline:** `ad2a0f7` (with uncommitted Phase 42 & Phase 43 artifacts; Phase 44 does **not** touch Phase 42 files, Phase 43 docs/migrations, `api/`, `gateway/`, or `ui/`).

## Locked Decisions
1. **Zero new Go dependencies:** Reuse stdlib `crypto/ed25519`, `crypto/tls`, `net/http/cookiejar`, `encoding/json`, `sync`, `time`, plus existing `collectors/go.mod` deps (`github.com/tidwall/gjson`, `github.com/hashicorp/vault/api`, `golang.org/x/time`, `mapper`).
2. **Keep `mapper/profile.go` backwards-compatible:** New storage profile structs (`hummingbird/storage-profile/v1`) live in `collectors/internal/storageprofile/`.
3. **Security gates (`[HUMAN REVIEW]`):**
   - `44-01`: `restapi/auth.go` & `restapi/ssrf.go` (`client_cert` mTLS, lockout protection, credential redaction, SSRF pinning preserved).
   - `44-02`: `storageprofile/loader.go` (Ed25519 signature verification; unsigned/tampered packs rejected unless explicit dev mode).
4. **Scope fence:** No vendor-specific Go services (`ST-16..ST-19` belong in Phase S2), no live Postgres apply of `00019_storage_module_s0.sql`, no Storage UI MFEs (`ST-30..ST-36`). `ST-14` runtime enrollment token flow & signed auto-updater are deferred to a follow-up packaging phase (S1 ships the bounded `DiskBuffer`, hardened systemd unit, and offline install/enrollment README).
5. **Windows PowerShell 5.1:** All `<automated>` commands use `go -C collectors ...` and `;` (never `&&`/`||`). Note: `go test -race` runs on Linux CI (Windows CGO may be absent).
