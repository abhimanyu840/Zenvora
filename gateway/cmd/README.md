# gateway/cmd

## Overview

Executable entrypoints for the Zenvora ingestion gateway Go module, containing the main multi-profile gateway server binary and a developer PKI generator CLI.

## Subdirectories & Boundaries

- [gateway](./gateway/README.md) — Main ingestion gateway daemon (`package main`) configuring agent mTLS gRPC, OTLP gRPC/HTTP, Prometheus remote-write, Universal JSON, Flow ingest, live SSE, Valkey relay, and `/healthz`/`/readyz`/`/metrics`.
- [pki](./pki/README.md) — Developer PKI generator CLI (`package main`) producing self-signed ECDSA P-256 CA, gateway server, and SPIFFE-SAN agent client certificates.
