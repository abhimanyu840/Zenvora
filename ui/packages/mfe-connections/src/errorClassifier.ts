export type ConnectorErrorCause =
  | 'bad credentials'
  | 'TLS'
  | 'firewall'
  | 'rate limit'
  | 'permission'
  | 'unknown';

export interface ClassifiedConnectorError {
  cause: ConnectorErrorCause;
  title: string;
  summary: string;
  remediation: string;
}

export function classifyConnectorError(
  rawError: string | null | undefined,
  httpStatus?: number,
): ClassifiedConnectorError {
  const normalized = (rawError ?? '').trim().toLowerCase();

  if (
    httpStatus === 403 ||
    /\b403\b/.test(normalized) ||
    normalized.includes('forbidden') ||
    normalized.includes('rbac') ||
    normalized.includes('access denied') ||
    normalized.includes('ssrf')
  ) {
    return {
      cause: 'permission',
      title: 'Permission or policy blocked',
      summary:
        rawError?.trim() ||
        'The target or Zenvora SSRF policy rejected this request due to insufficient permissions.',
      remediation:
        'Grant read-only API permissions to the service account or check the private-network allowlist.',
    };
  }

  if (
    httpStatus === 429 ||
    /\b429\b/.test(normalized) ||
    normalized.includes('rate limit') ||
    normalized.includes('too many requests') ||
    normalized.includes('throttl')
  ) {
    return {
      cause: 'rate limit',
      title: 'Rate limit exceeded',
      summary: rawError?.trim() || 'The remote API throttled requests from the collector.',
      remediation:
        'Increase the poll interval in Step 5 or request a higher API quota on the target.',
    };
  }

  if (
    normalized.includes('tls') ||
    normalized.includes('ssl') ||
    normalized.includes('x509') ||
    normalized.includes('certificate') ||
    normalized.includes('handshake')
  ) {
    return {
      cause: 'TLS',
      title: 'TLS / certificate verification failed',
      summary:
        rawError?.trim() ||
        'TLS handshake failed or the server certificate could not be verified.',
      remediation:
        "Check the server's TLS certificate chain or switch TLS mode if using an internal CA.",
    };
  }

  if (
    httpStatus === 401 ||
    /\b401\b/.test(normalized) ||
    normalized.includes('unauthorized') ||
    normalized.includes('invalid token') ||
    normalized.includes('auth') ||
    normalized.includes('noauth')
  ) {
    return {
      cause: 'bad credentials',
      title: 'Authentication failed (bad credentials)',
      summary:
        rawError?.trim() ||
        'The target rejected the credentials referenced by secret_ref.',
      remediation:
        'Verify the Vault/env secret_ref points to valid credentials and rotate if expired.',
    };
  }

  if (
    normalized.includes('econnrefused') ||
    normalized.includes('etimedout') ||
    normalized.includes('timed out') ||
    normalized.includes('unreachable') ||
    normalized.includes('connection refused') ||
    normalized.includes('network')
  ) {
    return {
      cause: 'firewall',
      title: 'Network or firewall unreachable',
      summary:
        rawError?.trim() ||
        'The collector could not establish a TCP connection to the target endpoint.',
      remediation:
        'Confirm the target host/port is reachable from the Zenvora collector and firewall rules allow egress.',
    };
  }

  return {
    cause: 'unknown',
    title: 'Connection check failed',
    summary:
      rawError?.trim() ||
      'The target did not return a healthy response during the probe.',
    remediation:
      'Review the endpoint URL, collector logs, and network reachability, then retry the test.',
  };
}
