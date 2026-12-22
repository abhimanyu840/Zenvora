# Air-Gap Bundle & Supply-Chain Tooling

## Overview

Scripts for packaging, SBOM generation, and disconnected installation of Zenvora inside air-gapped Kubernetes/OpenShift clusters. Co-located non-code configuration and documentation files include `manifest.yaml` (`AirgapBundleManifest`, 10 OCI images + language caches), `gguf-models.yaml` (`AirgapModelCatalog` for vLLM/Ollama CPU fallback), and `backup-restore.md` (ClickHouse, PostgreSQL+pgvector, and SeaweedFS backup/restore runbook).

## Interface

- [`build-bundle.ps1`] — Windows PowerShell air-gap bundle builder.
  - Flags: `-DryRun` (validates manifest entries, copies Helm chart, generates SBOM & checksums; skips OCI save, `pip download`, `cargo vendor`), `-BuildZenvora` (forces rebuild of Zenvora OCI images even if present locally), `-OutputDir <path>` (default `"ai-workspace/scratch/airgap-bundle"`).
- [`build-bundle.sh`] — POSIX Bash equivalent of `build-bundle.ps1`.
  - Flags: `--dry-run`, `--build-zenvora`, `--output-dir <path>` (default `"ai-workspace/scratch/airgap-bundle"`).
- [`generate-sbom.py`] — Python 3.11+ stdlib-only CycloneDX 1.5 JSON SBOM generator (`build_sbom`, `parse_cargo_lock`, `parse_requirements_txt`, `parse_package_lock`, `parse_go_mod`).
  - CLI flags: `--repo-root <path>` (default: repo root), `--output <path>` (default: `sbom.cdx.json`), `--dry-run` (validates lockfiles and prints component count without writing).
- [`install-airgap.sh`] — Disconnected cluster installer script executed from inside an unpacked bundle.
  - Flags: `--namespace <ns>` (default `"zenvora"`), `--release <name>` (default `"zenvora"`), `--profile standard|lite|openshift` (default `"standard"`), `--registry <host>` (optional internal registry for retag/push and `global.imageRegistry`), `--timeout <dur>` (default `"25m"`).

## Invariants

- [`build-bundle.ps1`] / [`build-bundle.sh`] — Require `deploy/helm/zenvora/Chart.yaml` and all 4 static files (`manifest.yaml`, `gguf-models.yaml`, `install-airgap.sh`, `backup-restore.md`). Always stage all 10 expected OCI image tarballs (5 infra: Kafka `4.3.2`, ClickHouse `26.8.55-alpine`, pgvector `0.8.7-pg19-trixie`, Valkey `9.2.1-alpine`, SeaweedFS `4.56`; 5 Zenvora `0.1.0`: `gateway`, `storage-writer`, `collectors`, `api`, `ui`) and validate their presence in `manifest.yaml` during dry-run.
- [`build-bundle.ps1`] / [`build-bundle.sh`] — Exclude `checksums.sha256` from itself when computing sorted SHA-256 digests over every bundled artifact.
- [`generate-sbom.py:build_sbom`] — Emits valid CycloneDX `specVersion: "1.5"` JSON with `urn:uuid:` serial number, UTC timestamp, and deduplicated library components with `purl` identifiers (`pkg:cargo/`, `pkg:pypi/`, `pkg:npm/`, `pkg:golang/`). Note: scans `agent/Cargo.lock`, `api/requirements.txt`, `ui/package-lock.json`, and `gateway/go.mod` only (does not parse `proto/gen/go/go.mod`, `storage/go.mod`, `collectors/go.mod`, or `tests/go.mod` listed in `manifest.yaml`).
- [`install-airgap.sh`] — Verifies `sha256sum -c checksums.sha256` before loading any image or running Helm; accepts only `standard`, `lite`, or `openshift` profiles (exits 1 otherwise).

## Side Effects

- [`build-bundle.ps1`] / [`build-bundle.sh`] — **Deletes and recreates** `$OutputDir` (`Remove-Item -Recurse -Force` / `rm -rf`). Copies static files and Helm chart (or runs `helm package`), runs `generate-sbom.py`, and in full mode pulls/builds/saves 10 OCI tarballs (`podman`/`docker`), runs `python -m pip download` into `caches/python-wheels`, and runs `cargo vendor` into `caches/cargo-vendor`. Writes `checksums.sha256`.
- [`generate-sbom.py`] — Reads repository lockfiles; creates parent directories and writes JSON output to `--output` unless `--dry-run` is set.
- [`install-airgap.sh`] — Loads OCI `.tar` files via `podman`, `docker`, or `ctr -n k8s.io images import`; optionally tags and pushes images to `--registry`; runs `helm upgrade --install --create-namespace --wait` against the target cluster.

## Verification

Dry-run bundle build and SBOM check:

```powershell
powershell -ExecutionPolicy Bypass -File deploy\airgap\build-bundle.ps1 -DryRun
python deploy\airgap\generate-sbom.py --dry-run
```

Linux/Bash dry-run:

```bash
bash deploy/airgap/build-bundle.sh --dry-run
```

Repo-wide test suites: `powershell -ExecutionPolicy Bypass -File scripts\test-all.ps1` / `make test`.
