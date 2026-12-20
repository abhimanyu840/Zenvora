import { useCallback, useEffect, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import {
  Badge,
  Button,
  Card,
  CardListSkeleton,
  EmptyState,
  ErrorPanel,
  StatusPill,
  TableRegion,
} from '@zenvora/design-system';
import { serializeApiError, useAppDispatch, useAppSelector } from '@zenvora/shell';
import {
  fetchResolutionCandidates,
  mergeEntities,
  rejectResolutionCandidate,
  splitEntityLink,
  undoResolutionCandidate,
  type EntityMergeLink,
  type ResolutionCandidate,
} from '../adminApi';
import {
  setAdminError,
  setResolutionData,
} from '../adminSlice';
import { adminStyles } from '../admin.stylex';

const DEMO_CANDIDATES: ResolutionCandidate[] = [
  {
    id: 'demo-cand-1',
    source_entity_id: 'ent-dt-core-01',
    target_entity_id: 'ent-ag-core-01',
    source_name: 'prod-core-00001 (dynatrace)',
    target_name: 'prod-core-00001 (agent)',
    source_attributes: {
      hostname: 'prod-core-00001',
      ip_v4: '10.24.18.101',
      os: 'RHEL 9.4',
      source_system: 'dynatrace',
    },
    target_attributes: {
      hostname: 'prod-core-00001',
      ip_v4: '10.24.18.101',
      os: 'Red Hat Enterprise Linux 9.4',
      source_system: 'zenvora-agent',
    },
    confidence: 0.78,
    match_signals: ['hostname', 'ip_v4'],
    status: 'pending',
    created_at: '2026-12-06T00:02:00Z',
  },
];

const DEMO_MERGE_LINKS: EntityMergeLink[] = [
  {
    id: 'demo-link-1',
    canonical_entity_id: 'ent-sn-pay-01',
    merged_entity_id: 'ent-me-pay-01',
    source_system: 'servicenow',
    confidence: 0.96,
    match_signals: ['fqdn', 'serial_number'],
    status: 'active',
    resolved_by: 'auto',
    created_at: '2026-12-05T23:40:00Z',
  },
];

interface RecentActionItem {
  candidate: ResolutionCandidate;
  action: 'merged' | 'rejected';
  linkId?: string;
}

const localStyles = stylex.create({
  compareCol: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceXs,
  },
  attrRow: {
    display: 'flex',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    fontSize: '12px',
    fontFamily: tokens.fontMono,
    paddingBlock: '3px',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
  },
  attrKey: {
    color: tokens.textMuted,
  },
  attrVal: {
    color: tokens.textPrimary,
    textAlign: 'right',
    wordBreak: 'break-word',
  },
  attrDiffVal: {
    color: tokens.statusWarn,
    fontWeight: 600,
    textAlign: 'right',
    wordBreak: 'break-word',
  },
  signalRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '6px',
    alignItems: 'center',
  },
  recentRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    paddingBlock: tokens.spaceSm,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
  },
});

function renderAttributes(
  attrs: Record<string, unknown> | undefined,
  otherAttrs: Record<string, unknown> | undefined,
  fallbackId: string,
) {
  const entries = attrs ? Object.entries(attrs) : [];
  if (entries.length === 0) {
    return (
      <div {...stylex.props(localStyles.attrRow)}>
        <span {...stylex.props(localStyles.attrKey)}>entity_id</span>
        <span {...stylex.props(localStyles.attrVal)}>{fallbackId}</span>
      </div>
    );
  }
  return entries.map(([key, value]) => {
    const strVal = String(value ?? '—');
    const otherVal = otherAttrs && key in otherAttrs ? String(otherAttrs[key] ?? '—') : undefined;
    const isDiff = otherVal !== undefined && otherVal !== strVal;
    return (
      <div key={key} {...stylex.props(localStyles.attrRow)}>
        <span {...stylex.props(localStyles.attrKey)}>{key}</span>
        <span {...stylex.props(isDiff ? localStyles.attrDiffVal : localStyles.attrVal)}>
          {strVal}
        </span>
      </div>
    );
  });
}

