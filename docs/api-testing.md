# Zenvora API Testing Guide

## Overview

The Zenvora API E2E suite validates both the FastAPI control plane (`:8000` / `:18000`) and the Go ingestion gateway (`:4318` / `:9443` / `:4317`):

- **Endpoint Inventory:** [endpoints.md](../tests/api/inventory/endpoints.md) (69 FastAPI + 12 Gateway operations)
- **Findings Log:** [FINDINGS.md](../tests/api/FINDINGS.md)
- **Postman Collection & Newman:** [tests/api/postman/README.md](../tests/api/postman/README.md)
- **Pytest E2E, Isolation, RBAC, Security & Contract:** `tests/api/pytest/`
- **k6 Load & Resilience:** `tests/api/load/k6_api_load.js`

## Running Locally (One Command)

- **Windows:** `powershell -ExecutionPolicy Bypass -File scripts\verify-api-e2e.ps1`
- **Linux / macOS / CI:** `make api-e2e` (or `make api-e2e-quick` for smoke)

## RBAC Role Matrix (`api/app/rbac.py`)

| Role | Read Telemetry / Topology / Alerts | Write Alerts / Incidents / Sync / Profiles | Audit Logs | SSO / Admin |
|---|---|---|---|---|
| `viewer` | Allow | Deny (403) | Deny (403) | Deny (403) |
| `operator` | Allow | Allow | Deny (403) | Deny (403) |
| `auditor` | Allow | Deny (403) | Allow | Deny (403) |
| `admin` | Allow | Allow | Allow | Allow |
