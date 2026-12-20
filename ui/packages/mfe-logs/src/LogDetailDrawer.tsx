import { useEffect, useMemo, useState, type FormEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Button,
  Drawer,
  Input,
  StatusPill,
  TechnicalDetails,
} from '@zenvora/design-system';
import { useI18n, type DataMode } from '@zenvora/shell';
import {
  fetchLogContext,
  revealLogPii,
  type LogContextResult,
  type LogEntry,
} from './logsApi';
import { logsStyles } from './logs.stylex';

export interface LogDetailDrawerProps {
  entry: LogEntry | null;
  onClose: () => void;
  role: string;
  token: string;
  dataMode: DataMode;
}

function severityToTone(sev: string): 'crit' | 'warn' | 'info' | 'neutral' {
  const upper = sev.toUpperCase();
  if (upper === 'FATAL' || upper === 'ERROR') return 'crit';
  if (upper === 'WARN') return 'warn';
  if (upper === 'INFO') return 'info';
  return 'neutral';
}

function canRevealPiiRole(role: string): boolean {
  const normalized = role.trim().toLowerCase();
  return normalized === 'admin' || normalized === 'auditor';
}

function buildMetricsTimeLink(entry: LogEntry): string {
  const parsed = Date.parse(entry.timestamp);
  const qs = new URLSearchParams();
  qs.set('hosts', entry.host_id);
  if (Number.isFinite(parsed)) {
    const startIso = new Date(parsed - 5 * 60 * 1000).toISOString();
    const endIso = new Date(parsed + 5 * 60 * 1000).toISOString();
    qs.set('window', 'custom');
    qs.set('start', startIso);
    qs.set('end', endIso);
  }
  return `#/metrics?${qs.toString()}`;
}

