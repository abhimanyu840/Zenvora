"""Strict validator, canonical serializer, and optional Ed25519 verifier for .znv v1 dashboards.

[HUMAN REVIEW] HR-D2, HR-D3:
- Validates runtime payloads with Pydantic v2 plus stdlib ``object_pairs_hook`` duplicate-key
  rejection (NO runtime ``jsonschema`` dependency; ``jsonschema`` stays CI/test-only).
- Imports dashboard fan-out limits directly from ``app.dashboard_query``.
- Reuses ``validate_regex`` from ``app.promql.parser`` (no second ReDoS validator).
- Rejects raw inputs > 1 MiB before JSON parsing, JSON depth > 12, duplicate keys,
  non-NFC Unicode strings, control characters, XSS/script patterns, secret/token leaks,
  and untrusted imports claiming reserved ``zenvora.builtin.*`` IDs.
- Keeps ``origin`` (``"builtin"`` | ``"imported"``) strictly separate from
  ``signature_status`` (``"verified"`` | ``"unsigned"`` | ``"invalid"``).
- ``PINNED_PUBLIC_KEYS`` starts empty: no private keys in repo, and unknown ``key_id``
  values always report ``signature_status="unsigned"`` (never falsely claiming "Signed").
"""

from __future__ import annotations

import base64
import hashlib
import json
import re
import unicodedata
from dataclasses import dataclass
from typing import Any, Literal

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from app.dashboard_query import (
    MAX_QUERIES_PER_WIDGET,
    MAX_SERIES_PER_CHART,
    MAX_WIDGETS_PER_DASHBOARD,
)
from app.promql.lexer import PromQLError
from app.promql.parser import validate_regex

ZNV_FORMAT_VERSION = "1"
ZNV_KIND = "dashboard"
BUILTIN_ID_PREFIX = "zenvora.builtin."

MAX_ZNV_BYTES = 1024 * 1024  # 1 MiB hard pre-parse cap
MAX_VARIABLES = 20
MAX_TEXT_WIDGET_CHARS = 10_000
MAX_JSON_DEPTH = 12
MAX_FORMULA_LENGTH = 256

ZnvOrigin = Literal["builtin", "imported"]
ZnvSignatureStatus = Literal["verified", "unsigned", "invalid"]

ZnvWidgetType = Literal[
    "chart",
    "table",
    "number",
    "health_list",
    "problem_list",
    "text",
    "gauge",
    "bar_gauge",
    "alerts_list",
    "logs_panel",
    "slo_panel",
    "heatmap",
    "status_grid",
]

# Pinned Ed25519 public keys keyed by key_id (raw 32-byte key or PEM bytes).
# Intentionally empty until release signing keys are provisioned outside the repo.
PINNED_PUBLIC_KEYS: dict[str, bytes] = {}

_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]*$")
_VAR_NAME_RE = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_]*$")
_QUERY_ID_RE = re.compile(r"^[A-Z][A-Z0-9_]*$")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")

_SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("bearer_token", re.compile(r"Bearer\s+[A-Za-z0-9._-]{16,}")),
    ("zenvora_token", re.compile(r"zv_[A-Za-z0-9_-]{12,}")),
    ("sk_token", re.compile(r"sk-[A-Za-z0-9_-]{16,}")),
    ("aws_access_key", re.compile(r"AKIA[0-9A-Z]{16}")),
    ("github_token", re.compile(r"ghp_[A-Za-z0-9]{20,}")),
    ("slack_token", re.compile(r"xox[baprs]-[A-Za-z0-9-]{10,}")),
    ("basic_auth_url", re.compile(r"https?://[^\s/@:]+:[^\s/@]+@")),
    ("private_key_pem", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
)

_XSS_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"<\s*script\b", re.IGNORECASE),
    re.compile(r"<\s*iframe\b", re.IGNORECASE),
    re.compile(r"<\s*object\b", re.IGNORECASE),
    re.compile(r"<\s*embed\b", re.IGNORECASE),
    re.compile(r"javascript\s*(?::|&#x?0*3a;?|&#0*58;?)", re.IGNORECASE),
    re.compile(r"vbscript\s*:", re.IGNORECASE),
    re.compile(r"data\s*:\s*text/html", re.IGNORECASE),
    re.compile(r"\bon[a-z]{3,24}\s*=", re.IGNORECASE),
)

_MULTILINE_ALLOWED_KEYS = frozenset({"description", "text"})


