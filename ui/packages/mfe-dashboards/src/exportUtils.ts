import { formatNumber } from '@zenvora/shell';

export const DEFAULT_EXPORT_ROW_LIMIT = 1000;

/**
 * Matches leading spreadsheet formula trigger characters that could cause
 * CSV formula injection in Excel, LibreOffice Calc, or Google Sheets.
 * [HUMAN REVIEW] Security mitigation for T-34-13.
 */
export const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export interface ExportResult {
  ok: boolean;
  filename: string;
  exportedCount: number;
  totalCount: number;
  truncated: boolean;
  warning: string | null;
}

export interface ExportBuildOptions {
  rowLimit?: number;
  demoData?: boolean;
}

export interface CsvBuildOutput {
  content: string;
  exportedCount: number;
  totalCount: number;
  truncated: boolean;
  warning: string | null;
}

export interface JsonExportEnvelope {
  title: string;
  exported_at: string;
  demo_data: boolean;
  row_limit: number;
  total_rows: number;
  exported_rows: number;
  truncated: boolean;
  warning: string | null;
  rows: Record<string, unknown>[];
}

export interface JsonBuildOutput {
  payload: JsonExportEnvelope;
  content: string;
  exportedCount: number;
  totalCount: number;
  truncated: boolean;
  warning: string | null;
}

export interface ChartPngExportable {
  getDataURL?: (opts: {
    type: 'png';
    pixelRatio: number;
    backgroundColor: string;
  }) => string;
}

export function sanitizeFilename(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[\\/:*?"<>|\u0000-\u001F]+/g, '-')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return cleaned.length > 0 ? cleaned.slice(0, 80) : 'dashboard-export';
}

function normalizeRowLimit(rowLimit?: number): number {
  if (typeof rowLimit !== 'number' || !Number.isFinite(rowLimit) || rowLimit < 1) {
    return DEFAULT_EXPORT_ROW_LIMIT;
  }
  return Math.floor(rowLimit);
}

function buildTruncationWarning(exportedCount: number, totalCount: number): string {
  return `Export capped at ${formatNumber(exportedCount)} of ${formatNumber(totalCount)} rows. Narrow your time range or filters to export all rows.`;
}

/**
 * Neutralizes spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`)
 * and applies RFC-4180 CSV escaping.
 */
export function sanitizeCsvCell(value: unknown): string {
  let str: string;
  if (value === null || value === undefined) {
    str = '';
  } else if (typeof value === 'string') {
    str = value;
  } else if (typeof value === 'number' || typeof value === 'boolean') {
    str = String(value);
  } else {
    try {
      str = JSON.stringify(value) ?? '';
    } catch {
      str = String(value);
    }
  }

  const safe = FORMULA_PREFIX_RE.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildCsvContent(
  headers: readonly string[],
  rows: ReadonlyArray<Record<string, unknown> | readonly unknown[]>,
  options?: ExportBuildOptions,
): CsvBuildOutput {
  const limit = normalizeRowLimit(options?.rowLimit);
  const totalCount = rows.length;
  const truncated = totalCount > limit;
  const sliced = truncated ? rows.slice(0, limit) : rows;
  const exportedCount = sliced.length;
  const warning = truncated ? buildTruncationWarning(exportedCount, totalCount) : null;

  const lines: string[] = [];
  lines.push(headers.map((header) => sanitizeCsvCell(header)).join(','));

  for (const row of sliced) {
    if (Array.isArray(row)) {
      const cells = headers.map((_, idx) => sanitizeCsvCell(row[idx]));
      lines.push(cells.join(','));
    } else {
      const record = row as Record<string, unknown>;
      const cells = headers.map((header) => sanitizeCsvCell(record[header]));
      lines.push(cells.join(','));
    }
  }

  return {
    content: lines.join('\r\n'),
    exportedCount,
    totalCount,
    truncated,
    warning,
  };
}

export function buildJsonExportPayload(
  widgetTitle: string,
  rows: ReadonlyArray<Record<string, unknown>>,
  options?: ExportBuildOptions,
): JsonBuildOutput {
  const limit = normalizeRowLimit(options?.rowLimit);
  const totalCount = rows.length;
  const truncated = totalCount > limit;
  const sliced = (truncated ? rows.slice(0, limit) : rows).map((r) => ({ ...r }));
  const exportedCount = sliced.length;
  const warning = truncated ? buildTruncationWarning(exportedCount, totalCount) : null;

  const payload: JsonExportEnvelope = {
    title: widgetTitle,
    exported_at: new Date().toISOString(),
    demo_data: Boolean(options?.demoData),
    row_limit: limit,
    total_rows: totalCount,
    exported_rows: exportedCount,
    truncated,
    warning,
    rows: sliced,
  };

  return {
    payload,
    content: JSON.stringify(payload, null, 2),
    exportedCount,
    totalCount,
    truncated,
    warning,
  };
}

export function triggerBlobDownload(
  filename: string,
  content: string | Blob,
  mimeType: string,
): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    return false;
  }
  if (typeof URL.createObjectURL !== 'function') {
    return false;
  }
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    return true;
  } finally {
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

export function exportRowsToCsv(
  widgetTitle: string,
  headers: readonly string[],
  rows: ReadonlyArray<Record<string, unknown> | readonly unknown[]>,
  options?: ExportBuildOptions,
): ExportResult {
  const filename = `${sanitizeFilename(widgetTitle)}.csv`;
  const built = buildCsvContent(headers, rows, options);
  const ok = triggerBlobDownload(filename, built.content, 'text/csv;charset=utf-8');
  return {
    ok,
    filename,
    exportedCount: built.exportedCount,
    totalCount: built.totalCount,
    truncated: built.truncated,
    warning: built.warning,
  };
}

export function exportRowsToJson(
  widgetTitle: string,
  rows: ReadonlyArray<Record<string, unknown>>,
  options?: ExportBuildOptions,
): ExportResult {
  const filename = `${sanitizeFilename(widgetTitle)}.json`;
  const built = buildJsonExportPayload(widgetTitle, rows, options);
  const ok = triggerBlobDownload(filename, built.content, 'application/json;charset=utf-8');
  return {
    ok,
    filename,
    exportedCount: built.exportedCount,
    totalCount: built.totalCount,
    truncated: built.truncated,
    warning: built.warning,
  };
}

export function exportChartToPng(
  chartInstance: ChartPngExportable | null,
  filename: string,
  theme: 'dark' | 'light',
): ExportResult {
  const safeName = `${sanitizeFilename(filename)}.png`;
  if (!chartInstance?.getDataURL || typeof document === 'undefined') {
    return {
      ok: false,
      filename: safeName,
      exportedCount: 0,
      totalCount: 0,
      truncated: false,
      warning: 'Chart instance is not ready for PNG export.',
    };
  }
  const dataUrl = chartInstance.getDataURL({
    type: 'png',
    pixelRatio: 2,
    backgroundColor: theme === 'dark' ? '#0B0F17' : '#FFFFFF',
  });
  if (!dataUrl || !dataUrl.startsWith('data:image/png')) {
    return {
      ok: false,
      filename: safeName,
      exportedCount: 0,
      totalCount: 0,
      truncated: false,
      warning: 'Unable to render PNG image from chart.',
    };
  }
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = safeName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  return {
    ok: true,
    filename: safeName,
    exportedCount: 1,
    totalCount: 1,
    truncated: false,
    warning: null,
  };
}