export function LogDetailDrawer({
  entry,
  onClose,
  role,
  token,
  dataMode,
}: LogDetailDrawerProps) {
  const { t } = useI18n();
  const [contextData, setContextData] = useState<LogContextResult | null>(null);
  const [contextLoading, setContextLoading] = useState(false);
  const [contextError, setContextError] = useState<string | null>(null);
  const [copiedKind, setCopiedKind] = useState<'msg' | 'json' | null>(null);

  // Ephemeral local-only PII reveal state (T-28-10: never persisted in Redux or localStorage)
  const [revealFormOpen, setRevealFormOpen] = useState(false);
  const [revealReason, setRevealReason] = useState('');
  const [revealBusy, setRevealBusy] = useState(false);
  const [revealError, setRevealError] = useState<string | null>(null);
  const [revealedBody, setRevealedBody] = useState<string | null>(null);
  const [revealedAttrs, setRevealedAttrs] = useState<Record<string, string> | null>(null);

  useEffect(() => {
    setRevealFormOpen(false);
    setRevealReason('');
    setRevealBusy(false);
    setRevealError(null);
    setRevealedBody(null);
    setRevealedAttrs(null);
    setCopiedKind(null);
    setContextData(null);
    setContextError(null);

    if (!entry) {
      return;
    }

    if (dataMode === 'demo') {
      setContextLoading(false);
      return;
    }

    const controller = new AbortController();
    setContextLoading(true);
    void fetchLogContext(
      {
        host_id: entry.host_id,
        timestamp: entry.timestamp,
        source: entry.source,
        before: 10,
        after: 10,
        window_seconds: 300,
      },
      token,
      controller.signal,
    )
      .then((res) => {
        if (!controller.signal.aborted) {
          setContextData(res);
          setContextLoading(false);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setContextError(err instanceof Error ? err.message : String(err));
          setContextLoading(false);
        }
      });

    return () => controller.abort();
  }, [entry, token, dataMode]);

  const effectiveBody = revealedBody ?? entry?.body ?? '';
  const effectiveAttrs = revealedAttrs ?? entry?.attributes;
  const attrEntries = useMemo(
    () => (effectiveAttrs ? Object.entries(effectiveAttrs) : []),
    [effectiveAttrs],
  );

  const isRedacted = Boolean(entry?.pii_redacted || entry?.attributes_redacted);
  const allowReveal = isRedacted && canRevealPiiRole(role);

  const handleCopy = async (kind: 'msg' | 'json') => {
    if (!entry || !navigator.clipboard?.writeText) {
      return;
    }
    const text =
      kind === 'msg'
        ? effectiveBody
        : JSON.stringify(
            {
              ...entry,
              body: effectiveBody,
              attributes: effectiveAttrs,
            },
            null,
            2,
          );
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKind(kind);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleRevealSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!entry || !allowReveal) {
      return;
    }
    const trimmed = revealReason.trim();
    if (trimmed.length < 5) {
      return;
    }
    setRevealBusy(true);
    setRevealError(null);
    try {
      const res = await revealLogPii(
        {
          host_id: entry.host_id,
          timestamp: entry.timestamp,
          source: entry.source,
          reason: trimmed,
        },
        token,
      );
      setRevealedBody(res.body);
      setRevealedAttrs(res.attributes);
      setRevealFormOpen(false);
    } catch (err) {
      setRevealError(err instanceof Error ? err.message : t('logs.revealDenied'));
    } finally {
      setRevealBusy(false);
    }
  };

  return (
    <Drawer
      open={Boolean(entry)}
      onClose={onClose}
      title={t('logs.drawerTitle')}
      description={entry ? `${entry.host_id} • ${entry.timestamp}` : undefined}
      side="right"
    >
      {entry ? (
        <div {...stylex.props(logsStyles.drawerSection)}>
          <div {...stylex.props(logsStyles.metaRow)}>
            <StatusPill
              tone={severityToTone(entry.severity)}
              label={entry.severity.toUpperCase()}
            />
            {entry.source ? <StatusPill tone="neutral" label={entry.source} /> : null}
            {entry.service ? <StatusPill tone="info" label={entry.service} /> : null}
            {isRedacted ? (
              <span title={t('logs.maskedTooltip')}>
                <StatusPill tone="warn" label={t('logs.maskedBadge')} />
              </span>
            ) : null}
            <a
              href={`#/servers/${encodeURIComponent(entry.host_id)}`}
              {...stylex.props(logsStyles.drawerLink)}
            >
              {entry.host_id}
            </a>
          </div>

          <pre {...stylex.props(logsStyles.drawerMessage)}>{effectiveBody}</pre>

          {revealedBody !== null || revealedAttrs !== null ? (
            <div {...stylex.props(logsStyles.piiRevealedBanner)}>
              {t('logs.revealedBanner')}
            </div>
          ) : null}

          {isRedacted ? (
            <div {...stylex.props(logsStyles.piiBanner)}>
              <div>{t('logs.maskedTooltip')}</div>
              {allowReveal && revealedBody === null ? (
                revealFormOpen ? (
                  <form onSubmit={handleRevealSubmit} {...stylex.props(logsStyles.piiForm)}>
                    <label {...stylex.props(logsStyles.label)}>
                      <span>{t('logs.revealReasonLabel')}</span>
                      <Input
                        aria-label={t('logs.revealReasonLabel')}
                        value={revealReason}
                        onChange={(e) => setRevealReason(e.target.value)}
                        placeholder={t('logs.revealReasonPlaceholder')}
                        minLength={5}
                        required
                      />
                    </label>
                    <div>{t('logs.revealAuditNotice')}</div>
                    {revealError ? (
                      <div {...stylex.props(logsStyles.errorBanner)}>{revealError}</div>
                    ) : null}
                    <div {...stylex.props(logsStyles.actionGroup)}>
                      <Button
                        type="submit"
                        variant="primary"
                        disabled={revealBusy || revealReason.trim().length < 5}
                      >
                        {t('logs.revealConfirm')}
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => setRevealFormOpen(false)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </form>
                ) : (
                  <div>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => setRevealFormOpen(true)}
                    >
                      {t('logs.revealPii')}
                    </Button>
                  </div>
                )
              ) : null}
            </div>
          ) : null}

          <div {...stylex.props(logsStyles.actionGroup)}>
            <Button type="button" variant="secondary" onClick={() => void handleCopy('msg')}>
              {copiedKind === 'msg' ? t('logs.copied') : t('logs.copyMessage')}
            </Button>
            <Button type="button" variant="secondary" onClick={() => void handleCopy('json')}>
              {copiedKind === 'json' ? t('logs.copied') : t('logs.copyJson')}
            </Button>
            <a href={buildMetricsTimeLink(entry)} {...stylex.props(logsStyles.drawerLink)}>
              {t('logs.viewMetricsAtTime')}
            </a>
          </div>

          {attrEntries.length > 0 ? (
            <div {...stylex.props(logsStyles.drawerSection)}>
              <h4 {...stylex.props(logsStyles.sectionHeading)}>{t('logs.attributes')}</h4>
              <table {...stylex.props(logsStyles.attrTable)}>
                <tbody>
                  {attrEntries.map(([k, v]) => (
                    <tr key={k}>
                      <td {...stylex.props(logsStyles.attrCellKey)}>{k}</td>
                      <td {...stylex.props(logsStyles.attrCellVal)}>{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          <div {...stylex.props(logsStyles.drawerSection)}>
            <h4 {...stylex.props(logsStyles.sectionHeading)}>{t('logs.surroundingContext')}</h4>
            {contextLoading ? (
              <span {...stylex.props(logsStyles.mono)}>Loading...</span>
            ) : contextError ? (
              <div {...stylex.props(logsStyles.errorBanner)}>{contextError}</div>
            ) : !contextData ||
              (contextData.before.length === 0 && contextData.after.length === 0) ? (
              <span {...stylex.props(logsStyles.mono)}>{t('logs.noContextLogs')}</span>
            ) : (
              <div {...stylex.props(logsStyles.contextList)}>
                {contextData.before.length > 0 ? (
                  <>
                    <span {...stylex.props(logsStyles.sectionHeading)}>
                      {t('logs.contextBefore')}
                    </span>
                    {contextData.before.map((item, idx) => (
                      <div
                        key={`before-${item.timestamp}-${idx}`}
                        {...stylex.props(logsStyles.contextItem)}
                      >
                        <span {...stylex.props(logsStyles.contextMeta)}>
                          {item.timestamp} [{item.severity}]
                        </span>
                        {item.body}
                      </div>
                    ))}
                  </>
                ) : null}
                {contextData.after.length > 0 ? (
                  <>
                    <span {...stylex.props(logsStyles.sectionHeading)}>
                      {t('logs.contextAfter')}
                    </span>
                    {contextData.after.map((item, idx) => (
                      <div
                        key={`after-${item.timestamp}-${idx}`}
                        {...stylex.props(logsStyles.contextItem)}
                      >
                        <span {...stylex.props(logsStyles.contextMeta)}>
                          {item.timestamp} [{item.severity}]
                        </span>
                        {item.body}
                      </div>
                    ))}
                  </>
                ) : null}
              </div>
            )}
          </div>

          <TechnicalDetails
            summary={t('common.showTechnicalDetails')}
            hideSummary={t('common.hideTechnicalDetails')}
          >
            <div>
              {entry.service === 'zenvora-agent' ? 'Transport: mTLS :9443 · ' : ''}
              Raw record:
            </div>
            <pre {...stylex.props(logsStyles.drawerJson)}>
              {JSON.stringify(
                { ...entry, body: effectiveBody, attributes: effectiveAttrs },
                null,
                2,
              )}
            </pre>
          </TechnicalDetails>
        </div>
      ) : null}
    </Drawer>
  );
}
