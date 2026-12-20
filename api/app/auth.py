"""Bearer SHA-256, OIDC JWT/JWKS, and SAML 2.0 XML-DSig authentication."""

from __future__ import annotations

import asyncio
import base64
import binascii
import copy
import hashlib
import hmac
import sys
import xml.etree.ElementTree as StdET
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Protocol
from uuid import UUID

import defusedxml.ElementTree as DefusedET
import jwt
import psycopg
from cryptography import x509
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding
from fastapi import Depends, Header, HTTPException, status

from app.config import Settings, get_settings
from app.ssrf import SSRFValidationError, validate_webhook_url

_DS_NS = "http://www.w3.org/2000/09/xmldsig#"
_VALID_ROLES = frozenset({"viewer", "operator", "admin", "auditor"})


class OidcValidationError(ValueError):
    """Raised when OIDC JWT/JWKS validation fails."""


class SamlValidationError(ValueError):
    """Raised when SAML 2.0 XML-DSig or assertion validation fails."""


@dataclass(frozen=True)
class AuthContext:
    tenant_id: UUID
    role_id: UUID | None = None
    role: str = "admin"
    actor_id: UUID | None = None
    auth_method: str = "api_token"
    teams: tuple[str, ...] = ()
    team_permissions: frozenset[str] = frozenset()


class TokenVerifier(Protocol):
    async def verify_token(self, token_hash: str) -> AuthContext | None: ...


class JwtVerifier(Protocol):
    async def verify_jwt(self, token: str) -> AuthContext: ...


class SamlVerifier(Protocol):
    async def verify_saml(self, saml_xml_b64: str) -> AuthContext: ...


def _localname(tag: str) -> str:
    if "}" in tag:
        return tag.rsplit("}", 1)[1]
    return tag


def _parse_saml_datetime(raw: str) -> datetime:
    cleaned = raw.strip()
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    dt = datetime.fromisoformat(cleaned)
    return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)


def _normalize_role(raw_role: Any, *, default: str = "viewer") -> str:
    if isinstance(raw_role, list):
        for item in raw_role:
            candidate = str(item).strip().lower()
            if candidate in _VALID_ROLES:
                return candidate
        return default
    if isinstance(raw_role, str):
        candidate = raw_role.strip().lower()
        if candidate in _VALID_ROLES:
            return candidate
    return default


def _extract_uuid(raw: Any) -> UUID | None:
    if raw is None:
        return None
    try:
        return raw if isinstance(raw, UUID) else UUID(str(raw).strip())
    except (ValueError, TypeError):
        return None


