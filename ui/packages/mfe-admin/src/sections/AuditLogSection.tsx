import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import * as stylex from '@stylexjs/stylex';
import { Link } from 'react-router';
import {
  Button,
  Card,
  CardListSkeleton,
  DataTable,
  EmptyState,
  ErrorPanel,
  Input,
  StatusPill,
  TableRegion,
  type ColumnDef,
} from '@zenvora/design-system';
import { serializeApiError, useAppSelector } from '@zenvora/shell';
import {
  exportAuditLogs,
  fetchAuditLogs,
  type AuditLogEntry,
  type AuditLogFilters,
} from '../adminApi';
import { adminStyles } from '../admin.stylex';

function resolveResourceLink(
  resourceType: string,
  resourceId: string,
): string | null {
  const rt = resourceType.toLowerCase();
  if (rt === 'host' || rt === 'server' || rt === 'entity') {
    return resourceId ? `/servers/${encodeURIComponent(resourceId)}` : '/servers';
  }
  if (rt === 'incident' || rt === 'problem' || rt === 'rca') {
    return resourceId ? `/problems/${encodeURIComponent(resourceId)}` : '/problems';
  }
  if (rt === 'alert_rule' || rt === 'alert') {
    return '/alert-rules';
  }
  if (rt === 'integration' || rt === 'connection' || rt === 'connector') {
    return '/integrations';
  }
  return null;
}

export function AuditLogSection() {
  const token = useAppSelector((s) => s.auth.token) ?? '';

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [exporting, setExporting] = useState<'csv' | 'json' | null>(null);

  const [q, setQ] = useState('');
  const [actorId, setActorId] = useState('');
  const [action, setAction] = useState('');
  const [resourceType, setResourceType] = useState('');
  const [since, setSince] = useState('');
  const [until, setUntil] = useState('');

  const buildFilters = useCallback((): AuditLogFilters => {
    const f: AuditLogFilters = { limit: 100 };
    if (q.trim()) f.q = q.trim();
    if (actorId.trim()) f.actor_id = actorId.trim();
    if (action.trim()) f.action = action.trim();
    if (resourceType.trim()) f.resource_type = resourceType.trim();
    if (since.trim()) f.since = since.trim();
    if (until.trim()) f.until = until.trim();
    return f;
  }, [q, actorId, action, resourceType, since, until]);

  const loadLogs = useCallback(
    async (filters: AuditLogFilters, signal?: AbortSignal) => {
      if (!token) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await fetchAuditLogs(token, filters, signal);
        if (!signal?.aborted) {
          setEntries(res);
        }
      } catch (err) {
        if (!signal?.aborted) {
          setError(serializeApiError(err).message);
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadLogs({ limit: 100 }, controller.signal);
    return () => controller.abort();
  }, [loadLogs]);

  const handleApplyFilters = (e: FormEvent) => {
    e.preventDefault();
    void loadLogs(buildFilters());
  };

  const handleExport = async (format: 'csv' | 'json') => {
    if (!token) return;
    setExporting(format);
    setError(null);
    try {
      const text = await exportAuditLogs(format, buildFilters(), token);
      const blob = new Blob([text], {
        type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `zenvora-audit-log.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(serializeApiError(err).message);
    } finally {
      setExporting(null);
    }
  };

  const columns: ColumnDef<AuditLogEntry>[] = useMemo(
    () => [
      {
        id: 'created_at',
        header: 'Timestamp',
        accessorKey: 'created_at',
      },
      {
        id: 'actor_id',
        header: 'Actor',
        accessorKey: 'actor_id',
      },
      {
        id: 'action',
        header: 'Action',
        accessorKey: 'action',
      },
      {
        id: 'resource_type',
        header: 'Resource Type',
        accessorKey: 'resource_type',
      },
      {
        id: 'resource_id',
        header: 'Resource',
        accessorKey: 'resource_id',
        cell: ({ row }) => {
          const entry = row.original;
          const href = resolveResourceLink(entry.resource_type, entry.resource_id);
          return (
            <span>
              {entry.resource_id}
              {href ? (
                <>
                  {' '}
                  <Link to={href}>View</Link>
                </>
              ) : null}
            </span>
          );
        },
      },
      {
        id: 'metadata',
        header: 'Details',
        accessorFn: (row) =>
          row.metadata && Object.keys(row.metadata).length > 0
            ? JSON.stringify(row.metadata)
            : '—',
      },
    ],
    [],
  );

  if (loading && entries.length === 0) {
    return <CardListSkeleton cards={3} />;
  }

  return (
    <div {...stylex.props(adminStyles.stack)}>
      {error && <ErrorPanel title="Audit Log Error" error={error} />}

      <Card>
        <div {...stylex.props(adminStyles.toolbar)}>
          <div {...stylex.props(adminStyles.titleGroup)}>
            <h2 {...stylex.props(adminStyles.sectionTitle)}>Audit Log</h2>
            <StatusPill tone="ok" label="Immutable (append-only)" />
          </div>
          <div {...stylex.props(adminStyles.actions)}>
            <Button
              type="button"
              variant="secondary"
              disabled={exporting !== null}
              onClick={() => void handleExport('csv')}
            >
              {exporting === 'csv' ? 'Exporting…' : 'Export CSV'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={exporting !== null}
              onClick={() => void handleExport('json')}
            >
              {exporting === 'json' ? 'Exporting…' : 'Export JSON'}
            </Button>
          </div>
        </div>

        <form onSubmit={handleApplyFilters} {...stylex.props(adminStyles.filterRow)}>
          <div>
            <label htmlFor="audit-q" {...stylex.props(adminStyles.fieldLabel)}>
              Search
            </label>
            <Input
              id="audit-q"
              value={q}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setQ(e.target.value)}
              placeholder="Search logs…"
            />
          </div>
          <div>
            <label htmlFor="audit-actor" {...stylex.props(adminStyles.fieldLabel)}>
              Actor
            </label>
            <Input
              id="audit-actor"
              value={actorId}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setActorId(e.target.value)}
              placeholder="user@company.com"
            />
          </div>
          <div>
            <label htmlFor="audit-action" {...stylex.props(adminStyles.fieldLabel)}>
              Action
            </label>
            <Input
              id="audit-action"
              value={action}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setAction(e.target.value)}
              placeholder="update_retention"
            />
          </div>
          <div>
            <label htmlFor="audit-rtype" {...stylex.props(adminStyles.fieldLabel)}>
              Resource Type
            </label>
            <Input
              id="audit-rtype"
              value={resourceType}
              onChange={(e: ChangeEvent<HTMLInputElement>) =>
                setResourceType(e.target.value)
              }
              placeholder="host, alert_rule…"
            />
          </div>
          <div>
            <label htmlFor="audit-since" {...stylex.props(adminStyles.fieldLabel)}>
              Since
            </label>
            <Input
              id="audit-since"
              type="date"
              value={since}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setSince(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="audit-until" {...stylex.props(adminStyles.fieldLabel)}>
              Until
            </label>
            <Input
              id="audit-until"
              type="date"
              value={until}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setUntil(e.target.value)}
            />
          </div>
          <Button type="submit" variant="primary" disabled={loading}>
            Apply filters
          </Button>
        </form>

        {entries.length === 0 ? (
          <EmptyState
            title="No audit events found"
            description="No immutable audit log entries match the current filters."
          />
        ) : (
          <TableRegion label="Audit log entries">
            <DataTable
              label="Audit log entries"
              columns={columns}
              data={entries}
            />
          </TableRegion>
        )}
      </Card>
    </div>
  );
}
