import { useEffect, useMemo, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Input,
  Modal,
  Select,
  StatusPill,
} from '@zenvora/design-system';
import { serializeApiError, useFormatters, useI18n } from '@zenvora/shell';
import {
  bulkUpdateHostTags,
  cancelMaintenanceWindow,
  createMaintenanceWindow,
  fetchCmdbSyncStatus,
  fetchEnrolledAgents,
  fetchMaintenanceWindows,
  requestAgentUpdate,
  updateHostMetadata,
  type CmdbSyncStatus,
  type EnrolledAgentItem,
  type HostSummary,
  type MaintenanceWindowItem,
} from './hostsApi';
import { hostsStyles } from './hosts.stylex';

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export function sanitizeCsvCell(raw: unknown): string {
  const str = raw === null || raw === undefined ? '' : String(raw);
  const neutralized = FORMULA_PREFIX_RE.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function buildHostsCsv(hosts: HostSummary[]): string {
  const headers = [
    'host_id',
    'hostname',
    'status',
    'host_type',
    'os',
    'ip_address',
    'cpu_pct',
    'memory_pct',
    'disk_pct',
    'agent_version',
    'group',
    'owner',
    'tags',
    'last_seen',
    'source',
  ];
  const rows = hosts.map((h) => {
    const tagStr = h.tags
      ? Object.entries(h.tags)
          .map(([k, v]) => `${k}=${v}`)
          .join('; ')
      : '';
    return [
      h.host_id,
      h.hostname ?? '',
      h.status,
      h.host_type ?? 'server',
      h.os ?? '',
      h.ip_address ?? '',
      h.cpu_pct ?? '',
      h.memory_pct ?? '',
      h.disk_pct ?? '',
      h.agent_version ?? '',
      h.group ?? '',
      h.owner ?? '',
      tagStr,
      h.last_seen,
      h.source,
    ]
      .map(sanitizeCsvCell)
      .join(',');
  });
  return [headers.map(sanitizeCsvCell).join(','), ...rows].join('\r\n');
}

interface ParsedTagImportRow {
  host_id: string;
  tags: Record<string, string>;
}

export function parseTagImportInput(raw: string): {
  rows: ParsedTagImportRow[];
  error: string | null;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { rows: [], error: null };
  }

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const byHost = new Map<string, Record<string, string>>();
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item !== 'object' || item === null) continue;
          const rec = item as Record<string, unknown>;
          const hostId = typeof rec.host_id === 'string' ? rec.host_id.trim() : '';
          if (!hostId) continue;
          const existing = byHost.get(hostId) ?? {};
          if (typeof rec.tags === 'object' && rec.tags !== null) {
            for (const [k, v] of Object.entries(rec.tags as Record<string, unknown>)) {
              if (k.trim()) existing[k.trim()] = String(v ?? '');
            }
          }
          if (typeof rec.key === 'string' && rec.key.trim()) {
            existing[rec.key.trim()] = String(rec.value ?? '');
          }
          if (Object.keys(existing).length > 0) {
            byHost.set(hostId, existing);
          }
        }
      } else if (typeof parsed === 'object' && parsed !== null) {
        for (const [hostId, val] of Object.entries(parsed as Record<string, unknown>)) {
          if (!hostId.trim() || typeof val !== 'object' || val === null) continue;
          const tags: Record<string, string> = {};
          for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
            if (k.trim()) tags[k.trim()] = String(v ?? '');
          }
          if (Object.keys(tags).length > 0) {
            byHost.set(hostId.trim(), tags);
          }
        }
      }
      const rows = Array.from(byHost.entries()).map(([host_id, tags]) => ({ host_id, tags }));
      return {
        rows,
        error: rows.length === 0 ? 'No valid host_id/tag entries found in JSON.' : null,
      };
    } catch {
      return { rows: [], error: 'Invalid JSON syntax.' };
    }
  }

  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const byHost = new Map<string, Record<string, string>>();
  for (let i = 0; i < lines.length; i += 1) {
    const parts = lines[i].split(',').map((p) => p.trim().replace(/^"|"$/g, ''));
    if (parts.length < 3) continue;
    const [hostId, key, value] = parts;
    if (i === 0 && hostId.toLowerCase() === 'host_id' && key.toLowerCase() === 'key') {
      continue;
    }
    if (!hostId || !key) continue;
    const existing = byHost.get(hostId) ?? {};
    existing[key] = value ?? '';
    byHost.set(hostId, existing);
  }
  const rows = Array.from(byHost.entries()).map(([host_id, tags]) => ({ host_id, tags }));
  return {
    rows,
    error: rows.length === 0 ? 'Expected CSV rows: host_id,key,value' : null,
  };
}

