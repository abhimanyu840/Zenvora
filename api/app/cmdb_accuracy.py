"""Pure-Python CMDB accuracy scorer and offline CSV/PDF report builders.

Reuses ``app.pdf_writer.build_csv_bytes`` and ``app.pdf_writer.build_offline_pdf``
so CSV formula-injection neutralization and PDF operator escaping are maintained in
a single place.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

from app.pdf_writer import PdfTableSection, build_csv_bytes, build_offline_pdf


def _get_field(item: Any, key: str, default: Any = None) -> Any:
    if isinstance(item, Mapping):
        return item.get(key, default)
    return getattr(item, key, default)


def _parse_utc_datetime(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        if value.tzinfo is None:
            return value.replace(tzinfo=UTC)
        return value.astimezone(UTC)
    if isinstance(value, str):
        raw = value.strip()
        if not raw:
            return None
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        try:
            dt = datetime.fromisoformat(raw)
        except ValueError:
            return None
        if dt.tzinfo is None:
            return dt.replace(tzinfo=UTC)
        return dt.astimezone(UTC)
    return None


def _is_stale(item: Any, cutoff: datetime) -> bool:
    last_seen = _parse_utc_datetime(_get_field(item, "last_seen_at"))
    if last_seen is None:
        return False
    return last_seen < cutoff


def compute_cmdb_accuracy(
    matched_count: int,
    monitored_missing_from_cmdb: Sequence[Any],
    cmdb_unmonitored: Sequence[Any],
    *,
    stale_after_days: int = 7,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Compute CMDB reconciliation accuracy metrics without fabricating unevaluated counts.

    ``attribute_mismatch_count`` is returned as ``None`` (with
    ``attribute_mismatch_evaluated: False``) until an attribute comparator populates it.
    ``accuracy_pct`` is ``None`` when ``total_evaluated == 0``.
    """
    ref_now = _parse_utc_datetime(now) if now is not None else datetime.now(UTC)
    if ref_now is None:
        ref_now = datetime.now(UTC)
    cutoff = ref_now - timedelta(days=max(0, int(stale_after_days)))

    matched = max(0, int(matched_count))
    missing_list = list(monitored_missing_from_cmdb)
    unmonitored_list = list(cmdb_unmonitored)

    missing_count = len(missing_list)
    unmonitored_count = len(unmonitored_list)
    stale_count = sum(
        1 for entity in (*missing_list, *unmonitored_list) if _is_stale(entity, cutoff)
    )
    total_evaluated = matched + missing_count + unmonitored_count
    accuracy_pct = round((matched / total_evaluated) * 100.0, 2) if total_evaluated > 0 else None

    return {
        "matched_count": matched,
        "missing_from_cmdb_count": missing_count,
        "unmonitored_in_cmdb_count": unmonitored_count,
        "stale_count": stale_count,
        "stale_after_days": max(0, int(stale_after_days)),
        "attribute_mismatch_count": None,
        "attribute_mismatch_evaluated": False,
        "total_evaluated": total_evaluated,
        "accuracy_pct": accuracy_pct,
        "evaluated_at": ref_now.isoformat(),
    }


def _entity_export_rows(
    category: str,
    entities: Sequence[Any],
) -> list[tuple[str, str, str, str, str]]:
    rows: list[tuple[str, str, str, str, str]] = []
    for entity in entities:
        last_seen = _parse_utc_datetime(_get_field(entity, "last_seen_at"))
        rows.append(
            (
                category,
                str(_get_field(entity, "id", "") or ""),
                str(_get_field(entity, "entity_type", "") or ""),
                str(_get_field(entity, "name", "") or ""),
                last_seen.isoformat() if last_seen is not None else "",
            )
        )
    return rows


