# Deploy

## Overview

Houses Zenvora's deployment packaging, air-gap offline bundle builder, Helm chart, Compose stack, systemd units, monitoring assets, and local dev TLS certificate directory. This directory is a grouping root; only the air-gap bundle tooling contract is documented below.

## Subdirectories & Boundaries

- [`./airgap/README.md`](./airgap/README.md) — Air-gap bundle builders (`build-bundle.ps1`, `build-bundle.sh`), CycloneDX 1.5 SBOM generator (`generate-sbom.py`), disconnected installer (`install-airgap.sh`), and co-located manifests/runbook (`manifest.yaml`, `gguf-models.yaml`, `backup-restore.md`).

Other deployment assets reside in sibling subdirectories outside this contract index (`compose/`, `helm/`, `agent/`, `monitoring/`, `storage-collector/`, and local dev `certs/`). Never commit or export private keys from `certs/`.
