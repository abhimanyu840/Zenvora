import type {
  LabelBudget,
  MappingRule,
  ProfileTestResult,
  ProfileTestSample,
} from './connectionsApi';

const ENV_SECRET_REF_RE = /^env:ZENVORA_[A-Z0-9_]+$/;
const VAULT_KEY_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const JWT_LIKE_RE = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export function detectSecretRefMode(value: string): 'none' | 'vault' | 'env' {
  const trimmed = value.trim();
  if (!trimmed) {
    return 'none';
  }
  if (trimmed.startsWith('env:')) {
    return 'env';
  }
  return 'vault';
}

export function validateSecretRef(rawValue: string): string | null {
  const val = rawValue.trim();
  if (val === '') {
    return null;
  }
  if (val.length > 256) {
    return 'secret_ref must be at most 256 characters';
  }
  if (/\s/.test(val)) {
    return 'secret_ref must not contain whitespace';
  }
  if (val.includes('\\') || val.includes('://') || val.includes('@')) {
    return 'secret_ref must be a pointer key, not a URL or path with backslashes';
  }

  const lowered = val.toLowerCase();
  if (
    lowered.includes('-----begin') ||
    lowered.startsWith('bearer ') ||
    lowered.includes('password=') ||
    lowered.includes('secret=') ||
    lowered.includes('api_key=') ||
    JWT_LIKE_RE.test(val)
  ) {
    return 'secret_ref must be a Vault/env pointer, not an inline secret';
  }

  if (val.startsWith('env:')) {
    if (!ENV_SECRET_REF_RE.test(val)) {
      return 'env secret_ref must match env:ZENVORA_[A-Z0-9_]+';
    }
    return null;
  }

  if (val.startsWith('/') || val.endsWith('/')) {
    return "Vault secret_ref must be a relative key without leading/trailing '/'";
  }

  const segments = val.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..' || !VAULT_KEY_SEGMENT_RE.test(seg)) {
      return 'Vault secret_ref contains invalid or traversal path segment';
    }
  }
  return null;
}

export function validateEndpointUrl(
  rawUrl: string,
  opts: { allowedSchemes?: readonly string[]; allowEmpty?: boolean } = {},
): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return opts.allowEmpty ? null : 'Endpoint URL is required';
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return 'Enter a valid URL (e.g. https://host:8443)';
  }

  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
  const allowedSchemes = opts.allowedSchemes ?? ['http', 'https'];
  if (!allowedSchemes.includes(scheme)) {
    return `URL scheme "${scheme}" is not allowed (expected: ${allowedSchemes.join(', ')})`;
  }

  if (parsed.username || parsed.password) {
    return 'URL must not contain embedded user:pass@ credentials — use Secret Ref instead';
  }

  const rawAuthority = trimmed.slice(parsed.protocol.length + 2).split('/')[0] ?? '';
  if (rawAuthority.includes('@')) {
    return 'URL must not contain @ userinfo in authority — use Secret Ref instead';
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) {
    return 'URL must include a hostname or IP';
  }

  if (
    host === '0.0.0.0' ||
    host.startsWith('169.254.') ||
    host.startsWith('fe80:') ||
    host === 'fd00:ec2::254'
  ) {
    return `Cloud metadata / link-local / unspecified address (${host}) is blocked by SSRF policy`;
  }

  return null;
}

function extractPath(obj: unknown, path: string): unknown {
  if (!path) {
    return obj;
  }
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (cur !== null && typeof cur === 'object' && !Array.isArray(cur)) {
      const record = cur as Record<string, unknown>;
      if (Object.prototype.hasOwnProperty.call(record, part)) {
        cur = record[part];
        continue;
      }
      return undefined;
    }
    if (Array.isArray(cur) && /^\d+$/.test(part)) {
      const idx = Number.parseInt(part, 10);
      cur = idx >= 0 && idx < cur.length ? cur[idx] : undefined;
      continue;
    }
    return undefined;
  }
  return cur;
}

function truncateUtf8(value: string, maxBytes: number): { text: string; truncated: boolean } {
  const encoder = new TextEncoder();
  const encoded = encoder.encode(value);
  if (encoded.length <= maxBytes) {
    return { text: value, truncated: false };
  }
  const decoder = new TextDecoder('utf-8', { fatal: false });
  return {
    text: decoder.decode(encoded.slice(0, maxBytes)),
    truncated: true,
  };
}

export function previewMappingRulesLocally(
  rules: MappingRule[],
  budget: LabelBudget,
  samplePayload: unknown,
): ProfileTestResult {
  const samples: ProfileTestSample[] = [];
  const warnings: string[] = [];
  const maxLabels = Math.min(Math.max(budget.max_labels || 16, 1), 16);
  const maxValueBytes = Math.min(Math.max(budget.max_value_bytes || 128, 16), 128);

  for (const rule of rules) {
    const itemsRaw = rule.array_path
      ? extractPath(samplePayload, rule.array_path)
      : samplePayload;
    if (itemsRaw === undefined || itemsRaw === null) {
      warnings.push(`Rule '${rule.metric_name}': array_path '${rule.array_path}' matched nothing`);
      continue;
    }

    const items = Array.isArray(itemsRaw) ? itemsRaw : [itemsRaw];
    const bounded = items.slice(0, 200);

    for (let idx = 0; idx < bounded.length; idx += 1) {
      const item = bounded[idx];
      const rawVal = extractPath(item, rule.value_expr);
      if (rawVal === undefined || rawVal === null || typeof rawVal === 'boolean') {
        warnings.push(
          `Rule '${rule.metric_name}' item[${idx}]: value_expr '${rule.value_expr}' not numeric`,
        );
        continue;
      }

      const numVal = typeof rawVal === 'number' ? rawVal : Number(rawVal);
      if (!Number.isFinite(numVal)) {
        warnings.push(
          `Rule '${rule.metric_name}' item[${idx}]: non-numeric value '${String(rawVal)}'`,
        );
        continue;
      }

      const labels: Record<string, string> = {};
      for (const [k, vPath] of Object.entries(rule.labels)) {
        if (Object.keys(labels).length >= maxLabels) {
          warnings.push(`Rule '${rule.metric_name}': label budget max_labels=${maxLabels} reached`);
          break;
        }
        const lv = extractPath(item, vPath);
        if (lv !== undefined && lv !== null) {
          const { text, truncated } = truncateUtf8(String(lv), maxValueBytes);
          if (truncated) {
            warnings.push(
              `Rule '${rule.metric_name}' label '${k}': truncated to ${maxValueBytes}B`,
            );
          }
          labels[k] = text;
        }
      }

      const ts = rule.timestamp_path ? extractPath(item, rule.timestamp_path) ?? null : null;
      samples.push({
        metric_name: rule.metric_name,
        unit: rule.unit,
        kind: rule.kind,
        value: numVal,
        timestamp: ts,
        labels,
      });
    }
  }

  return { samples, warnings };
}
