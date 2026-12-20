"""Zero-dependency pure-Python offline PDF-1.4 and formula-safe CSV writer.

[HUMAN REVIEW] Security-sensitive document generation:
- Zero external libraries and zero network calls (100% air-gapped / offline).
- Escapes PDF string metacharacters (\\, (, )) and strips control bytes (< 0x20, 0x7F)
  so untrusted hostnames, labels, or incident titles cannot inject PDF operators.
- Neutralizes spreadsheet formula prefixes (=, +, -, @, tab, CR) in CSV cells.
- Enforces hard resource caps (MAX_REPORT_BYTES = 2 MiB, MAX_REPORT_ROWS = 5000).
"""

from __future__ import annotations

import csv
import io
import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

MAX_REPORT_BYTES: int = 2 * 1024 * 1024  # 2 MiB hard cap (AGENTS.md bounded resources)
MAX_REPORT_ROWS: int = 5000

FORMULA_PREFIX_RE = re.compile(r"^[=+\-@\t\r]")

_UNICODE_ASCII_MAP: dict[int, str] = {
    0x2013: "-",  # en dash
    0x2014: "--",  # em dash
    0x2018: "'",  # left single quote
    0x2019: "'",  # right single quote
    0x201C: '"',  # left double quote
    0x201D: '"',  # right double quote
    0x2022: "*",  # bullet
    0x2026: "...",  # ellipsis
    0x00A0: " ",  # non-breaking space
}

# Letter page geometry (points: 72 pt = 1 inch)
_PAGE_WIDTH = 612
_PAGE_HEIGHT = 792
_MARGIN_X = 48
_TOP_Y = 744
_BOTTOM_Y = 64
_FOOTER_Y = 36
_MONO_CHAR_WIDTH_BUDGET = 94  # Courier 8.5pt (~5.1pt/char) fits comfortably in 516pt


@dataclass(frozen=True)
class PdfTableSection:
    """Tabular section rendered inside an offline PDF-1.4 report."""

    heading: str
    headers: tuple[str, ...]
    rows: tuple[tuple[str, ...], ...]
    notes: tuple[str, ...] = ()


def sanitize_csv_cell(value: Any) -> str:
    """Convert a cell to UTF-8 text and neutralize spreadsheet formula injection.

    [HUMAN REVIEW] Neutralizes leading =, +, -, @, tab (\\t), and CR (\\r) by
    prefixing with a single quote (').
    """
    if value is None:
        return ""
    text = str(value)
    needs_prefix = bool(FORMULA_PREFIX_RE.match(text))
    text = text.replace("\r\n", "\n").replace("\r", " ")
    if not needs_prefix and FORMULA_PREFIX_RE.match(text):
        needs_prefix = True
    if needs_prefix:
        return "'" + text
    return text


