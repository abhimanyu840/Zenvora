import { useMemo, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  DataTable,
  Modal,
  Select,
  paginateArray,
  type ColumnDef,
  type DropdownOption,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import type { CmdbDiffData, CmdbDiffItem } from './topologyApi';
import { topologyStyles } from './topology.stylex';

export interface CmdbDiffTabProps {
  cmdbDiff: CmdbDiffData;
  onViewHostMetrics?: (hostId: string) => void;
  canWriteCmdb?: boolean;
  onCreateCmdbRecord?: (item: CmdbDiffItem, ciClass: string) => Promise<void>;
  dataMode?: 'live' | 'demo';
}

const MISSING_HEADING = 'Servers monitored but missing from your CMDB';
const UNMONITORED_HEADING = 'CMDB items not seen in monitoring';

const CI_CLASS_OPTIONS: readonly DropdownOption[] = [
  { value: 'cmdb_ci_linux_server', label: 'cmdb_ci_linux_server (Linux Server)' },
  { value: 'cmdb_ci_win_server', label: 'cmdb_ci_win_server (Windows Server)' },
  { value: 'cmdb_ci_server', label: 'cmdb_ci_server (Generic Server)' },
];

const localStyles = stylex.create({
  summaryBar: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceMd,
  },
  exportGroup: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  rowActions: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceXs,
  },
  modalBody: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  confirmNotice: {
    margin: 0,
    fontSize: '13px',
    lineHeight: 1.5,
    color: tokens.textSecondary,
  },
  fieldGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceXs,
  },
  fieldLabel: {
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.textMuted,
  },
  successBanner: {
    padding: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.statusOkSoft,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.statusOk,
    color: tokens.statusOk,
    fontSize: '13px',
  },
  inlineLink: {
    color: 'inherit',
    fontWeight: 700,
    textDecoration: 'underline',
    marginLeft: tokens.spaceXs,
  },
});

