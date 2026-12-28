import { useEffect, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';
import { Button } from './Controls';

export type ErrorCause = 'network' | 'permission' | 'not_found' | 'server' | 'unknown';

export interface ErrorPanelErrorLike {
  message: string;
  status?: number;
  requestId?: string;
  causeClass?: string;
  detail?: string;
}

export interface ErrorPanelProps {
  error: ErrorPanelErrorLike | Error | string | null;
  title?: string;
  onRetry?: () => void;
  context?: string;
}

const styles = stylex.create({
  panel: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
    padding: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.statusCrit,
    backgroundColor: tokens.statusCritSoft,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  headerRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    flexWrap: 'wrap',
  },
  titleGroup: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceSm,
    flexWrap: 'wrap',
  },
  headline: {
    margin: 0,
    fontSize: '14px',
    fontWeight: 700,
    color: tokens.textPrimary,
  },
  causeTag: {
    display: 'inline-flex',
    alignItems: 'center',
    paddingBlock: '2px',
    paddingInline: '8px',
    borderRadius: tokens.radiusPill,
    fontSize: '12px',
    fontWeight: 600,
    fontFamily: tokens.fontSans,
    backgroundColor: tokens.bgSurfaceElevated,
    color: tokens.statusCrit,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
  },
  guidance: {
    margin: 0,
    fontSize: '13px',
    lineHeight: 1.5,
    color: tokens.textSecondary,
  },
  metaRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceMd,
    flexWrap: 'wrap',
    marginTop: '2px',
  },
  requestId: {
    fontSize: '12px',
    fontFamily: tokens.fontMono,
    color: tokens.textMuted,
  },
  actions: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceSm,
    flexWrap: 'wrap',
  },
});

const CAUSE_COPY: Record<ErrorCause, { label: string; headline: string; guidance: string }> = {
  network: {
    label: 'Network',
    headline: 'Unable to reach the platform service',
    guidance:
      'Check your network connection and verify that the API gateway is running, then try again.',
  },
  permission: {
    label: 'Permission',
    headline: 'You do not have permission to view this data',
    guidance:
      'Sign in with an account or API token that has access to this workspace, or contact your administrator.',
  },
  not_found: {
    label: 'Not Found',
    headline: 'This data source or resource could not be found',
    guidance:
      'The requested endpoint or resource may not be configured on this server yet. Verify the service version and configuration.',
  },
  server: {
    label: 'Server',
    headline: 'The server encountered an unexpected problem',
    guidance:
      'Wait a moment and retry. If the problem persists, share the request ID and diagnostics with your platform team.',
  },
  unknown: {
    label: 'Error',
    headline: 'Something went wrong while loading this view',
    guidance:
      'Retry the request. If it continues to fail, copy diagnostics and share them with your administrator.',
  },
};

function isValidCause(value: string | undefined): value is ErrorCause {
  return (
    value === 'network' ||
    value === 'permission' ||
    value === 'not_found' ||
    value === 'server' ||
    value === 'unknown'
  );
}

function classifyError(error: ErrorPanelErrorLike | Error | string): {
  cause: ErrorCause;
  requestId?: string;
  detail: string;
} {
  if (typeof error === 'string') {
    const lower = error.toLowerCase();
    const cause: ErrorCause =
      lower.includes('failed to fetch') || lower.includes('network') ? 'network' : 'unknown';
    return { cause, detail: error };
  }

  const errLike = error as ErrorPanelErrorLike;
  const status = typeof errLike.status === 'number' ? errLike.status : undefined;
  const requestId = typeof errLike.requestId === 'string' && errLike.requestId ? errLike.requestId : undefined;
  const detail = errLike.detail ?? errLike.message ?? 'Unknown error';

  if (isValidCause(errLike.causeClass)) {
    return { cause: errLike.causeClass, requestId, detail };
  }

  if (status === 401 || status === 403) {
    return { cause: 'permission', requestId, detail };
  }
  if (status === 404) {
    return { cause: 'not_found', requestId, detail };
  }
  if (status !== undefined && status >= 500) {
    return { cause: 'server', requestId, detail };
  }

  const msgLower = (errLike.message ?? '').toLowerCase();
  if (
    error instanceof TypeError ||
    status === 0 ||
    msgLower.includes('failed to fetch') ||
    msgLower.includes('networkerror') ||
    msgLower.includes('unable to reach')
  ) {
    return { cause: 'network', requestId, detail };
  }

  return { cause: 'unknown', requestId, detail };
}

export function ErrorPanel({ error, title, onRetry, context }: ErrorPanelProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  if (!error) {
    return null;
  }

  const { cause, requestId, detail } = classifyError(error);
  const copy = CAUSE_COPY[cause];
  const displayTitle = title ?? copy.headline;

  async function handleCopyDiagnostics() {
    const payload = JSON.stringify(
      {
        title: displayTitle,
        cause,
        requestId: requestId ?? null,
        context: context ?? null,
        timestamp: new Date().toISOString(),
        detail,
      },
      null,
      2,
    );
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(payload);
      }
      setCopied(true);
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
      timerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors in restricted environments
    }
  }

  return (
    <div role="alert" data-cause={cause} {...stylex.props(styles.panel)}>
      <div {...stylex.props(styles.headerRow)}>
        <div {...stylex.props(styles.titleGroup)}>
          <h3 {...stylex.props(styles.headline)}>{displayTitle}</h3>
          <span {...stylex.props(styles.causeTag)}>{copy.label}</span>
        </div>
      </div>

      <p {...stylex.props(styles.guidance)}>{copy.guidance}</p>

      <div {...stylex.props(styles.metaRow)}>
        <div>
          {requestId ? (
            <span {...stylex.props(styles.requestId)}>Request ID: {requestId}</span>
          ) : null}
        </div>
        <div {...stylex.props(styles.actions)}>
          {onRetry ? (
            <Button type="button" variant="secondary" onClick={onRetry}>
              Retry
            </Button>
          ) : null}
          <Button type="button" variant="secondary" onClick={() => void handleCopyDiagnostics()}>
            {copied ? 'Copied' : 'Copy diagnostics'}
          </Button>
        </div>
      </div>
    </div>
  );
}