def build_csv_bytes(
    headers: Sequence[str],
    rows: Sequence[Sequence[Any]],
    metadata_comments: Sequence[str] = (),
) -> bytes:
    """Serialize headers, rows, and optional metadata comments to RFC-4180 UTF-8 CSV."""
    capped_rows = list(rows[:MAX_REPORT_ROWS])
    truncated = len(rows) > MAX_REPORT_ROWS

    def _render(active_rows: list[Sequence[Any]], was_truncated: bool) -> bytes:
        buf = io.StringIO()
        for comment in metadata_comments:
            clean_comment = sanitize_csv_cell(comment).replace("\n", " ")
            buf.write(f"# {clean_comment}\r\n")
        if was_truncated:
            buf.write(
                f"# Report truncated to {len(active_rows)} of {len(rows)} rows "
                "to stay within offline export limits.\r\n"
            )
        writer = csv.writer(buf, lineterminator="\r\n", quoting=csv.QUOTE_MINIMAL)
        writer.writerow([sanitize_csv_cell(h) for h in headers])
        for row in active_rows:
            writer.writerow([sanitize_csv_cell(cell) for cell in row])
        return buf.getvalue().encode("utf-8")

    output = _render(capped_rows, truncated)
    while len(output) > MAX_REPORT_BYTES and capped_rows:
        capped_rows = capped_rows[: max(1, len(capped_rows) // 2)]
        output = _render(capped_rows, True)
        if len(capped_rows) == 1 and len(output) > MAX_REPORT_BYTES:
            capped_rows = []
            output = _render(capped_rows, True)
            break
    return output


def escape_pdf_text(text: Any) -> str:
    """Sanitize and escape arbitrary text for safe embedding inside PDF literal strings.

    [HUMAN REVIEW] Strips ASCII control bytes (< 0x20 and 0x7F), maps non-ASCII to
    ASCII-safe characters, and escapes \\, (, ) so content streams cannot be injected.
    """
    if text is None:
        return ""
    raw = str(text).translate(_UNICODE_ASCII_MAP)
    raw = raw.replace("\r\n", " ").replace("\r", " ").replace("\n", " ").replace("\t", " ")
    out_chars: list[str] = []
    for ch in raw:
        code = ord(ch)
        if code < 0x20 or code == 0x7F:
            continue
        if code > 0x7E:
            out_chars.append("?")
        elif ch == "\\":
            out_chars.append("\\\\")
        elif ch == "(":
            out_chars.append("\\(")
        elif ch == ")":
            out_chars.append("\\)")
        else:
            out_chars.append(ch)
    return "".join(out_chars)


def _sanitize_plain(text: Any) -> str:
    """Normalize text to printable ASCII prior to column width measurement."""
    if text is None:
        return ""
    raw = str(text).translate(_UNICODE_ASCII_MAP)
    raw = raw.replace("\r\n", " ").replace("\r", " ").replace("\n", " ").replace("\t", " ")
    return "".join(
        "?" if ord(ch) > 0x7E else ch
        for ch in raw
        if 0x20 <= ord(ch) <= 0x7E or ord(ch) > 0x7E
    )


def _wrap_text(text: str, width: int) -> list[str]:
    clean = _sanitize_plain(text).strip()
    if not clean:
        return [""]
    words = clean.split(" ")
    lines: list[str] = []
    current = ""
    for word in words:
        if len(word) > width:
            if current:
                lines.append(current)
                current = ""
            for idx in range(0, len(word), width):
                lines.append(word[idx : idx + width])
            continue
        candidate = f"{current} {word}".strip() if current else word
        if len(candidate) <= width:
            current = candidate
        else:
            if current:
                lines.append(current)
            current = word
    if current:
        lines.append(current)
    return lines or [""]


def _format_table_row(cells: Sequence[Any], col_widths: Sequence[int]) -> str:
    parts: list[str] = []
    for idx, width in enumerate(col_widths):
        raw = _sanitize_plain(cells[idx]) if idx < len(cells) else ""
        if len(raw) > width:
            raw = raw[: max(1, width - 3)] + "..." if width > 3 else raw[:width]
        parts.append(raw.ljust(width))
    return " | ".join(parts)


def _compute_col_widths(headers: Sequence[str], rows: Sequence[Sequence[Any]]) -> list[int]:
    col_count = max(1, len(headers))
    separators_width = 3 * (col_count - 1)
    budget = max(col_count * 6, _MONO_CHAR_WIDTH_BUDGET - separators_width)

    desired: list[int] = []
    for col_idx in range(col_count):
        max_len = len(_sanitize_plain(headers[col_idx])) if col_idx < len(headers) else 4
        for row in rows[:50]:
            if col_idx < len(row):
                max_len = max(max_len, len(_sanitize_plain(row[col_idx])))
        desired.append(max(6, min(max_len, 42)))

    total_desired = sum(desired)
    if total_desired <= budget:
        return desired

    scaled = [max(6, int(w * budget / total_desired)) for w in desired]
    while sum(scaled) > budget:
        widest = max(range(col_count), key=lambda i: scaled[i])
        if scaled[widest] <= 6:
            break
        scaled[widest] -= 1
    return scaled


def _build_pdf_document(page_streams: Sequence[bytes]) -> bytes:
    """Assemble valid PDF-1.4 bytes with exact xref byte offsets and trailer."""
    # Object numbering:
    # 1: Catalog
    # 2: Pages
    # 3: Font /F1 (/Helvetica)
    # 4: Font /F2 (/Helvetica-Bold)
    # 5: Font /F3 (/Courier)
    # 6, 7, ...: alternating Content stream & Page objects per page
    objects: list[bytes] = []
    page_obj_ids: list[int] = []
    next_id = 6
    for _ in page_streams:
        page_obj_ids.append(next_id + 1)
        next_id += 2

    kids_str = " ".join(f"{pid} 0 R" for pid in page_obj_ids)
    objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    objects.append(
        f"<< /Type /Pages /Kids [{kids_str}] /Count {len(page_obj_ids)} >>".encode("ascii")
    )
    objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>")
    objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>")

    for idx, stream_bytes in enumerate(page_streams):
        content_id = 6 + idx * 2
        objects.append(
            f"<< /Length {len(stream_bytes)} >>\nstream\n".encode("ascii")
            + stream_bytes
            + b"\nendstream"
        )
        objects.append(
            (
                f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {_PAGE_WIDTH} {_PAGE_HEIGHT}] "
                f"/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> "
                f"/Contents {content_id} 0 R >>"
            ).encode("ascii")
        )

    out = bytearray()
    out.extend(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")

    offsets: list[int] = [0]
    for obj_num, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out.extend(f"{obj_num} 0 obj\n".encode("ascii"))
        out.extend(body)
        out.extend(b"\nendobj\n")

    xref_offset = len(out)
    total_objs = len(objects) + 1
    out.extend(b"xref\n")
    out.extend(f"0 {total_objs}\n".encode("ascii"))
    out.extend(b"0000000000 65535 f \n")
    for offset in offsets[1:]:
        out.extend(f"{offset:010d} 00000 n \n".encode("ascii"))

    out.extend(
        (
            f"trailer\n<< /Size {total_objs} /Root 1 0 R >>\n"
            f"startxref\n{xref_offset}\n%%EOF\n"
        ).encode("ascii")
    )
    return bytes(out)


def _render_pdf_pages(
    title: str,
    workspace: str,
    generated_str: str,
    summary_pairs: Sequence[tuple[str, str]],
    sections: Sequence[PdfTableSection],
    footer_note: str,
    truncation_notice: str | None = None,
) -> bytes:
    """Layout lines across multi-page Letter streams and compile to PDF-1.4 bytes."""
    pages: list[list[str]] = []
    current_ops: list[str] = []
    cursor_y = _TOP_Y

    def _add_text(x: int, y: int, font: str, size: float, text: str) -> None:
        escaped = escape_pdf_text(text)
        current_ops.append(f"BT /{font} {size:.1f} Tf {x} {y} Td ({escaped}) Tj ET")

    def _add_rule(y: int) -> None:
        current_ops.append(f"0.5 w {_MARGIN_X} {y} m {_PAGE_WIDTH - _MARGIN_X} {y} l S")

    def _start_page(first: bool) -> None:
        nonlocal current_ops, cursor_y
        if current_ops:
            pages.append(current_ops)
        current_ops = []
        cursor_y = _TOP_Y
        if first:
            _add_text(_MARGIN_X, cursor_y, "F2", 16.0, title)
            cursor_y -= 18
            _add_text(
                _MARGIN_X,
                cursor_y,
                "F1",
                9.0,
                f"Workspace: {workspace}  |  Generated: {generated_str}",
            )
            cursor_y -= 10
            _add_rule(cursor_y)
            cursor_y -= 16
        else:
            _add_text(_MARGIN_X, cursor_y, "F2", 10.0, f"{title} -- {workspace}")
            cursor_y -= 8
            _add_rule(cursor_y)
            cursor_y -= 16

    def _ensure_space(needed_pt: int) -> None:
        if cursor_y - needed_pt < _BOTTOM_Y:
            _start_page(first=False)

    _start_page(first=True)

    if summary_pairs:
        _add_text(_MARGIN_X, cursor_y, "F2", 11.0, "Summary")
        cursor_y -= 15
        for label, value in summary_pairs:
            _ensure_space(14)
            _add_text(_MARGIN_X + 8, cursor_y, "F1", 9.5, f"{label}: {value}")
            cursor_y -= 13
        cursor_y -= 6

    if truncation_notice:
        _ensure_space(16)
        _add_text(_MARGIN_X, cursor_y, "F2", 9.0, truncation_notice)
        cursor_y -= 16

    for section in sections:
        _ensure_space(44)
        _add_text(_MARGIN_X, cursor_y, "F2", 12.0, section.heading)
        cursor_y -= 16

        if section.headers:
            col_widths = _compute_col_widths(section.headers, section.rows)
            header_line = _format_table_row(section.headers, col_widths)
            divider_line = "-+-".join("-" * w for w in col_widths)

            _ensure_space(28)
            _add_text(_MARGIN_X, cursor_y, "F3", 8.5, header_line)
            cursor_y -= 12
            _add_text(_MARGIN_X, cursor_y, "F3", 8.5, divider_line)
            cursor_y -= 13

            if not section.rows:
                _ensure_space(14)
                _add_text(_MARGIN_X, cursor_y, "F1", 9.0, "No rows available.")
                cursor_y -= 14
            else:
                for row in section.rows:
                    if cursor_y - 13 < _BOTTOM_Y:
                        _start_page(first=False)
                        _add_text(_MARGIN_X, cursor_y, "F2", 10.0, f"{section.heading} (cont.)")
                        cursor_y -= 14
                        _add_text(_MARGIN_X, cursor_y, "F3", 8.5, header_line)
                        cursor_y -= 12
                        _add_text(_MARGIN_X, cursor_y, "F3", 8.5, divider_line)
                        cursor_y -= 13
                    _add_text(_MARGIN_X, cursor_y, "F3", 8.5, _format_table_row(row, col_widths))
                    cursor_y -= 13

        for note in section.notes:
            for wrapped in _wrap_text(note, 92):
                _ensure_space(13)
                _add_text(_MARGIN_X, cursor_y, "F1", 8.5, wrapped)
                cursor_y -= 12

        cursor_y -= 10

    if current_ops:
        pages.append(current_ops)

    total_pages = max(1, len(pages))
    final_streams: list[bytes] = []
    for page_idx, ops in enumerate(pages, start=1):
        footer_left = escape_pdf_text(footer_note)
        footer_right = escape_pdf_text(f"Page {page_idx} of {total_pages}")
        page_ops = list(ops)
        page_ops.append(
            f"0.5 w {_MARGIN_X} {_FOOTER_Y + 12} m "
            f"{_PAGE_WIDTH - _MARGIN_X} {_FOOTER_Y + 12} l S"
        )
        page_ops.append(f"BT /F1 8.0 Tf {_MARGIN_X} {_FOOTER_Y} Td ({footer_left}) Tj ET")
        page_ops.append(
            f"BT /F1 8.0 Tf {_PAGE_WIDTH - _MARGIN_X - 64} {_FOOTER_Y} Td ({footer_right}) Tj ET"
        )
        final_streams.append("\n".join(page_ops).encode("ascii"))

    return _build_pdf_document(final_streams)


def build_offline_pdf(
    title: str,
    workspace: str,
    generated_at: datetime | None,
    summary_pairs: Sequence[tuple[str, str]],
    sections: Sequence[PdfTableSection],
    footer_note: str = "Generated offline by Zenvora",
) -> bytes:
    """Build a valid multi-page offline PDF-1.4 document with zero external dependencies."""
    ts = generated_at if generated_at is not None else datetime.now(UTC)
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=UTC)
    generated_str = ts.astimezone(UTC).strftime("%Y-%m-%d %H:%M:%S UTC")

    # Enforce MAX_REPORT_ROWS cap across all sections up front.
    remaining = MAX_REPORT_ROWS
    capped_sections: list[PdfTableSection] = []
    truncated = False
    for sec in sections:
        if len(sec.rows) > remaining:
            capped_sections.append(
                PdfTableSection(
                    heading=sec.heading,
                    headers=sec.headers,
                    rows=sec.rows[:remaining],
                    notes=sec.notes,
                )
            )
            remaining = 0
            truncated = True
        else:
            capped_sections.append(sec)
            remaining -= len(sec.rows)

    notice = (
        "Report truncated to stay within 2 MiB offline limit" if truncated else None
    )
    pdf_bytes = _render_pdf_pages(
        title=title,
        workspace=workspace,
        generated_str=generated_str,
        summary_pairs=summary_pairs,
        sections=capped_sections,
        footer_note=footer_note,
        truncation_notice=notice,
    )

    if len(pdf_bytes) <= MAX_REPORT_BYTES:
        return pdf_bytes

    # Progressively trim rows per section until within MAX_REPORT_BYTES.
    max_rows_per_section = max((len(s.rows) for s in capped_sections), default=0)
    while len(pdf_bytes) > MAX_REPORT_BYTES and max_rows_per_section > 0:
        max_rows_per_section = max_rows_per_section // 2
        trimmed = [
            PdfTableSection(
                heading=s.heading,
                headers=s.headers,
                rows=s.rows[:max_rows_per_section],
                notes=s.notes,
            )
            for s in capped_sections
        ]
        pdf_bytes = _render_pdf_pages(
            title=title,
            workspace=workspace,
            generated_str=generated_str,
            summary_pairs=summary_pairs,
            sections=trimmed,
            footer_note=footer_note,
            truncation_notice="Report truncated to stay within 2 MiB offline limit",
        )
    return pdf_bytes