class ZnvValidationError(ValueError):
    """Structured validation error for .znv documents."""

    def __init__(self, code: str, message: str, *, path: str | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.path = path


def _reject_unknown_non_x_keys(model: BaseModel) -> None:
    extras = getattr(model, "__pydantic_extra__", None) or {}
    for key in extras:
        if not key.startswith("x-"):
            raise ValueError(f"Unknown field {key!r} is not allowed (only x-* extensions permitted)")


class _ZnvBaseModel(BaseModel):
    model_config = ConfigDict(extra="allow", strict=False)

    @model_validator(mode="after")
    def _check_x_extensions(self) -> _ZnvBaseModel:
        _reject_unknown_non_x_keys(self)
        return self


class _ZnvStrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=False)


class ZnvRequires(_ZnvStrictModel):
    metrics: list[str] = Field(default_factory=list, max_length=128)
    sources: list[str] = Field(default_factory=list, max_length=32)


class ZnvVariable(_ZnvBaseModel):
    name: str = Field(min_length=1, max_length=64)
    label: str | None = Field(default=None, max_length=128)
    type: Literal["query", "custom", "host", "group", "device", "text", "interval"]
    default: str | None = Field(default=None, max_length=256)
    multi: bool = False
    include_all: bool = False
    values: list[str] = Field(default_factory=list, max_length=100)
    regex: str | None = Field(default=None, max_length=256)

    @model_validator(mode="after")
    def _validate_variable(self) -> ZnvVariable:
        if not _VAR_NAME_RE.match(self.name):
            raise ValueError(f"Invalid variable name {self.name!r}")
        if self.regex is not None:
            try:
                validate_regex(self.regex)
            except PromQLError as exc:
                raise ValueError(f"Invalid variable regex: {exc}") from exc
        return self


class ZnvTimeConfig(_ZnvBaseModel):
    range: Literal["15m", "1h", "6h", "24h", "7d"] = "1h"
    refresh_seconds: int | None = Field(default=None, ge=0, le=86400)
    compare: Literal["none", "1h", "1d", "7d"] | None = None


class ZnvMatcher(_ZnvStrictModel):
    label: str = Field(min_length=1, max_length=64)
    op: Literal["=", "!=", "=~", "!~"]
    value: str = Field(max_length=256)

    @model_validator(mode="after")
    def _validate_matcher(self) -> ZnvMatcher:
        if self.label == "tenant_id":
            raise ValueError("tenant_id matcher is not permitted in portable .znv dashboards")
        if self.op in ("=~", "!~"):
            try:
                validate_regex(self.value)
            except PromQLError as exc:
                raise ValueError(f"Invalid matcher regex: {exc}") from exc
        return self


class ZnvQuery(_ZnvBaseModel):
    id: str = Field(min_length=1, max_length=32)
    metric: str | None = Field(default=None, max_length=256)
    promql: str | None = Field(default=None, max_length=2048)
    agg: Literal["avg", "sum", "min", "max", "p50", "p90", "p95", "p99", "rate", "count"] | None = None
    group_by: list[str] = Field(default_factory=list, max_length=16)
    matchers: list[ZnvMatcher] = Field(default_factory=list, max_length=16)
    regex: str | None = Field(default=None, max_length=256)
    legend: str | None = Field(default=None, max_length=128)
    unit: str | None = Field(default=None, max_length=32)
    disabled: bool = False

    @model_validator(mode="after")
    def _validate_query(self) -> ZnvQuery:
        if not _QUERY_ID_RE.match(self.id):
            raise ValueError(f"Invalid query id {self.id!r}")
        if "tenant_id" in self.group_by:
            raise ValueError("tenant_id cannot be used in group_by")
        if self.regex is not None:
            try:
                validate_regex(self.regex)
            except PromQLError as exc:
                raise ValueError(f"Invalid query regex: {exc}") from exc
        return self


class ZnvSeriesOverride(_ZnvBaseModel):
    query_id: str | None = Field(default=None, max_length=32)
    label: str | None = Field(default=None, max_length=128)
    axis: Literal["left", "right"] = "left"
    unit: str | None = Field(default=None, max_length=32)
    color: str | None = Field(default=None, max_length=32)
    style: Literal["line", "area", "bar", "dashed"] | None = None
    scale: Literal["linear", "log"] | None = None


class ZnvLayout(_ZnvStrictModel):
    x: int = Field(ge=0, le=12)
    y: int = Field(ge=0, le=1000)
    w: int = Field(ge=1, le=12)
    h: int = Field(ge=1, le=100)