/** Escape a CSV cell and mitigate formula injection (T-31-09). */
function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const formulaSafe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${formulaSafe.replace(/"/g, '""')}"`;
}

function triggerClientDownload(filename: string, mimeType: string, content: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

function isConnectorUnconfiguredError(message: string): boolean {
  return /not configured|no servicenow|unconfigured|connector_configs/i.test(message);
}

function defaultCiClassForItem(item: CmdbDiffItem): string {
  if (item.cmdb_class && CI_CLASS_OPTIONS.some((opt) => opt.value === item.cmdb_class)) {
    return item.cmdb_class;
  }
  const osHint = String(item.attributes?.os ?? item.attributes?.platform ?? '').toLowerCase();
  if (osHint.includes('win')) {
    return 'cmdb_ci_win_server';
  }
  return 'cmdb_ci_linux_server';
}

export function CmdbDiffTab({
  cmdbDiff,
  onViewHostMetrics,
  canWriteCmdb = false,
  onCreateCmdbRecord,
  dataMode,
}: CmdbDiffTabProps) {
  const { monitored_missing_from_cmdb, cmdb_unmonitored, matched_count } = cmdbDiff;

  const [selectedItem, setSelectedItem] = useState<CmdbDiffItem | null>(null);
  const [ciClass, setCiClass] = useState<string>('cmdb_ci_linux_server');
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const handleOpenCreateModal = (item: CmdbDiffItem) => {
    setSelectedItem(item);
    setCiClass(defaultCiClassForItem(item));
    setModalError(null);
  };

  const handleCloseModal = () => {
    if (submitting) {
      return;
    }
    setSelectedItem(null);
    setModalError(null);
  };

  const handleConfirmCreate = async () => {
    if (!selectedItem || !onCreateCmdbRecord || dataMode === 'demo') {
      return;
    }
    setSubmitting(true);
    setModalError(null);
    try {
      await onCreateCmdbRecord(selectedItem, ciClass);
      const createdName = selectedItem.name;
      setSelectedItem(null);
      setSuccessMessage(`Created CMDB record for ${createdName} (${ciClass}).`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create CMDB record.';
      setModalError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'section',
      'id',
      'name',
      'entity_type',
      'external_id',
      'fqdn',
      'ip_address',
      'cmdb_sys_id',
      'cmdb_class',
    ];
    const rows: string[] = [headers.map(escapeCsvCell).join(',')];
    const appendRows = (section: string, items: CmdbDiffItem[]) => {
      for (const item of items) {
        rows.push(
          [
            section,
            item.id,
            item.name,
            item.entity_type,
            item.external_id ?? '',
            item.fqdn ?? '',
            item.ip_address ?? '',
            item.cmdb_sys_id ?? '',
            item.cmdb_class ?? '',
          ]
            .map(escapeCsvCell)
            .join(','),
        );
      }
    };
    appendRows(MISSING_HEADING, monitored_missing_from_cmdb);
    appendRows(UNMONITORED_HEADING, cmdb_unmonitored);
    triggerClientDownload(
      'cmdb-inventory-check.csv',
      'text/csv;charset=utf-8',
      rows.join('\r\n'),
    );
  };

  const handleExportJson = () => {
    const payload = {
      matched_count,
      monitored_missing_from_cmdb,
      cmdb_unmonitored,
    };
    triggerClientDownload(
      'cmdb-inventory-check.json',
      'application/json;charset=utf-8',
      JSON.stringify(payload, null, 2),
    );
  };

  const missingColumns = useMemo<ColumnDef<CmdbDiffItem>[]>(
    () => [
      {
        accessorKey: 'name',
        header: 'Host',
        cell: ({ row }) => (
          <span {...stylex.props(topologyStyles.monoCell)}>{row.original.name}</span>
        ),
      },
      { accessorKey: 'entity_type', header: 'Type' },
      {
        id: 'fqdn_ip',
        header: 'FQDN / IP',
        accessorFn: (item) => item.fqdn || item.ip_address || '—',
        cell: ({ row }) => (
          <span {...stylex.props(topologyStyles.monoCell)}>
            {row.original.fqdn || row.original.ip_address || '—'}
          </span>
        ),
      },
      {
        id: 'action',
        header: 'Action',
        enableSorting: false,
        cell: ({ row }) => {
          const item = row.original;
          const hostId = item.external_id || item.name;
          return (
            <div {...stylex.props(localStyles.rowActions)}>
              <Button
                type="button"
                onClick={() => {
                  window.location.hash = `#/servers/${encodeURIComponent(hostId)}`;
                }}
              >
                Open server page
              </Button>
              {onViewHostMetrics ? (
                <Button type="button" onClick={() => onViewHostMetrics(hostId)}>
                  View Host Metrics
                </Button>
              ) : null}
              {canWriteCmdb ? (
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => handleOpenCreateModal(item)}
                >
                  Create CMDB record
                </Button>
              ) : null}
            </div>
          );
        },
      },
    ],
    [canWriteCmdb, onViewHostMetrics],
  );

  const unmonitoredColumns = useMemo<ColumnDef<CmdbDiffItem>[]>(
    () => [
      {
        accessorKey: 'name',
        header: 'CI Name',
        cell: ({ row }) => (
          <span {...stylex.props(topologyStyles.monoCell)}>{row.original.name}</span>
        ),
      },
      {
        id: 'sys_id',
        header: 'Sys ID',
        accessorFn: (item) => item.cmdb_sys_id || item.external_id || '—',
        cell: ({ row }) => (
          <span {...stylex.props(topologyStyles.monoCell)}>
            {row.original.cmdb_sys_id || row.original.external_id || '—'}
          </span>
        ),
      },
      {
        id: 'class',
        header: 'Class',
        accessorFn: (item) => item.cmdb_class || item.entity_type,
      },
      {
        id: 'fqdn_ip',
        header: 'FQDN / IP',
        accessorFn: (item) => item.fqdn || item.ip_address || '—',
        cell: ({ row }) => (
          <span {...stylex.props(topologyStyles.monoCell)}>
            {row.original.fqdn || row.original.ip_address || '—'}
          </span>
        ),
      },
    ],
    [],
  );

  return (
    <div {...stylex.props(topologyStyles.stack)} data-testid="cmdb-diff-tab">
      <Card>
        <div {...stylex.props(localStyles.summaryBar)}>
          <div {...stylex.props(topologyStyles.summaryRow)}>
            <Badge tone="ok">Matched Hosts: {matched_count}</Badge>
            <Badge tone={monitored_missing_from_cmdb.length > 0 ? 'warn' : 'ok'}>
              {MISSING_HEADING}: {monitored_missing_from_cmdb.length}
            </Badge>
            <Badge tone={cmdb_unmonitored.length > 0 ? 'crit' : 'ok'}>
              {UNMONITORED_HEADING}: {cmdb_unmonitored.length}
            </Badge>
          </div>
          <div {...stylex.props(localStyles.exportGroup)}>
            <Button type="button" onClick={handleExportCsv}>
              Export CSV
            </Button>
            <Button type="button" onClick={handleExportJson}>
              Export JSON
            </Button>
          </div>
        </div>
      </Card>

      {successMessage ? (
        <div role="status" {...stylex.props(localStyles.successBanner)}>
          {successMessage}
        </div>
      ) : null}

      <Card>
        <h3 {...stylex.props(topologyStyles.sectionTitle)}>{MISSING_HEADING}</h3>
        <DataTable
          label={MISSING_HEADING}
          columns={missingColumns}
          queryKey={['cmdb-missing', monitored_missing_from_cmdb.length, canWriteCmdb]}
          fetchPage={(page) =>
            Promise.resolve(paginateArray(monitored_missing_from_cmdb, page, 25))
          }
          initialPage={paginateArray(monitored_missing_from_cmdb, 0, 25)}
          height={320}
          initialSkeletonRows={8}
          getRowId={(item) => item.id}
          emptyMessage="All monitored hosts are present in ServiceNow CMDB."
        />
      </Card>

      <Card>
        <h3 {...stylex.props(topologyStyles.sectionTitle)}>{UNMONITORED_HEADING}</h3>
        <DataTable
          label={UNMONITORED_HEADING}
          columns={unmonitoredColumns}
          queryKey={['cmdb-unmonitored', cmdb_unmonitored.length]}
          fetchPage={(page) => Promise.resolve(paginateArray(cmdb_unmonitored, page, 25))}
          initialPage={paginateArray(cmdb_unmonitored, 0, 25)}
          height={320}
          initialSkeletonRows={8}
          getRowId={(item) => item.id}
          emptyMessage="All synced ServiceNow CIs are actively monitored."
        />
      </Card>

      <Modal
        open={selectedItem !== null}
        onClose={handleCloseModal}
        title="Create CMDB record"
        description="Explicitly create a ServiceNow Configuration Item for this monitored server."
        footer={
          <>
            <Button type="button" onClick={handleCloseModal} disabled={submitting}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={() => void handleConfirmCreate()}
              disabled={submitting || !onCreateCmdbRecord || dataMode === 'demo'}
            >
              {submitting ? 'Creating…' : 'Confirm & Create CMDB record'}
            </Button>
          </>
        }
      >
        {selectedItem ? (
          <div {...stylex.props(localStyles.modalBody)}>
            <p {...stylex.props(localStyles.confirmNotice)}>
              Confirm writing a new Configuration Item to ServiceNow CMDB. This action sends an
              audited request to your configured ServiceNow instance.
            </p>

            {dataMode === 'demo' ? (
              <div role="alert" {...stylex.props(topologyStyles.errorBanner)}>
                CMDB write-back is disabled in demo mode.
                <a href="#/integrations" {...stylex.props(localStyles.inlineLink)}>
                  Configure ServiceNow in Integrations
                </a>
              </div>
            ) : null}

            {modalError ? (
              <div role="alert" {...stylex.props(topologyStyles.errorBanner)}>
                {modalError}
                {isConnectorUnconfiguredError(modalError) ? (
                  <a href="#/integrations" {...stylex.props(localStyles.inlineLink)}>
                    Configure ServiceNow in Integrations
                  </a>
                ) : null}
              </div>
            ) : null}

            <ul {...stylex.props(topologyStyles.metaList)}>
              <li {...stylex.props(topologyStyles.metaRow)}>
                <span {...stylex.props(topologyStyles.metaKey)}>CI Name</span>
                <span {...stylex.props(topologyStyles.metaVal)}>{selectedItem.name}</span>
              </li>
              <li {...stylex.props(topologyStyles.metaRow)}>
                <span {...stylex.props(topologyStyles.metaKey)}>FQDN</span>
                <span {...stylex.props(topologyStyles.metaVal)}>{selectedItem.fqdn || '—'}</span>
              </li>
              <li {...stylex.props(topologyStyles.metaRow)}>
                <span {...stylex.props(topologyStyles.metaKey)}>IP Address</span>
                <span {...stylex.props(topologyStyles.metaVal)}>
                  {selectedItem.ip_address || '—'}
                </span>
              </li>
            </ul>

            <div {...stylex.props(localStyles.fieldGroup)}>
              <label htmlFor="cmdb-ci-class-select" {...stylex.props(localStyles.fieldLabel)}>
                ServiceNow CI Class (sys_class_name)
              </label>
              <Select
                id="cmdb-ci-class-select"
                aria-label="ServiceNow CI Class (sys_class_name)"
                value={ciClass}
                options={CI_CLASS_OPTIONS}
                onValueChange={(value) => setCiClass(value)}
              />
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