export interface MaintenanceWindowModalProps {
  open: boolean;
  onClose: () => void;
  targetType: 'host' | 'group' | 'tag';
  targetValue: string;
  targetLabel?: string;
  token: string;
  dataMode: 'live' | 'demo';
  userRole: string;
  onSaved?: () => void;
}

const DURATION_PRESET_MS: Record<'15m' | '1h' | '4h' | '24h', number> = {
  '15m': 15 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '4h': 4 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
};

export function MaintenanceWindowModal({
  open,
  onClose,
  targetType,
  targetValue,
  targetLabel,
  token,
  dataMode,
  userRole,
  onSaved,
}: MaintenanceWindowModalProps) {
  const { formatDateTime } = useFormatters();
  const { t } = useI18n();
  const isViewer = userRole === 'viewer';
  const [preset, setPreset] = useState<'15m' | '1h' | '4h' | '24h' | 'custom'>('1h');
  const [customEndsAt, setCustomEndsAt] = useState('');
  const [reason, setReason] = useState('');
  const [windows, setWindows] = useState<MaintenanceWindowItem[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    if (dataMode === 'demo') {
      return;
    }
    const controller = new AbortController();
    void fetchMaintenanceWindows(token, controller.signal)
      .then((list) => setWindows(list.filter((w) => !w.cancelled_at)))
      .catch(() => {
        /* ignore background fetch errors */
      });
    return () => controller.abort();
  }, [open, dataMode, token]);

  const handleSubmit = async () => {
    if (isViewer || !reason.trim()) return;
    const now = Date.now();
    let endsAtIso: string;
    if (preset === 'custom') {
      const parsed = Date.parse(customEndsAt);
      if (Number.isNaN(parsed) || parsed <= now) {
        setErrorMsg('Custom end time must be in the future.');
        return;
      }
      endsAtIso = new Date(parsed).toISOString();
    } else {
      endsAtIso = new Date(now + DURATION_PRESET_MS[preset]).toISOString();
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      if (dataMode === 'demo') {
        const created: MaintenanceWindowItem = {
          id: `demo-mw-${now}`,
          target_type: targetType,
          target_value: targetValue,
          reason: reason.trim(),
          starts_at: new Date(now).toISOString(),
          ends_at: endsAtIso,
          created_at: new Date(now).toISOString(),
        };
        setWindows((prev) => [created, ...prev]);
      } else {
        const created = await createMaintenanceWindow(token, {
          target_type: targetType,
          target_value: targetValue,
          reason: reason.trim(),
          ends_at: endsAtIso,
        });
        setWindows((prev) => [created, ...prev]);
      }
      setReason('');
      onSaved?.();
    } catch (err) {
      const serialized = serializeApiError(err);
      setErrorMsg(serialized.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelWindow = async (windowId: string) => {
    if (isViewer) return;
    try {
      if (dataMode !== 'demo') {
        await cancelMaintenanceWindow(token, windowId);
      }
      setWindows((prev) => prev.filter((w) => w.id !== windowId));
      onSaved?.();
    } catch (err) {
      const serialized = serializeApiError(err);
      setErrorMsg(serialized.message);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('servers.maintenance.title')}
      description={`${targetType}: ${targetLabel ?? targetValue}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('servers.maintenance.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={isViewer || submitting || reason.trim().length === 0}
            title={isViewer ? 'Operator or Admin role required' : undefined}
            onClick={() => void handleSubmit()}
          >
            {submitting ? 'Saving...' : t('servers.maintenance.submit')}
          </Button>
        </>
      }
    >
      <div {...stylex.props(hostsStyles.modalForm)}>
        {errorMsg ? <div {...stylex.props(hostsStyles.errorBanner)}>{errorMsg}</div> : null}

        <div {...stylex.props(hostsStyles.formField)}>
          <label htmlFor="mw-duration" {...stylex.props(hostsStyles.fieldLabel)}>
            {t('servers.maintenance.durationLabel')}
          </label>
          <Select
            id="mw-duration"
            value={preset}
            onChange={(e) => setPreset(e.target.value as '15m' | '1h' | '4h' | '24h' | 'custom')}
          >
            <option value="15m">15 minutes</option>
            <option value="1h">1 hour</option>
            <option value="4h">4 hours</option>
            <option value="24h">24 hours</option>
            <option value="custom">Custom end time</option>
          </Select>
        </div>

        {preset === 'custom' ? (
          <div {...stylex.props(hostsStyles.formField)}>
            <label htmlFor="mw-custom-end" {...stylex.props(hostsStyles.fieldLabel)}>
              End time
            </label>
            <Input
              id="mw-custom-end"
              type="datetime-local"
              value={customEndsAt}
              onChange={(e) => setCustomEndsAt(e.target.value)}
            />
          </div>
        ) : null}

        <div {...stylex.props(hostsStyles.formField)}>
          <label htmlFor="mw-reason" {...stylex.props(hostsStyles.fieldLabel)}>
            {t('servers.maintenance.reasonLabel')}
          </label>
          <Input
            id="mw-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t('servers.maintenance.reasonPlaceholder')}
          />
        </div>

        {windows.length > 0 ? (
          <div {...stylex.props(hostsStyles.formField)}>
            <span {...stylex.props(hostsStyles.fieldLabel)}>Active maintenance windows</span>
            <div {...stylex.props(hostsStyles.listStack)}>
              {windows.map((w) => (
                <div key={w.id} {...stylex.props(hostsStyles.listItemRow)}>
                  <div>
                    <div {...stylex.props(hostsStyles.monoCell)}>
                      {w.target_type}:{w.target_value}
                    </div>
                    <div style={{ fontSize: '12px', opacity: 0.8 }}>
                      {w.reason} — ends {formatDateTime(w.ends_at)}
                    </div>
                  </div>
                  <Button
                    variant="secondary"
                    disabled={isViewer}
                    title={isViewer ? 'Operator or Admin role required' : undefined}
                    onClick={() => void handleCancelWindow(w.id)}
                  >
                    {t('servers.maintenance.cancel')}
                  </Button>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

export interface AddTagModalProps {
  open: boolean;
  onClose: () => void;
  hostIds: string[];
  existingTags?: Record<string, string>;
  initialGroup?: string | null;
  initialOwner?: string | null;
  token: string;
  dataMode: 'live' | 'demo';
  userRole: string;
  onSaved?: () => void;
}

export function AddTagModal({
  open,
  onClose,
  hostIds,
  existingTags,
  initialGroup,
  initialOwner,
  token,
  dataMode,
  userRole,
  onSaved,
}: AddTagModalProps) {
  const { t } = useI18n();
  const isViewer = userRole === 'viewer';
  const [tagKey, setTagKey] = useState('');
  const [tagValue, setTagValue] = useState('');
  const [group, setGroup] = useState(initialGroup ?? '');
  const [owner, setOwner] = useState(initialOwner ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTagKey('');
    setTagValue('');
    setGroup(initialGroup ?? '');
    setOwner(initialOwner ?? '');
    setErrorMsg(null);
  }, [open, initialGroup, initialOwner]);

  const handleSave = async () => {
    if (isViewer || hostIds.length === 0) return;
    const key = tagKey.trim();
    const val = tagValue.trim();
    const tagsPayload = key ? { [key]: val } : {};

    setSubmitting(true);
    setErrorMsg(null);
    try {
      if (dataMode !== 'demo') {
        if (hostIds.length === 1) {
          await updateHostMetadata(token, hostIds[0], {
            tags: key ? { ...(existingTags ?? {}), ...tagsPayload } : undefined,
            group: group.trim() || null,
            owner: owner.trim() || null,
          });
        } else {
          await bulkUpdateHostTags(token, {
            host_ids: hostIds,
            tags: tagsPayload,
            group: group.trim() || null,
            owner: owner.trim() || null,
          });
        }
      }
      onSaved?.();
      onClose();
    } catch (err) {
      setErrorMsg(serializeApiError(err).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('servers.actions.addTag')}
      description={
        hostIds.length === 1 ? `Host: ${hostIds[0]}` : `${hostIds.length} selected hosts`
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={
              isViewer ||
              submitting ||
              (tagKey.trim().length === 0 &&
                group.trim().length === 0 &&
                owner.trim().length === 0)
            }
            title={isViewer ? 'Operator or Admin role required' : undefined}
            onClick={() => void handleSave()}
          >
            {submitting ? 'Saving...' : 'Save'}
          </Button>
        </>
      }
    >
      <div {...stylex.props(hostsStyles.modalForm)}>
        {errorMsg ? <div {...stylex.props(hostsStyles.errorBanner)}>{errorMsg}</div> : null}

        <div {...stylex.props(hostsStyles.metaGrid)}>
          <div {...stylex.props(hostsStyles.formField)}>
            <label htmlFor="tag-key" {...stylex.props(hostsStyles.fieldLabel)}>
              Tag key
            </label>
            <Input
              id="tag-key"
              value={tagKey}
              onChange={(e) => setTagKey(e.target.value)}
              placeholder="env"
            />
          </div>
          <div {...stylex.props(hostsStyles.formField)}>
            <label htmlFor="tag-value" {...stylex.props(hostsStyles.fieldLabel)}>
              Tag value
            </label>
            <Input
              id="tag-value"
              value={tagValue}
              onChange={(e) => setTagValue(e.target.value)}
              placeholder="production"
            />
          </div>
        </div>

        <div {...stylex.props(hostsStyles.metaGrid)}>
          <div {...stylex.props(hostsStyles.formField)}>
            <label htmlFor="tag-group" {...stylex.props(hostsStyles.fieldLabel)}>
              Group
            </label>
            <Input
              id="tag-group"
              value={group}
              onChange={(e) => setGroup(e.target.value)}
              placeholder="payments-prod"
            />
          </div>
          <div {...stylex.props(hostsStyles.formField)}>
            <label htmlFor="tag-owner" {...stylex.props(hostsStyles.fieldLabel)}>
              Owner
            </label>
            <Input
              id="tag-owner"
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
              placeholder="sre-core"
            />
          </div>
        </div>
      </div>
    </Modal>
  );
}

export interface CsvImportExportModalProps {
  open: boolean;
  onClose: () => void;
  hosts: HostSummary[];
  token: string;
  dataMode: 'live' | 'demo';
  userRole: string;
  onImported?: () => void;
}

export function CsvImportExportModal({
  open,
  onClose,
  hosts,
  token,
  dataMode,
  userRole,
  onImported,
}: CsvImportExportModalProps) {
  const { formatDateTime } = useFormatters();
  const { t } = useI18n();
  const isViewer = userRole === 'viewer';
  const [importText, setImportText] = useState('');
  const [cmdbStatus, setCmdbStatus] = useState<CmdbSyncStatus | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setStatusMsg(null);
    setErrorMsg(null);
    if (dataMode === 'demo') {
      setCmdbStatus(null);
      return;
    }
    const controller = new AbortController();
    void fetchCmdbSyncStatus(token, controller.signal).then(setCmdbStatus);
    return () => controller.abort();
  }, [open, dataMode, token]);

  const parsedPreview = useMemo(() => parseTagImportInput(importText), [importText]);

  const handleDownloadCsv = () => {
    const csv = buildHostsCsv(hosts);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'zenvora-hosts.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setStatusMsg(`Exported ${hosts.length} hosts to CSV.`);
  };

  const handleImportSubmit = async () => {
    if (isViewer || parsedPreview.rows.length === 0) return;
    setSubmitting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      if (dataMode !== 'demo') {
        for (const row of parsedPreview.rows) {
          await bulkUpdateHostTags(token, {
            host_ids: [row.host_id],
            tags: row.tags,
          });
        }
      }
      setStatusMsg(`Imported tags for ${parsedPreview.rows.length} host(s).`);
      setImportText('');
      onImported?.();
    } catch (err) {
      setErrorMsg(serializeApiError(err).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={`${t('servers.csv.exportCsv')} & ${t('servers.csv.importTags')}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button
            variant="primary"
            disabled={isViewer || submitting || parsedPreview.rows.length === 0}
            title={isViewer ? 'Operator or Admin role required' : undefined}
            onClick={() => void handleImportSubmit()}
          >
            {submitting ? 'Importing...' : t('servers.csv.importTags')}
          </Button>
        </>
      }
    >
      <div {...stylex.props(hostsStyles.modalForm)}>
        <div {...stylex.props(hostsStyles.listItemRow)}>
          <div>
            <strong>CMDB Sync Status</strong>
            <div style={{ fontSize: '12px', opacity: 0.8 }}>
              {cmdbStatus
                ? `Connected: ${cmdbStatus.name}${cmdbStatus.last_sync_at ? ` · Last sync ${formatDateTime(cmdbStatus.last_sync_at)}` : ''}`
                : t('servers.csv.cmdbNotConnected')}
            </div>
          </div>
          <Badge tone={cmdbStatus ? 'ok' : 'neutral'}>
            {cmdbStatus ? t('servers.csv.cmdbSynced') : t('servers.csv.cmdbNotConnected')}
          </Badge>
        </div>

        <div {...stylex.props(hostsStyles.listItemRow)}>
          <div>
            <strong>{t('servers.csv.exportCsv')}</strong>
            <div style={{ fontSize: '12px', opacity: 0.8 }}>
              RFC-4180 CSV of {hosts.length} host(s) with formula-injection neutralization
            </div>
          </div>
          <Button variant="secondary" onClick={handleDownloadCsv}>
            {t('servers.csv.exportCsv')}
          </Button>
        </div>

        {errorMsg ? <div {...stylex.props(hostsStyles.errorBanner)}>{errorMsg}</div> : null}
        {statusMsg ? <StatusPill tone="ok" label={statusMsg} icon="check" /> : null}

        <div {...stylex.props(hostsStyles.formField)}>
          <label htmlFor="tag-import-text" {...stylex.props(hostsStyles.fieldLabel)}>
            Paste CSV (host_id,key,value) or JSON
          </label>
          <textarea
            id="tag-import-text"
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder={'host_id,key,value\nprod-core-00001,site,us-east-1'}
            {...stylex.props(hostsStyles.textarea)}
          />
          {parsedPreview.error ? (
            <span style={{ fontSize: '12px', color: 'var(--hb-status-warn, #f59e0b)' }}>
              {parsedPreview.error}
            </span>
          ) : parsedPreview.rows.length > 0 ? (
            <span style={{ fontSize: '12px' }}>
              Preview: {parsedPreview.rows.length} host(s) ready to update.
            </span>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

export interface AgentManagementModalProps {
  open: boolean;
  onClose: () => void;
  hosts: HostSummary[];
  token: string;
  dataMode: 'live' | 'demo';
  userRole: string;
  onUpdated?: () => void;
}

export function AgentManagementModal({
  open,
  onClose,
  hosts,
  token,
  dataMode,
  userRole,
  onUpdated,
}: AgentManagementModalProps) {
  const { t } = useI18n();
  const isAdmin = userRole === 'admin';
  const [agents, setAgents] = useState<EnrolledAgentItem[]>([]);
  const [targetVersion, setTargetVersion] = useState('2.1.0');
  const [loading, setLoading] = useState(false);
  const [updatingHostId, setUpdatingHostId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    if (dataMode === 'demo') {
      setAgents(
        hosts.slice(0, 12).map((h, idx) => ({
          id: `demo-agent-${idx}`,
          host_id: h.host_id,
          bound_host_id: h.host_id,
          os_target: h.os ?? 'linux',
          agent_version: h.agent_version ?? (idx % 3 === 0 ? '2.0.4' : '2.1.0'),
          desired_agent_version: '2.1.0',
          update_status: idx % 3 === 0 ? 'update_available' : 'up_to_date',
          config_state: 'synced',
        })),
      );
      return;
    }

    setLoading(true);
    const controller = new AbortController();
    void fetchEnrolledAgents(token, controller.signal)
      .then((list) => setAgents(list))
      .catch((err) => {
        if (!controller.signal.aborted) {
          setErrorMsg(serializeApiError(err).message);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [open, dataMode, token, hosts]);

  const handleUpdateAgent = async (hostId: string) => {
    if (!isAdmin || !targetVersion.trim()) return;
    setUpdatingHostId(hostId);
    setErrorMsg(null);
    try {
      if (dataMode !== 'demo') {
        await requestAgentUpdate(token, hostId, targetVersion.trim());
      }
      setAgents((prev) =>
        prev.map((a) =>
          (a.bound_host_id ?? a.host_id) === hostId
            ? {
                ...a,
                desired_agent_version: targetVersion.trim(),
                update_status: 'pending',
              }
            : a,
        ),
      );
      onUpdated?.();
    } catch (err) {
      setErrorMsg(serializeApiError(err).message);
    } finally {
      setUpdatingHostId(null);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={t('servers.agent.agentPanelTitle')}
      description={isAdmin ? undefined : t('servers.agent.adminRequired')}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div {...stylex.props(hostsStyles.modalForm)}>
        {errorMsg ? <div {...stylex.props(hostsStyles.errorBanner)}>{errorMsg}</div> : null}

        <div {...stylex.props(hostsStyles.formField)}>
          <label htmlFor="agent-target-ver" {...stylex.props(hostsStyles.fieldLabel)}>
            Target agent version
          </label>
          <Input
            id="agent-target-ver"
            value={targetVersion}
            onChange={(e) => setTargetVersion(e.target.value)}
            placeholder="2.1.0"
          />
        </div>

        {loading ? (
          <div>Loading enrolled agents...</div>
        ) : agents.length === 0 ? (
          <div style={{ fontSize: '13px', opacity: 0.8 }}>No enrolled agents found.</div>
        ) : (
          <div {...stylex.props(hostsStyles.listStack)}>
            {agents.map((agent) => {
              const hostId = agent.bound_host_id ?? agent.host_id ?? agent.id;
              return (
                <div key={agent.id} {...stylex.props(hostsStyles.listItemRow)}>
                  <div>
                    <div {...stylex.props(hostsStyles.monoCell)}>{hostId}</div>
                    <div style={{ fontSize: '12px', opacity: 0.8 }}>
                      v{agent.agent_version ?? 'n/a'} · desired:{' '}
                      {agent.desired_agent_version ?? '—'} · status:{' '}
                      {agent.update_status ?? 'up_to_date'} · config:{' '}
                      {agent.config_state ?? 'synced'}
                    </div>
                  </div>
                  <Button
                    variant="secondary"
                    disabled={!isAdmin || updatingHostId === hostId || !targetVersion.trim()}
                    title={!isAdmin ? t('servers.agent.adminRequired') : undefined}
                    onClick={() => void handleUpdateAgent(hostId)}
                  >
                    {updatingHostId === hostId
                      ? 'Requesting...'
                      : t('servers.agent.updateAgent')}
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