class PostgresTokenVerifier:
    """Resolves SHA-256 Bearer tokens via Postgres SECURITY DEFINER resolve_api_token()."""

    def __init__(self, dsn: str) -> None:
        self._dsn = dsn

    async def verify_token(self, token_hash: str) -> AuthContext | None:
        if sys.platform == "win32" and isinstance(
            asyncio.get_running_loop(), asyncio.ProactorEventLoop
        ):
            return await asyncio.to_thread(self._verify_token_sync, token_hash)

        async with await psycopg.AsyncConnection.connect(self._dsn) as conn:
            async with conn.transaction():
                async with conn.cursor() as cur:
                    await cur.execute(
                        "SELECT tenant_id, role_id, expires_at FROM resolve_api_token(%s)",
                        (token_hash,),
                    )
                    row = await cur.fetchone()
                    ctx = _parse_token_row(row)
                    if ctx is None:
                        return None
                    await cur.execute(
                        "SELECT set_config('app.tenant_id', %s, true)",
                        (str(ctx.tenant_id),),
                    )
                    role_name = ctx.role
                    if ctx.role_id is not None:
                        await cur.execute(
                            "SELECT name FROM roles WHERE id = %s",
                            (str(ctx.role_id),),
                        )
                        role_row = await cur.fetchone()
                        if role_row and role_row[0]:
                            role_name = _normalize_role(str(role_row[0]), default=ctx.role)
                    return AuthContext(
                        tenant_id=ctx.tenant_id,
                        role_id=ctx.role_id,
                        role=role_name,
                        actor_id=ctx.actor_id,
                        auth_method="api_token",
                    )

    def _verify_token_sync(self, token_hash: str) -> AuthContext | None:
        with psycopg.Connection.connect(self._dsn) as conn:
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT tenant_id, role_id, expires_at FROM resolve_api_token(%s)",
                        (token_hash,),
                    )
                    row = cur.fetchone()
                    ctx = _parse_token_row(row)
                    if ctx is None:
                        return None
                    cur.execute(
                        "SELECT set_config('app.tenant_id', %s, true)",
                        (str(ctx.tenant_id),),
                    )
                    role_name = ctx.role
                    if ctx.role_id is not None:
                        cur.execute(
                            "SELECT name FROM roles WHERE id = %s",
                            (str(ctx.role_id),),
                        )
                        role_row = cur.fetchone()
                        if role_row and role_row[0]:
                            role_name = _normalize_role(str(role_row[0]), default=ctx.role)
                    return AuthContext(
                        tenant_id=ctx.tenant_id,
                        role_id=ctx.role_id,
                        role=role_name,
                        actor_id=ctx.actor_id,
                        auth_method="api_token",
                    )


class OidcTokenVerifier:
    """Verifies OIDC RS256/ES256 JWTs against inline JWKS or SSRF-checked JWKS URL."""

    def __init__(
        self,
        *,
        issuer: str,
        audience: str,
        jwks_url: str | None = None,
        jwks_json: dict[str, Any] | None = None,
        allow_private_urls: bool = False,
        role_claim: str = "roles",
        tenant_claim: str = "tenant_id",
    ) -> None:
        self._issuer = issuer.strip()
        self._audience = audience.strip()
        self._jwks_json = jwks_json
        self._role_claim = role_claim
        self._tenant_claim = tenant_claim
        self._jwk_client: jwt.PyJWKClient | None = None

        if jwks_url:
            try:
                safe_url = validate_webhook_url(jwks_url, allow_private=allow_private_urls)
            except SSRFValidationError as exc:
                raise OidcValidationError(f"Invalid OIDC JWKS URL: {exc}") from exc
            self._jwk_client = jwt.PyJWKClient(safe_url)

    def _resolve_signing_key(self, token: str) -> Any:
        if self._jwks_json is not None:
            keys = self._jwks_json.get("keys")
            if not isinstance(keys, list) or not keys:
                raise OidcValidationError("Inline JWKS contains no keys")
            try:
                header = jwt.get_unverified_header(token)
            except jwt.PyJWTError as exc:
                raise OidcValidationError(f"Malformed JWT header: {exc}") from exc
            kid = header.get("kid")
            selected = None
            if kid is not None:
                for key_dict in keys:
                    if isinstance(key_dict, dict) and key_dict.get("kid") == kid:
                        selected = key_dict
                        break
            elif len(keys) == 1 and isinstance(keys[0], dict):
                selected = keys[0]
            if selected is None:
                raise OidcValidationError("Matching JWK not found for token kid")
            return jwt.PyJWK.from_dict(selected).key

        if self._jwk_client is not None:
            try:
                return self._jwk_client.get_signing_key_from_jwt(token).key
            except jwt.PyJWTError as exc:
                raise OidcValidationError(f"Failed to fetch JWKS signing key: {exc}") from exc

        raise OidcValidationError("No JWKS source configured for OIDC verification")

    def verify_jwt_sync(self, token: str) -> AuthContext:
        signing_key = self._resolve_signing_key(token)
        try:
            claims = jwt.decode(
                token,
                signing_key,
                algorithms=["RS256", "ES256"],
                issuer=self._issuer,
                audience=self._audience,
                options={"require": ["exp", "iss", "aud"]},
            )
        except jwt.PyJWTError as exc:
            raise OidcValidationError(f"OIDC JWT validation failed: {exc}") from exc

        tenant_id = _extract_uuid(claims.get(self._tenant_claim))
        if tenant_id is None:
            raise OidcValidationError(
                f"OIDC token missing valid UUID claim '{self._tenant_claim}'"
            )

        role = _normalize_role(claims.get(self._role_claim), default="viewer")
        actor_id = _extract_uuid(claims.get("sub"))
        return AuthContext(
            tenant_id=tenant_id,
            role=role,
            actor_id=actor_id,
            auth_method="oidc",
        )

    async def verify_jwt(self, token: str) -> AuthContext:
        return await asyncio.to_thread(self.verify_jwt_sync, token)