export function ResolutionSection() {
  const dispatch = useAppDispatch();
  const token = useAppSelector((s) => s.auth.token);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const activeTenantId = useAppSelector((s) => s.uiShell.activeTenantId);
  const adminState = useAppSelector((s) => s.admin);

  const candidates = adminState?.candidates ?? [];
  const mergeLinks = adminState?.mergeLinks ?? [];
  const error = adminState?.error ?? null;

  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [recentActions, setRecentActions] = useState<RecentActionItem[]>([]);
  const [auditNotice, setAuditNotice] = useState<string | null>(null);

  const epochRef = useRef(0);

  const loadData = useCallback(
    async (signal?: AbortSignal) => {
      epochRef.current += 1;
      const currentEpoch = epochRef.current;

      if (dataMode === 'demo') {
        dispatch(
          setResolutionData({
            candidates: DEMO_CANDIDATES,
            mergeLinks: DEMO_MERGE_LINKS,
          }),
        );
        setLoading(false);
        return;
      }

      setLoading(true);
      try {
        const data = await fetchResolutionCandidates(token, signal);
        if (!signal?.aborted && currentEpoch === epochRef.current) {
          dispatch(
            setResolutionData({
              candidates: data.candidates,
              mergeLinks: data.merge_links,
            }),
          );
          setLoading(false);
        }
      } catch (err) {
        if (!signal?.aborted && currentEpoch === epochRef.current) {
          dispatch(setAdminError(serializeApiError(err)));
          setLoading(false);
        }
      }
    },
    [dataMode, dispatch, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => controller.abort();
  }, [activeTenantId, loadData]);

  const handleConfirm = async (candidate: ResolutionCandidate) => {
    setBusyId(candidate.id);
    if (dataMode === 'demo') {
      const remaining = candidates.filter((c) => c.id !== candidate.id);
      const nextLink: EntityMergeLink = {
        id: `demo-link-${Date.now()}`,
        canonical_entity_id: candidate.target_entity_id,
        merged_entity_id: candidate.source_entity_id,
        source_system: 'dynatrace',
        confidence: candidate.confidence,
        match_signals: candidate.match_signals,
        status: 'active',
        resolved_by: 'manual',
        created_at: new Date().toISOString(),
      };
      dispatch(setResolutionData({ candidates: remaining, mergeLinks: [nextLink, ...mergeLinks] }));
      setRecentActions((prev) => [{ candidate, action: 'merged', linkId: nextLink.id }, ...prev]);
      setAuditNotice(`Confirmed duplicate merge (${candidate.source_name ?? candidate.source_entity_id} → ${candidate.target_name ?? candidate.target_entity_id}). Recorded in Audit Log.`);
      setBusyId(null);
      return;
    }

    try {
      const createdLink = await mergeEntities(
        {
          source_entity_id: candidate.source_entity_id,
          target_entity_id: candidate.target_entity_id,
          candidate_id: candidate.id,
        },
        token,
      );
      dispatch(
        setResolutionData({
          candidates: candidates.filter((c) => c.id !== candidate.id),
          mergeLinks: [createdLink, ...mergeLinks],
        }),
      );
      setRecentActions((prev) => [{ candidate, action: 'merged', linkId: createdLink.id }, ...prev]);
      setAuditNotice(`Confirmed duplicate merge (${candidate.id}). Recorded in Audit Log.`);
    } catch (err) {
      dispatch(setAdminError(serializeApiError(err)));
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (candidate: ResolutionCandidate) => {
    setBusyId(candidate.id);
    if (dataMode === 'demo') {
      dispatch(
        setResolutionData({
          candidates: candidates.filter((c) => c.id !== candidate.id),
          mergeLinks,
        }),
      );
      setRecentActions((prev) => [{ candidate, action: 'rejected' }, ...prev]);
      setAuditNotice(`Marked ${candidate.source_name ?? candidate.source_entity_id} and ${candidate.target_name ?? candidate.target_entity_id} as not the same. Recorded in Audit Log.`);
      setBusyId(null);
      return;
    }

    try {
      await rejectResolutionCandidate(candidate.id, token);
      dispatch(
        setResolutionData({
          candidates: candidates.filter((c) => c.id !== candidate.id),
          mergeLinks,
        }),
      );
      setRecentActions((prev) => [{ candidate, action: 'rejected' }, ...prev]);
      setAuditNotice(`Rejected duplicate candidate (${candidate.id}). Recorded in Audit Log.`);
    } catch (err) {
      dispatch(setAdminError(serializeApiError(err)));
    } finally {
      setBusyId(null);
    }
  };

  const handleUndoRecent = async (item: RecentActionItem) => {
    setBusyId(item.candidate.id);
    if (dataMode === 'demo') {
      dispatch(
        setResolutionData({
          candidates: [{ ...item.candidate, status: 'pending' }, ...candidates],
          mergeLinks: item.linkId
            ? mergeLinks.filter((l) => l.id !== item.linkId)
            : mergeLinks,
        }),
      );
      setRecentActions((prev) => prev.filter((r) => r.candidate.id !== item.candidate.id));
      setAuditNotice(`Undid ${item.action} decision for ${item.candidate.source_name ?? item.candidate.id}. Recorded in Audit Log.`);
      setBusyId(null);
      return;
    }

    try {
      await undoResolutionCandidate(item.candidate.id, token);
      const refreshed = await fetchResolutionCandidates(token);
      dispatch(
        setResolutionData({
          candidates: refreshed.candidates,
          mergeLinks: refreshed.merge_links,
        }),
      );
      setRecentActions((prev) => prev.filter((r) => r.candidate.id !== item.candidate.id));
      setAuditNotice(`Undid ${item.action} decision for ${item.candidate.id}. Recorded in Audit Log.`);
    } catch (err) {
      dispatch(setAdminError(serializeApiError(err)));
    } finally {
      setBusyId(null);
    }
  };

  const handleSplitLink = async (link: EntityMergeLink) => {
    setBusyId(link.id);
    if (dataMode === 'demo') {
      dispatch(
        setResolutionData({
          candidates,
          mergeLinks: mergeLinks.map((l) => (l.id === link.id ? { ...l, status: 'split' } : l)),
        }),
      );
      setAuditNotice(`Split merged link ${link.id}. Recorded in Audit Log.`);
      setBusyId(null);
      return;
    }

    try {
      const updated = await splitEntityLink(link.id, token);
      dispatch(
        setResolutionData({
          candidates,
          mergeLinks: mergeLinks.map((l) => (l.id === link.id ? updated : l)),
        }),
      );
      setAuditNotice(`Split merged link ${link.id}. Recorded in Audit Log.`);
    } catch (err) {
      dispatch(setAdminError(serializeApiError(err)));
    } finally {
      setBusyId(null);
    }
  };

  if (loading) {
    return <CardListSkeleton cards={3} />;
  }

  return (
    <div {...stylex.props(adminStyles.stack)}>
      {error ? <ErrorPanel error={error} onRetry={() => void loadData()} /> : null}

      <div role="note" {...stylex.props(adminStyles.immutableBadge)}>
        Immutable Audit Trail: Every Confirm, Not the same, and Undo/Split action is recorded in the Audit Log.
      </div>

      {auditNotice ? (
        <div role="status" {...stylex.props(adminStyles.secretBanner)}>
          {auditNotice}
        </div>
      ) : null}

      <Card>
        <div {...stylex.props(adminStyles.toolbar)}>
          <div>
            <h2 {...stylex.props(adminStyles.sectionTitle)}>Possible duplicate servers</h2>
            <p {...stylex.props(adminStyles.itemMeta)}>
              Compare servers discovered from multiple tools side-by-side and confirm or reject duplicate matches.
            </p>
          </div>
          <Badge tone="neutral">{candidates.length} pending</Badge>
        </div>

        {candidates.length === 0 ? (
          <EmptyState message="No possible duplicate servers to review." />
        ) : (
          <div {...stylex.props(adminStyles.stack)}>
            {candidates.map((cand) => {
              const pct = Math.round(cand.confidence * 100);
              const isBusy = busyId === cand.id;
              return (
                <Card key={cand.id}>
                  <div {...stylex.props(adminStyles.toolbar)}>
                    <div {...stylex.props(localStyles.signalRow)}>
                      <StatusPill tone={pct >= 80 ? 'ok' : 'warn'} label={`${pct}% confidence`} />
                      {cand.match_signals.map((sig) => (
                        <Badge key={sig} tone="neutral">
                          {sig}
                        </Badge>
                      ))}
                    </div>
                    <div {...stylex.props(adminStyles.actions)}>
                      <Button
                        type="button"
                        variant="primary"
                        disabled={isBusy}
                        onClick={() => void handleConfirm(cand)}
                      >
                        Confirm
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={isBusy}
                        onClick={() => void handleReject(cand)}
                      >
                        Not the same
                      </Button>
                    </div>
                  </div>

                  <div {...stylex.props(adminStyles.twoColCompare)}>
                    <div {...stylex.props(localStyles.compareCol)}>
                      <strong>{cand.source_name ?? cand.source_entity_id}</strong>
                      <span {...stylex.props(adminStyles.itemMeta)}>
                        Source ID: {cand.source_entity_id}
                      </span>
                      {renderAttributes(
                        cand.source_attributes,
                        cand.target_attributes,
                        cand.source_entity_id,
                      )}
                    </div>
                    <div {...stylex.props(localStyles.compareCol)}>
                      <strong>{cand.target_name ?? cand.target_entity_id}</strong>
                      <span {...stylex.props(adminStyles.itemMeta)}>
                        Target ID: {cand.target_entity_id}
                      </span>
                      {renderAttributes(
                        cand.target_attributes,
                        cand.source_attributes,
                        cand.target_entity_id,
                      )}
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </Card>

      {recentActions.length > 0 ? (
        <Card>
          <h3 {...stylex.props(adminStyles.sectionTitle)}>Recent review decisions</h3>
          <div>
            {recentActions.map((item) => (
              <div key={item.candidate.id} {...stylex.props(localStyles.recentRow)}>
                <div>
                  <strong>
                    {item.candidate.source_name ?? item.candidate.source_entity_id} ↔{' '}
                    {item.candidate.target_name ?? item.candidate.target_entity_id}
                  </strong>
                  <div {...stylex.props(adminStyles.itemMeta)}>
                    Decision: {item.action === 'merged' ? 'Confirmed duplicate' : 'Marked not the same'}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busyId === item.candidate.id}
                  onClick={() => void handleUndoRecent(item)}
                >
                  Undo
                </Button>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      <Card>
        <h3 {...stylex.props(adminStyles.sectionTitle)}>Active merged server links</h3>
        <TableRegion label="Active merged server links">
          <thead>
            <tr>
              <th {...stylex.props(adminStyles.th)}>Canonical entity</th>
              <th {...stylex.props(adminStyles.th)}>Merged entity</th>
              <th {...stylex.props(adminStyles.th)}>Source system</th>
              <th {...stylex.props(adminStyles.th)}>Confidence</th>
              <th {...stylex.props(adminStyles.th)}>Status</th>
              <th {...stylex.props(adminStyles.th)}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {mergeLinks.length === 0 ? (
              <tr>
                <td colSpan={6} {...stylex.props(adminStyles.td)}>
                  No merged server links recorded yet.
                </td>
              </tr>
            ) : (
              mergeLinks.map((link) => (
                <tr key={link.id}>
                  <td {...stylex.props(adminStyles.td, adminStyles.monoCell)}>
                    canonical {link.canonical_entity_id}
                  </td>
                  <td {...stylex.props(adminStyles.td, adminStyles.monoCell)}>
                    {link.merged_entity_id}
                  </td>
                  <td {...stylex.props(adminStyles.td)}>{link.source_system}</td>
                  <td {...stylex.props(adminStyles.td, adminStyles.monoCell)}>
                    {Math.round(link.confidence * 100)}%
                  </td>
                  <td {...stylex.props(adminStyles.td)}>
                    <StatusPill
                      tone={link.status === 'active' ? 'ok' : 'neutral'}
                      label={link.status}
                    />
                  </td>
                  <td {...stylex.props(adminStyles.td)}>
                    {link.status === 'active' ? (
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={busyId === link.id}
                        onClick={() => void handleSplitLink(link)}
                      >
                        Split
                      </Button>
                    ) : (
                      <span {...stylex.props(adminStyles.itemMeta)}>Split</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </TableRegion>
      </Card>
    </div>
  );
}
