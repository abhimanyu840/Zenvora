import type { LogEntry, LogLevel, LogsWindow } from './logsApi';

export const SAFE_ID_RE = /^[a-zA-Z0-9._:@/-]{1,128}$/;

const VALID_LEVELS = new Set<LogLevel>(['FATAL', 'ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE']);
const VALID_WINDOWS = new Set<LogsWindow>(['15m', '1h', '6h', '24h', 'custom']);

export interface ParsedLogsHashParams {
  hostFilter?: string;
  severities?: LogLevel[];
  serviceFilter?: string;
  sourceFilter?: string;
  search?: string;
  window?: LogsWindow;
  start?: string;
  end?: string;
}

export interface LogsHashFilterInput {
  hostFilter?: string;
  severities?: LogLevel[];
  serviceFilter?: string;
  sourceFilter?: string;
  search?: string;
  window?: LogsWindow;
  start?: string | null;
  end?: string | null;
}

function sanitizeIdentifier(raw: string | null): string | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed || !SAFE_ID_RE.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

function sanitizeIsoTimestamp(raw: string | null): string | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed || !SAFE_ID_RE.test(trimmed)) {
    return undefined;
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) {
    return undefined;
  }
  return trimmed;
}

/**
 * Parse and validate URL hash query parameters for `#/logs?...` (T-28-06).
 * Accepts either a full hash (`#/logs?host=web-01`) or a query string (`?host=web-01`).
 */
export function parseLogsHashParams(hashSearch: string): ParsedLogsHashParams {
  const qIdx = hashSearch.indexOf('?');
  const rawQuery = qIdx >= 0 ? hashSearch.slice(qIdx + 1) : hashSearch.replace(/^\?/, '');
  if (!rawQuery) {
    return {};
  }

  const params = new URLSearchParams(rawQuery);
  const result: ParsedLogsHashParams = {};

  const host = sanitizeIdentifier(params.get('host'));
  if (host) {
    result.hostFilter = host;
  }

  const service = sanitizeIdentifier(params.get('service'));
  if (service) {
    result.serviceFilter = service;
  }

  const source = sanitizeIdentifier(params.get('source'));
  if (source) {
    result.sourceFilter = source;
  }

  const sevRaw = params.get('severity');
  if (sevRaw) {
    const parsedSevs = sevRaw
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter((s): s is LogLevel => VALID_LEVELS.has(s as LogLevel));
    if (parsedSevs.length > 0) {
      result.severities = Array.from(new Set(parsedSevs));
    }
  }

  const search = params.get('search')?.trim();
  if (search) {
    result.search = search.slice(0, 256);
  }

  const win = params.get('window')?.trim();
  if (win && VALID_WINDOWS.has(win as LogsWindow)) {
    result.window = win as LogsWindow;
  }

  const start = sanitizeIsoTimestamp(params.get('start'));
  const end = sanitizeIsoTimestamp(params.get('end'));
  if (start) {
    result.start = start;
  }
  if (end) {
    result.end = end;
  }
  if ((start || end) && !result.window) {
    result.window = 'custom';
  }

  return result;
}

export function buildLogsHashQuery(filters: LogsHashFilterInput): string {
  const qs = new URLSearchParams();

  if (filters.hostFilter?.trim()) {
    qs.set('host', filters.hostFilter.trim());
  }
  if (filters.severities && filters.severities.length > 0) {
    qs.set('severity', filters.severities.join(','));
  }
  if (filters.serviceFilter?.trim()) {
    qs.set('service', filters.serviceFilter.trim());
  }
  if (filters.sourceFilter?.trim()) {
    qs.set('source', filters.sourceFilter.trim());
  }
  if (filters.search?.trim()) {
    qs.set('search', filters.search.trim());
  }
  if (filters.window && filters.window !== '1h') {
    qs.set('window', filters.window);
  }
  if (filters.start?.trim()) {
    qs.set('start', filters.start.trim());
  }
  if (filters.end?.trim()) {
    qs.set('end', filters.end.trim());
  }

  const query = qs.toString();
  return query ? `#/logs?${query}` : '#/logs';
}

/**
 * Sanitize a CSV cell against spreadsheet formula injection (T-28-07)
 * and escape quotes per RFC-4180.
 */
export function sanitizeCsvCell(value: string): string {
  const neutralized = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function buildLogsCsv(entries: LogEntry[]): string {
  const rows: string[] = ['timestamp,host_id,severity,source,service,body,attributes'];
  for (const entry of entries) {
    const service =
      entry.service ?? entry.attributes?.['service.name'] ?? entry.attributes?.service ?? '';
    const attrs = entry.attributes ? JSON.stringify(entry.attributes) : '';
    rows.push(
      [
        sanitizeCsvCell(entry.timestamp ?? ''),
        sanitizeCsvCell(entry.host_id ?? ''),
        sanitizeCsvCell(entry.severity ?? ''),
        sanitizeCsvCell(entry.source ?? ''),
        sanitizeCsvCell(service),
        sanitizeCsvCell(entry.body ?? ''),
        sanitizeCsvCell(attrs),
      ].join(','),
    );
  }
  return rows.join('\n');
}

export function buildLogsJsonl(entries: LogEntry[]): string {
  return entries.map((entry) => JSON.stringify(entry)).join('\n');
}

export interface HighlightPart {
  text: string;
  match: boolean;
}

/**
 * Case-insensitive literal substring splitter for safe `<mark>` rendering
 * without regex injection or `dangerouslySetInnerHTML`.
 */
export function splitHighlightParts(text: string, query: string): HighlightPart[] {
  if (!text) {
    return [];
  }
  const needle = query.trim();
  if (!needle) {
    return [{ text, match: false }];
  }

  const haystackLower = text.toLowerCase();
  const needleLower = needle.toLowerCase();
  const parts: HighlightPart[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const idx = haystackLower.indexOf(needleLower, cursor);
    if (idx === -1) {
      parts.push({ text: text.slice(cursor), match: false });
      break;
    }
    if (idx > cursor) {
      parts.push({ text: text.slice(cursor, idx), match: false });
    }
    parts.push({ text: text.slice(idx, idx + needle.length), match: true });
    cursor = idx + needle.length;
  }

  return parts;
}

export const AGENT_LOG_SETUP_SNIPPET = `# Zenvora Agent log collection (systemd / env)
ZENVORA_LOG_PATHS=/var/log/syslog,/var/log/auth.log
ZENVORA_ALLOWED_LOG_ROOTS=/var/log
ZENVORA_SYSLOG_ADDR=127.0.0.1:514`;

export const OTLP_LOG_SETUP_SNIPPET = `# OTLP HTTP log ingestion (Gateway :4318)
curl -X POST http://<gateway-host>:4318/v1/logs \\
  -H "Authorization: Bearer <ingest-token>" \\
  -H "Content-Type: application/json" \\
  -d '{"resourceLogs":[]}'`;
