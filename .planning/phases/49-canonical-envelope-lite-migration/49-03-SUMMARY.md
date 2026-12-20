---
phase: 49-canonical-envelope-lite-migration
plan: 03
subsystem: ci
tags: [ci, github-actions, jsonschema, contract-conformance, pytest]
requires:
  - phase: 48
    provides: "contracts/v1/*.v1.schema.json and tests/contracts/test_phase48_conformance.py"
provides:
  - "Phase 48/49 JSON Schema & contract conformance gate in `.github/workflows/ci.yml` `python` job"
affects:
  - ".github/workflows/ci.yml"
tech-stack:
  added: []
  patterns:
    - "Explicitly install test-only contract validation dependencies (`jsonschema`, `referencing`, `PyYAML`) in CI `python` job without mutating `api/requirements.txt`"
key-files:
  created: []
  modified:
    - .github/workflows/ci.yml
decisions:
  - "Installed `jsonschema`, `referencing`, and `PyYAML` on the CI `pip install` line rather than modifying `api/requirements.txt`, matching 49-03-PLAN.md and avoiding extra runtime dependencies."
metrics:
  tasks: 1
  files: 1
  completed_date: "2026-12-15"
status: complete
actuals:
  tasks: 1
  commits: 0
  plan_head_before: "ad2a0f71b74470ecef59950d228b67ee1bd5d10f"
  plan_head_after: "ad2a0f71b74470ecef59950d228b67ee1bd5d10f"
---

# Phase 49 Plan 03: CI Contract Conformance Gate Summary

**Wired `tests/contracts/test_phase48_conformance.py` and its three missing test dependencies (`jsonschema`, `referencing`, `PyYAML`) into the `python` job of `.github/workflows/ci.yml`.**

## Changes Made

- **`.github/workflows/ci.yml:196`**: Changed `pip install ruff pytest` to `pip install ruff pytest jsonschema referencing PyYAML` (verified absent from `api/requirements.txt`, lines 1-12).
- **`.github/workflows/ci.yml:201`**: Appended `PYTHONPATH=.:api pytest tests/contracts/test_phase48_conformance.py` immediately after the `test_rbac_matrix_api.py` check in the `python` job.
- No other CI jobs (`proto`, `go`, `storage-integration`, `rust`, `ui`, `helm-and-airgap`, `dependency-audit`) were modified. Pre-existing dirty working-tree changes in `.github/workflows/ci.yml` (`hummingbird` -> `zenvora` renames and the `test_rbac_matrix_api.py` line) were left untouched.

## Verification

Command executed:
```powershell
python -c "import pathlib, yaml; p = pathlib.Path('.github/workflows/ci.yml'); t = p.read_text(encoding='utf-8'); doc = yaml.safe_load(t); assert 'jsonschema referencing PyYAML' in t, 'missing contract test deps'; assert 'tests/contracts/test_phase48_conformance.py' in t, 'missing conformance pytest command'; print('OK: ci.yml valid YAML and conformance gate wired; jobs =', list(doc['jobs'].keys()))"; $env:PYTHONPATH='.:api'; python -m pytest tests\contracts\test_phase48_conformance.py -v
```

Result (exit code `0`):
- `OK: ci.yml valid YAML and conformance gate wired; jobs = ['proto', 'go', 'storage-integration', 'rust', 'python', 'ui', 'helm-and-airgap', 'dependency-audit']`
- `55 passed in 0.96s`

## Deviations from Plan

None - plan executed exactly as written. Git commit was intentionally skipped per caller instruction (`Do NOT run git commit, git checkout, git reset, or touch/revert/stage any unrelated dirty files`).

## Self-Check: PASSED

- `.github/workflows/ci.yml` modified at lines 196 and 201: VERIFIED
- YAML syntax valid (`yaml.safe_load`): VERIFIED
- `tests/contracts/test_phase48_conformance.py` executed (`55 passed in 0.96s`): VERIFIED
- Commits created: 0 (explicitly prohibited by dispatch constraints)