def verify_saml_assertion(
    saml_xml_b64: str,
    cert_pem: str | bytes,
    expected_audience: str | None = None,
    *,
    tenant_claim: str = "tenant_id",
    role_claim: str = "roles",
    now: datetime | None = None,
) -> AuthContext:
    """Verify a base64-encoded SAML 2.0 assertion with X.509 RSA-SHA256 XML-DSig.

    Mitigates XXE via defusedxml and XML Signature Wrapping (XSW) by rejecting
    multiple <Assertion> elements and enforcing ds:Reference/@URI == #<Assertion ID>.
    """
    try:
        xml_bytes = base64.b64decode(saml_xml_b64.strip(), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise SamlValidationError(f"Invalid base64 SAML payload: {exc}") from exc

    try:
        root = DefusedET.fromstring(xml_bytes)
    except Exception as exc:
        raise SamlValidationError(f"Rejected unsafe or malformed SAML XML: {exc}") from exc

    assertions = [
        elem
        for elem in ([root] if _localname(root.tag) == "Assertion" else list(root.iter()))
        if _localname(elem.tag) == "Assertion"
    ]
    # root.iter() includes root itself when root is Assertion; deduplicate by id()
    unique_assertions: list[Any] = []
    seen_ids: set[int] = set()
    for elem in assertions:
        if id(elem) not in seen_ids:
            seen_ids.add(id(elem))
            unique_assertions.append(elem)

    if len(unique_assertions) != 1:
        raise SamlValidationError(
            f"SAML payload must contain exactly 1 Assertion, found {len(unique_assertions)}"
        )

    assertion = unique_assertions[0]
    assertion_id = (assertion.attrib.get("ID") or "").strip()
    if not assertion_id:
        raise SamlValidationError("SAML Assertion missing required ID attribute")

    sig_elem = None
    for child in assertion:
        if _localname(child.tag) == "Signature":
            sig_elem = child
            break
    if sig_elem is None:
        raise SamlValidationError("SAML Assertion missing ds:Signature element")

    signed_info = None
    sig_value_elem = None
    for child in sig_elem:
        lname = _localname(child.tag)
        if lname == "SignedInfo":
            signed_info = child
        elif lname == "SignatureValue":
            sig_value_elem = child

    if signed_info is None or sig_value_elem is None or not (sig_value_elem.text or "").strip():
        raise SamlValidationError("SAML Signature missing SignedInfo or SignatureValue")

    ref_elem = None
    digest_value_elem = None
    for elem in signed_info.iter():
        lname = _localname(elem.tag)
        if lname == "Reference":
            ref_elem = elem
        elif lname == "DigestValue":
            digest_value_elem = elem

    if ref_elem is None:
        raise SamlValidationError("SAML SignedInfo missing ds:Reference")

    ref_uri = (ref_elem.attrib.get("URI") or "").strip()
    if ref_uri != f"#{assertion_id}":
        raise SamlValidationError(
            f"SAML ds:Reference URI {ref_uri!r} does not match Assertion ID #{assertion_id}"
        )

    if digest_value_elem is None or not (digest_value_elem.text or "").strip():
        raise SamlValidationError("SAML Reference missing ds:DigestValue")

    try:
        expected_digest = base64.b64decode(digest_value_elem.text.strip(), validate=True)
        sig_bytes = base64.b64decode(sig_value_elem.text.strip(), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise SamlValidationError(f"Invalid base64 digest or signature value: {exc}") from exc

    assertion_copy = copy.deepcopy(assertion)
    for child in list(assertion_copy):
        if _localname(child.tag) == "Signature":
            assertion_copy.remove(child)

    c14n_assertion = StdET.canonicalize(StdET.tostring(assertion_copy, encoding="unicode"))
    actual_digest = hashlib.sha256(c14n_assertion.encode("utf-8")).digest()
    if not hmac.compare_digest(actual_digest, expected_digest):
        raise SamlValidationError("SAML Assertion digest mismatch")

    c14n_signed_info = StdET.canonicalize(StdET.tostring(signed_info, encoding="unicode"))
    pem_bytes = cert_pem.encode("utf-8") if isinstance(cert_pem, str) else cert_pem
    try:
        cert = x509.load_pem_x509_certificate(pem_bytes)
        public_key: Any = cert.public_key()
        public_key.verify(
            sig_bytes,
            c14n_signed_info.encode("utf-8"),
            padding.PKCS1v15(),
            hashes.SHA256(),
        )
    except (ValueError, InvalidSignature) as exc:
        raise SamlValidationError(f"SAML XML-DSig signature verification failed: {exc}") from exc

    check_now = now or datetime.now(UTC)
    conditions = None
    for child in assertion:
        if _localname(child.tag) == "Conditions":
            conditions = child
            break

    if conditions is not None:
        not_before_raw = conditions.attrib.get("NotBefore")
        not_on_or_after_raw = conditions.attrib.get("NotOnOrAfter")
        if not_before_raw:
            if check_now < _parse_saml_datetime(not_before_raw):
                raise SamlValidationError("SAML Assertion is not yet valid (NotBefore)")
        if not_on_or_after_raw:
            if check_now >= _parse_saml_datetime(not_on_or_after_raw):
                raise SamlValidationError("SAML Assertion has expired (NotOnOrAfter)")

        if expected_audience:
            audiences = [
                (elem.text or "").strip()
                for elem in conditions.iter()
                if _localname(elem.tag) == "Audience"
            ]
            if expected_audience not in audiences:
                raise SamlValidationError(
                    f"SAML AudienceRestriction mismatch; expected {expected_audience!r}"
                )

    attrs: dict[str, list[str]] = {}
    for attr_elem in assertion.iter():
        if _localname(attr_elem.tag) == "Attribute":
            attr_name = (attr_elem.attrib.get("Name") or "").strip()
            if not attr_name:
                continue
            vals = [
                (val_elem.text or "").strip()
                for val_elem in attr_elem
                if _localname(val_elem.tag) == "AttributeValue" and (val_elem.text or "").strip()
            ]
            if vals:
                attrs[attr_name] = vals

    tenant_vals = attrs.get(tenant_claim, [])
    tenant_id = _extract_uuid(tenant_vals[0] if tenant_vals else None)
    if tenant_id is None:
        raise SamlValidationError(f"SAML Assertion missing valid UUID attribute '{tenant_claim}'")

    role = _normalize_role(attrs.get(role_claim, []), default="viewer")
    return AuthContext(
        tenant_id=tenant_id,
        role=role,
        actor_id=None,
        auth_method="saml",
    )


class StaticSamlVerifier:
    """SAML verifier backed by a configured X.509 certificate PEM."""

    def __init__(
        self,
        *,
        cert_pem: str,
        expected_audience: str | None = None,
        tenant_claim: str = "tenant_id",
        role_claim: str = "roles",
    ) -> None:
        self._cert_pem = cert_pem
        self._expected_audience = expected_audience
        self._tenant_claim = tenant_claim
        self._role_claim = role_claim

    async def verify_saml(self, saml_xml_b64: str) -> AuthContext:
        return verify_saml_assertion(
            saml_xml_b64,
            self._cert_pem,
            self._expected_audience,
            tenant_claim=self._tenant_claim,
            role_claim=self._role_claim,
        )


def _parse_token_row(row: tuple[object, object, datetime | None] | None) -> AuthContext | None:
    if row is None:
        return None

    tenant_id_raw, role_id_raw, expires_at = row
    if expires_at is not None:
        exp = expires_at.replace(tzinfo=UTC) if expires_at.tzinfo is None else expires_at
        if exp <= datetime.now(UTC):
            return None

    tenant_id = (
        tenant_id_raw if isinstance(tenant_id_raw, UUID) else UUID(str(tenant_id_raw))
    )
    role_id = (
        None
        if role_id_raw is None
        else (role_id_raw if isinstance(role_id_raw, UUID) else UUID(str(role_id_raw)))
    )
    return AuthContext(tenant_id=tenant_id, role_id=role_id, role="admin", auth_method="api_token")


def hash_bearer_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def get_token_verifier(settings: Settings = Depends(get_settings)) -> TokenVerifier:  # noqa: B008
    return PostgresTokenVerifier(settings.pg_app_dsn)


def get_oidc_verifier(settings: Settings = Depends(get_settings)) -> JwtVerifier | None:  # noqa: B008
    if settings.oidc_issuer and settings.oidc_jwks_url:
        return OidcTokenVerifier(
            issuer=settings.oidc_issuer,
            audience=settings.oidc_audience,
            jwks_url=settings.oidc_jwks_url,
            allow_private_urls=settings.allow_private_sso_urls,
        )
    return None


def get_saml_verifier() -> SamlVerifier | None:
    return None


async def get_current_tenant(
    authorization: str | None = Header(default=None),
    x_saml_assertion: str | None = Header(default=None, alias="X-SAML-Assertion"),
    verifier: TokenVerifier = Depends(get_token_verifier),  # noqa: B008
    oidc_verifier: JwtVerifier | None = Depends(get_oidc_verifier),  # noqa: B008
    saml_verifier: SamlVerifier | None = Depends(get_saml_verifier),  # noqa: B008
) -> AuthContext:
    """Authenticate Bearer API token, OIDC JWT, or SAML 2.0 assertion.

    Never reads X-Tenant-ID or query-param tenant overrides.
    """
    if authorization:
        scheme, _, token = authorization.partition(" ")
        raw_token = token.strip()
        if scheme.lower() != "bearer" or not raw_token:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid Authorization scheme; expected Bearer token",
                headers={"WWW-Authenticate": "Bearer"},
            )

        if raw_token.count(".") == 2 and oidc_verifier is not None:
            try:
                return await oidc_verifier.verify_jwt(raw_token)
            except OidcValidationError as exc:
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail=str(exc),
                    headers={"WWW-Authenticate": "Bearer"},
                ) from exc

        token_hash = hash_bearer_token(raw_token)
        ctx = await verifier.verify_token(token_hash)
        if ctx is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired API token",
                headers={"WWW-Authenticate": "Bearer"},
            )
        return ctx

    if x_saml_assertion:
        if not get_settings().saml_enabled:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="SAML SSO is disabled (SEC-10a)",
                headers={"WWW-Authenticate": "Bearer"},
            )
        if saml_verifier is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="SAML SSO is not configured",
                headers={"WWW-Authenticate": "Bearer"},
            )
        try:
            return await saml_verifier.verify_saml(x_saml_assertion)
        except SamlValidationError as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=str(exc),
                headers={"WWW-Authenticate": "Bearer"},
            ) from exc

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Missing Authorization header",
        headers={"WWW-Authenticate": "Bearer"},
    )