class ZnvThreshold(_ZnvStrictModel):
    value: float
    color: str = Field(max_length=32)
    label: str | None = Field(default=None, max_length=64)


class ZnvDisplay(_ZnvBaseModel):
    unit: str | None = Field(default=None, max_length=32)
    decimals: int | None = Field(default=None, ge=0, le=6)
    min: float | None = None
    max: float | None = None
    max_series: int | None = Field(default=None, ge=1, le=MAX_SERIES_PER_CHART)
    include_band: bool = False
    compare: Literal["none", "1h", "1d", "7d"] | None = None
    legend_position: Literal["bottom", "right", "none"] | None = None
    orientation: Literal["horizontal", "vertical"] | None = None
    thresholds: list[ZnvThreshold] = Field(default_factory=list, max_length=10)


class ZnvAnnotations(_ZnvBaseModel):
    problems: bool = False
    alerts: bool = False
    changes: bool = False


class ZnvWidget(_ZnvBaseModel):
    id: str = Field(min_length=1, max_length=64)
    type: ZnvWidgetType
    title: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=1000)
    layout: ZnvLayout | None = None
    queries: list[ZnvQuery] = Field(default_factory=list, max_length=MAX_QUERIES_PER_WIDGET)
    formula: str | None = Field(default=None, max_length=MAX_FORMULA_LENGTH)
    series_overrides: list[ZnvSeriesOverride] = Field(
        default_factory=list,
        max_length=MAX_SERIES_PER_CHART,
    )
    display: ZnvDisplay | None = None
    annotations: ZnvAnnotations | None = None
    text: str | None = Field(default=None, max_length=MAX_TEXT_WIDGET_CHARS)
    options: dict[str, Any] | None = None

    @model_validator(mode="after")
    def _validate_formula_query_budget(self) -> ZnvWidget:
        if self.formula is not None and self.formula.strip() and len(self.queries) >= MAX_QUERIES_PER_WIDGET:
            raise ValueError(
                f"Widget with formula may have at most {MAX_QUERIES_PER_WIDGET - 1} base queries "
                f"(got {len(self.queries)}) so the formula fits in A..D"
            )
        return self


class ZnvSignature(_ZnvStrictModel):
    alg: Literal["ed25519"]
    key_id: str = Field(min_length=1, max_length=128)
    value: str = Field(min_length=1, max_length=256)


class ZnvIntegrity(_ZnvStrictModel):
    sha256: str
    signature: ZnvSignature | None = None

    @model_validator(mode="after")
    def _validate_sha256(self) -> ZnvIntegrity:
        if not _SHA256_RE.match(self.sha256):
            raise ValueError("integrity.sha256 must be a 64-character lowercase hex digest")
        return self


class ZnvDashboard(_ZnvBaseModel):
    znv: Literal["1"]
    kind: Literal["dashboard"]
    id: str = Field(min_length=1, max_length=128)
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(max_length=2000)
    version: str = Field(min_length=1, max_length=64)
    min_app_version: str = Field(min_length=1, max_length=64)
    tags: list[str] = Field(default_factory=list, max_length=32)
    requires: ZnvRequires
    variables: list[ZnvVariable] = Field(default_factory=list, max_length=MAX_VARIABLES)
    time: ZnvTimeConfig
    widgets: list[ZnvWidget] = Field(default_factory=list, max_length=MAX_WIDGETS_PER_DASHBOARD)
    integrity: ZnvIntegrity

    @model_validator(mode="after")
    def _validate_dashboard(self) -> ZnvDashboard:
        if not _ID_RE.match(self.id):
            raise ValueError(f"Invalid dashboard id {self.id!r}")
        for tag in self.tags:
            if not tag or len(tag) > 64:
                raise ValueError(f"Invalid tag {tag!r}")
        return self


@dataclass(frozen=True)
class ZnvValidationResult:
    dashboard: ZnvDashboard
    raw_doc: dict[str, Any]
    origin: ZnvOrigin
    signature_status: ZnvSignatureStatus
    computed_sha256: str


def _reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ZnvValidationError("duplicate_key", f"Duplicate JSON key detected: {key!r}")
        result[key] = value
    return result


