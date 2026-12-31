"""Pluggable TemplateSource interface and filesystem loader for built-in .znv dashboards.

[HUMAN REVIEW] HR-D2, HR-D8:
- Validates every built-in ``*.znv`` file via ``znv_format.validate_znv_document`` at load time.
- Returns ``[]`` cleanly when ``dashboards/builtin/`` is missing or empty.
- Logs an error and skips invalid files rather than crashing the API process.
- Hides templates whose ``requires.sources`` include unavailable sources (specifically
  ``"influx-telegraf"`` until Influx ingest exists) unless ``include_hidden=True``.
- Built-ins are instantiated on demand and never copied into every tenant.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from app.services.znv_format import (
    ZnvDashboard,
    ZnvSignatureStatus,
    ZnvValidationError,
    validate_znv_document,
)

logger = logging.getLogger(__name__)

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_BUILTIN_DIR = REPO_ROOT / "dashboards" / "builtin"

UNAVAILABLE_SOURCES: frozenset[str] = frozenset({"influx-telegraf"})


@dataclass(frozen=True)
class ZnvTemplateEntry:
    """Validated built-in .znv template metadata and converted dashboard payload."""

    id: str
    dashboard: ZnvDashboard
    raw_doc: dict[str, Any]
    signature_status: ZnvSignatureStatus
    source_path: Path
    hidden: bool = False
    origin: str = "builtin"

    def to_template_dict(self) -> dict[str, Any]:
        """Convert .znv template into the API shape returned by GET /dashboards/templates."""
        vars_map: dict[str, str] = {"host": "", "group": ""}
        for var in self.dashboard.variables:
            vars_map[var.name] = var.default or ""

        widgets: list[dict[str, Any]] = []
        for idx, widget in enumerate(self.dashboard.widgets):
            layout = widget.layout
            config: dict[str, Any] = {}
            if widget.description is not None:
                config["description"] = widget.description
            if widget.queries:
                config["queries"] = [q.model_dump(exclude_none=True) for q in widget.queries]
            if widget.formula is not None:
                config["formula"] = widget.formula
                formula_expr = widget.formula.strip()
                if formula_expr:
                    queries_list = list(config.get("queries") or [])
                    has_formula_entry = any(
                        isinstance(q, dict) and str(q.get("formula") or "").strip()
                        for q in queries_list
                    )
                    if not has_formula_entry:
                        used_ids = {
                            str(q.get("id") or "") for q in queries_list if isinstance(q, dict)
                        }
                        next_id = next((c for c in ("A", "B", "C", "D") if c not in used_ids), None)
                        if next_id is None:
                            raise ZnvValidationError(
                                "formula_query_slot_exhausted",
                                f"Widget {widget.id!r} has no free query slot in A..D for formula",
                                path=f"widgets.{widget.id}.formula",
                            )
                        queries_list.append(
                            {
                                "id": next_id,
                                "metric_name": "",
                                "formula": formula_expr,
                            }
                        )
                        config["queries"] = queries_list
            if widget.series_overrides:
                config["series_overrides"] = [
                    o.model_dump(exclude_none=True) for o in widget.series_overrides
                ]
            if widget.display is not None:
                config["display"] = widget.display.model_dump(exclude_none=True)
            if widget.annotations is not None:
                config["annotations"] = widget.annotations.model_dump(exclude_none=True)
            if widget.text is not None:
                config["text"] = widget.text
            if widget.options:
                config.update(widget.options)

            widgets.append(
                {
                    "id": widget.id,
                    "type": widget.type,
                    "title": widget.title,
                    "x": layout.x if layout is not None else 0,
                    "y": layout.y if layout is not None else idx * 3,
                    "w": layout.w if layout is not None else 6,
                    "h": layout.h if layout is not None else 3,
                    "config": config,
                }
            )

        return {
            "key": self.id,
            "znv_id": self.id,
            "name": self.dashboard.title,
            "description": self.dashboard.description,
            "version": self.dashboard.version,
            "min_app_version": self.dashboard.min_app_version,
            "tags": list(self.dashboard.tags),
            "requires": self.dashboard.requires.model_dump(),
            "time_range": self.dashboard.time.range,
            "variables": vars_map,
            "widgets": widgets,
            "origin": self.origin,
            "signature_status": self.signature_status,
            "hidden": self.hidden,
            "schema_version": 2,
        }


class TemplateSource(Protocol):
    """Protocol for built-in dashboard template providers."""

    def list_templates(self, *, include_hidden: bool = False) -> list[ZnvTemplateEntry]: ...

    def get_template(
        self, template_id: str, *, include_hidden: bool = False
    ) -> ZnvTemplateEntry | None: ...


class FilesystemTemplateSource:
    """Loads and validates ``*.znv`` built-in templates from a local directory."""

    def __init__(
        self,
        directory: Path | None = None,
        *,
        unavailable_sources: frozenset[str] = UNAVAILABLE_SOURCES,
        public_keys: dict[str, bytes] | None = None,
    ) -> None:
        self._directory = directory if directory is not None else DEFAULT_BUILTIN_DIR
        self._unavailable_sources = unavailable_sources
        self._public_keys = public_keys

    def _load_all(self) -> list[ZnvTemplateEntry]:
        if not self._directory.exists() or not self._directory.is_dir():
            return []

        entries: list[ZnvTemplateEntry] = []
        for path in sorted(self._directory.glob("*.znv")):
            try:
                raw_bytes = path.read_bytes()
                result = validate_znv_document(
                    raw_bytes,
                    allow_builtin_id=True,
                    verify_hash=True,
                    public_keys=self._public_keys,
                    origin="builtin",
                )
            except (OSError, ZnvValidationError) as exc:
                logger.error("Skipping invalid built-in dashboard template %s: %s", path, exc)
                continue

            required_sources = set(result.dashboard.requires.sources)
            hidden = bool(required_sources & self._unavailable_sources)
            entries.append(
                ZnvTemplateEntry(
                    id=result.dashboard.id,
                    dashboard=result.dashboard,
                    raw_doc=result.raw_doc,
                    signature_status=result.signature_status,
                    source_path=path,
                    hidden=hidden,
                    origin="builtin",
                )
            )
        return entries

    def list_templates(self, *, include_hidden: bool = False) -> list[ZnvTemplateEntry]:
        entries = self._load_all()
        if include_hidden:
            return entries
        return [entry for entry in entries if not entry.hidden]

    def get_template(
        self, template_id: str, *, include_hidden: bool = False
    ) -> ZnvTemplateEntry | None:
        for entry in self.list_templates(include_hidden=include_hidden):
            if entry.id == template_id:
                return entry
        return None


_DEFAULT_TEMPLATE_SOURCE = FilesystemTemplateSource()


def get_default_template_source() -> FilesystemTemplateSource:
    """Return the default filesystem template source pointing at ``dashboards/builtin/``."""
    return _DEFAULT_TEMPLATE_SOURCE