def build_cmdb_accuracy_csv_bytes(
    report: Mapping[str, Any],
    *,
    monitored_missing_from_cmdb: Sequence[Any] = (),
    cmdb_unmonitored: Sequence[Any] = (),
    tenant_id: str | None = None,
) -> bytes:
    """Export CMDB accuracy report as formula-safe UTF-8 CSV via ``pdf_writer.build_csv_bytes``."""
    headers = ("category", "entity_id", "entity_type", "name", "last_seen_at")
    rows: list[tuple[str, str, str, str, str]] = []
    rows.extend(_entity_export_rows("missing_from_cmdb", monitored_missing_from_cmdb))
    rows.extend(_entity_export_rows("unmonitored_in_cmdb", cmdb_unmonitored))

    accuracy_display = (
        f"{report['accuracy_pct']}%" if report.get("accuracy_pct") is not None else "N/A"
    )
    mismatch_display = (
        str(report["attribute_mismatch_count"])
        if report.get("attribute_mismatch_count") is not None
        else "unevaluated"
    )
    metadata = [
        f"Zenvora CMDB Accuracy Report (tenant={tenant_id or 'unknown'})",
        (
            f"matched={report.get('matched_count', 0)}, "
            f"missing_from_cmdb={report.get('missing_from_cmdb_count', 0)}, "
            f"unmonitored_in_cmdb={report.get('unmonitored_in_cmdb_count', 0)}, "
            f"stale={report.get('stale_count', 0)}, "
            f"attribute_mismatch={mismatch_display}, "
            f"total_evaluated={report.get('total_evaluated', 0)}, "
            f"accuracy_pct={accuracy_display}"
        ),
    ]
    return build_csv_bytes(headers, rows, metadata_comments=metadata)


def build_cmdb_accuracy_pdf_bytes(
    report: Mapping[str, Any],
    *,
    monitored_missing_from_cmdb: Sequence[Any] = (),
    cmdb_unmonitored: Sequence[Any] = (),
    tenant_id: str | None = None,
) -> bytes:
    """Export CMDB accuracy report as an offline PDF-1.4 document via ``pdf_writer``."""
    accuracy_display = (
        f"{report['accuracy_pct']}%" if report.get("accuracy_pct") is not None else "N/A"
    )
    mismatch_display = (
        str(report["attribute_mismatch_count"])
        if report.get("attribute_mismatch_count") is not None
        else "Unevaluated"
    )
    summary_pairs = [
        ("Matched CIs", str(report.get("matched_count", 0))),
        ("Missing from CMDB", str(report.get("missing_from_cmdb_count", 0))),
        ("Unmonitored in CMDB", str(report.get("unmonitored_in_cmdb_count", 0))),
        ("Stale Entities", str(report.get("stale_count", 0))),
        ("Attribute Mismatches", mismatch_display),
        ("Total Evaluated", str(report.get("total_evaluated", 0))),
        ("Accuracy", accuracy_display),
    ]
    missing_rows = tuple(
        row[1:] for row in _entity_export_rows("missing_from_cmdb", monitored_missing_from_cmdb)
    )
    unmonitored_rows = tuple(
        row[1:] for row in _entity_export_rows("unmonitored_in_cmdb", cmdb_unmonitored)
    )
    sections = (
        PdfTableSection(
            heading="Monitored Entities Missing from CMDB",
            headers=("Entity ID", "Type", "Name", "Last Seen"),
            rows=missing_rows,
        ),
        PdfTableSection(
            heading="CMDB Entities Unmonitored",
            headers=("Entity ID", "Type", "Name", "Last Seen"),
            rows=unmonitored_rows,
        ),
    )
    evaluated_at = _parse_utc_datetime(report.get("evaluated_at")) or datetime.now(UTC)
    return build_offline_pdf(
        title="CMDB Accuracy Report",
        workspace=f"tenant:{tenant_id}" if tenant_id else "Zenvora",
        generated_at=evaluated_at,
        summary_pairs=summary_pairs,
        sections=sections,
        footer_note="Generated offline by Zenvora CMDB Accuracy Exporter",
    )