def _check_json_depth(obj: Any, depth: int = 1, path: str = "$") -> None:
    if depth > MAX_JSON_DEPTH:
        raise ZnvValidationError(
            "max_depth_exceeded",
            f"JSON nesting depth exceeds maximum of {MAX_JSON_DEPTH}",
            path=path,
        )
    if isinstance(obj, dict):
        for key, value in obj.items():
            if isinstance(value, (dict, list)):
                _check_json_depth(value, depth + 1, f"{path}.{key}")
    elif isinstance(obj, list):
        for idx, value in enumerate(obj):
            if isinstance(value, (dict, list)):
                _check_json_depth(value, depth + 1, f"{path}[{idx}]")


def _check_string_safety(value: str, path: str, *, allow_multiline: bool = False) -> None:
    if unicodedata.normalize("NFC", value) != value:
        raise ZnvValidationError(
            "unicode_not_nfc",
            f"String at {path} is not Unicode NFC-normalized",
            path=path,
        )

    for ch in value:
        code = ord(ch)
        if code < 32 or code == 127:
            if allow_multiline and ch in ("\n", "\r", "\t"):
                continue
            raise ZnvValidationError(
                "control_character",
                f"Control character U+{code:04X} is not permitted at {path}",
                path=path,
            )

    for secret_name, pattern in _SECRET_PATTERNS:
        if pattern.search(value):
            raise ZnvValidationError(
                "secret_detected",
                f"Potential secret ({secret_name}) detected at {path}",
                path=path,
            )

    for pattern in _XSS_PATTERNS:
        if pattern.search(value):
            raise ZnvValidationError(
                "unsafe_html",
                f"Unsafe HTML/script construct detected at {path}",
                path=path,
            )


def scan_tree_for_safety(obj: Any, path: str = "$", key_name: str | None = None) -> None:
    """Recursively enforce NFC normalization, control-char ban, secret scan, and XSS ban."""
    if isinstance(obj, str):
        _check_string_safety(obj, path, allow_multiline=key_name in _MULTILINE_ALLOWED_KEYS)
        return
    if isinstance(obj, dict):
        for k, v in obj.items():
            _check_string_safety(k, f"{path}.{k}<key>", allow_multiline=False)
            scan_tree_for_safety(v, f"{path}.{k}", key_name=k)
        return
    if isinstance(obj, list):
        for idx, item in enumerate(obj):
            scan_tree_for_safety(item, f"{path}[{idx}]", key_name=key_name)


def canonical_json_bytes(doc: dict[str, Any]) -> bytes:
    """Serialize document body (excluding ``integrity``) to canonical UTF-8 JSON bytes."""
    body = {k: v for k, v in doc.items() if k != "integrity"}
    return json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode(
        "utf-8"
    )


def compute_sha256(doc: dict[str, Any]) -> str:
    """Compute SHA-256 hex digest over canonical document bytes (excluding ``integrity``)."""
    return hashlib.sha256(canonical_json_bytes(doc)).hexdigest()


def format_znv_json(doc: dict[str, Any], *, update_hash: bool = False) -> str:
    """Return pretty UTF-8 JSON for a .znv file, optionally refreshing ``integrity.sha256``."""
    out = dict(doc)
    if update_hash:
        integrity = dict(out.get("integrity") or {})
        integrity["sha256"] = compute_sha256(out)
        out["integrity"] = integrity
    return json.dumps(out, indent=2, ensure_ascii=False) + "\n"


def _load_ed25519_public_key(raw_key: bytes) -> Ed25519PublicKey:
    if len(raw_key) == 32:
        return Ed25519PublicKey.from_public_bytes(raw_key)
    loaded = serialization.load_pem_public_key(raw_key)
    if not isinstance(loaded, Ed25519PublicKey):
        raise ZnvValidationError("invalid_key_type", "Pinned public key must be Ed25519")
    return loaded


def verify_signature(
    doc: dict[str, Any],
    *,
    public_keys: dict[str, bytes] | None = None,
) -> ZnvSignatureStatus:
    """Verify optional Ed25519 signature against pinned public keys.

    - No signature present -> ``"unsigned"``
    - Unknown ``key_id`` -> ``"unsigned"`` (never claims "verified" / "Signed")
    - Known ``key_id`` and valid signature -> ``"verified"``
    - Known ``key_id`` and invalid/corrupt signature -> ``"invalid"``
    """
    integrity = doc.get("integrity")
    if not isinstance(integrity, dict):
        return "unsigned"
    sig = integrity.get("signature")
    if sig is None:
        return "unsigned"
    if not isinstance(sig, dict):
        return "invalid"

    key_id = sig.get("key_id")
    value = sig.get("value")
    alg = sig.get("alg")
    if alg != "ed25519" or not isinstance(key_id, str) or not isinstance(value, str):
        return "invalid"

    keys = PINNED_PUBLIC_KEYS if public_keys is None else public_keys
    raw_pub = keys.get(key_id)
    if raw_pub is None:
        return "unsigned"

    try:
        pub = _load_ed25519_public_key(raw_pub)
        sig_bytes = base64.b64decode(value.encode("ascii"), validate=True)
        pub.verify(sig_bytes, canonical_json_bytes(doc))
        return "verified"
    except (InvalidSignature, ValueError, TypeError, ZnvValidationError):
        return "invalid"


