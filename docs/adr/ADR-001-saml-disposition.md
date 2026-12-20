# ADR-001: SAML 2.0 SSO Disposition (`SEC-10`)

- **Status:** Accepted (pending human sign-off `VER-01`)
- **Date:** 2026-12-13
- **Requirements:** `SEC-10`, `G0-4`

## Context

Zenvora supports enterprise SSO via OIDC (`api/app/auth.py`). A hand-rolled SAML 2.0 XML-DSig verifier (`verify_saml_assertion` in `api/app/auth.py:269`) exists in-tree but is gated off by default via `saml_enabled: bool = False` (`api/app/config.py:32`), returning HTTP `503 Service Unavailable` from `POST /api/v1/sso/saml/exchange` (`api/app/routers/enterprise.py:672-681`).

Hand-rolled XML signature verification carries high security risk (XML Signature Wrapping, canonicalization edge cases, parser differentials) and requires ongoing specialized maintenance and external audit to enable safely for production multi-tenant deployments.

## Decision

1. Keep `ZENVORA_SAML_ENABLED=false` (default `saml_enabled: bool = False` in `api/app/config.py:32`) so `/api/v1/sso/saml/exchange` remains disabled behind the `503` gate (`api/app/routers/enterprise.py:677-681`), covered by `api/tests/test_saml_disabled.py`.
2. Do **not** re-enable the hand-rolled XML-DSig verifier (`api/app/auth.py:269`) in production.
3. Integrate enterprise SAML 2.0 and MFA identity providers by brokering customer IdPs through a hardened OIDC identity broker (Keycloak or Dex), which presents standard OIDC tokens to Zenvora's existing OIDC verifier.

## Consequences

- **Positive:** Eliminates custom XML-DSig attack surface inside the Zenvora control plane while preserving full enterprise SAML/MFA compatibility via Keycloak/Dex OIDC brokering.
- **Positive:** Formally closes prerequisite `G0-4` (`SEC-10`), unblocking downstream work on LDAP Login (`LDAP-01..13`).
- **Trade-off:** Customers requiring direct SAML 2.0 federation without running a separate broker must deploy Keycloak or Dex alongside Zenvora (standard in the Helm/air-gap reference architecture).