def sign_znv_document(
    doc: dict[str, Any],
    private_key_pem: bytes,
    key_id: str,
) -> dict[str, Any]:
    """Refresh SHA-256 and attach an Ed25519 signature using a caller-supplied private key PEM."""
    loaded = serialization.load_pem_private_key(private_key_pem, password=None)
    if not isinstance(loaded, Ed25519PrivateKey):
        raise ZnvValidationError("invalid_key_type", "Signing key must be an Ed25519 private key")

    out = dict(doc)
    digest = compute_sha256(out)
    sig_bytes = loaded.sign(canonical_json_bytes(out))
    out["integrity"] = {
        "sha256": digest,
        "signature": {
            "alg": "ed25519",
            "key_id": key_id,
            "value": base64.b64encode(sig_bytes).decode("ascii"),
        },
    }
    return out


def parse_znv_bytes(raw: bytes | str) -> dict[str, Any]:
    """Pre-parse size check, UTF-8 decode, duplicate-key rejection, and depth guard."""
    raw_bytes = raw.encode("utf-8") if isinstance(raw, str) else raw
    if len(raw_bytes) > MAX_ZNV_BYTES:
        raise ZnvValidationError(
            "payload_too_large",
            f".znv file size {len(raw_bytes)} bytes exceeds maximum of {MAX_ZNV_BYTES} bytes",
        )
    try:
        text = raw_bytes.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ZnvValidationError("invalid_utf8", f".znv file must be valid UTF-8: {exc}") from exc

    try:
        parsed = json.loads(text, object_pairs_hook=_reject_duplicate_keys)
    except ZnvValidationError:
        raise
    except RecursionError as exc:
        raise ZnvValidationError(
            "max_depth_exceeded",
            f"JSON nesting depth exceeds maximum of {MAX_JSON_DEPTH}",
        ) from exc
    except json.JSONDecodeError as exc:
        raise ZnvValidationError("invalid_json", f"Invalid JSON: {exc}") from exc

    if not isinstance(parsed, dict):
        raise ZnvValidationError("invalid_root", "Top-level .znv document must be a JSON object")

    _check_json_depth(parsed)
    return parsed


def validate_znv_document(
    raw: bytes | str,
    *,
    allow_builtin_id: bool = False,
    verify_hash: bool = True,
    public_keys: dict[str, bytes] | None = None,
    origin: ZnvOrigin = "imported",
) -> ZnvValidationResult:
    """Parse and strictly validate a .znv v1 dashboard document."""
    doc = parse_znv_bytes(raw)
    scan_tree_for_safety(doc)

    try:
        dashboard = ZnvDashboard.model_validate(doc)
    except ValidationError as exc:
        first = exc.errors()[0] if exc.errors() else {}
        loc = ".".join(str(p) for p in first.get("loc", ()))
        msg = first.get("msg", str(exc))
        raise ZnvValidationError("schema_validation_failed", msg, path=loc or None) from exc

    if not allow_builtin_id and dashboard.id.startswith(BUILTIN_ID_PREFIX):
        raise ZnvValidationError(
            "reserved_builtin_id",
            f"Dashboard id {dashboard.id!r} uses reserved prefix {BUILTIN_ID_PREFIX!r}",
            path="id",
        )

    computed = compute_sha256(doc)
    if verify_hash and dashboard.integrity.sha256 != computed:
        raise ZnvValidationError(
            "integrity_hash_mismatch",
            f"SHA-256 mismatch: expected {dashboard.integrity.sha256}, computed {computed}",
            path="integrity.sha256",
        )

    sig_status = verify_signature(doc, public_keys=public_keys)
    if sig_status == "invalid":
        raise ZnvValidationError(
            "invalid_signature",
            "Ed25519 signature verification failed",
            path="integrity.signature",
        )

    return ZnvValidationResult(
        dashboard=dashboard,
        raw_doc=doc,
        origin=origin,
        signature_status=sig_status,
        computed_sha256=computed,
    )
