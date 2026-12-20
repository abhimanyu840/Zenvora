import { useState, type FormEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Button,
  Card,
  DataTable,
  Drawer,
  EmptyState,
  Input,
  paginateArray,
  Select,
  StatusPill,
  type ColumnDef,
  type StatusPillTone,
  type ToastItem,
} from '@zenvora/design-system';
import { useAppDispatch, useAppSelector } from '@zenvora/shell';
import {
  getCatalogByCategory,
  type IntegrationCatalogItem,
} from '../catalog/integrationCatalog';
import { AllowPrivateField } from '../components/AllowPrivateField';
import {
  IntegrationCatalogCard,
  type IntegrationCardStatus,
} from '../components/IntegrationCatalogCard';
import { SecretRefField } from '../components/SecretRefField';
import {
  createNotificationChannel,
  deleteNotificationChannel,
  testNotificationChannel,
  type NotificationChannel,
  type NotificationChannelType,
} from '../connectionsApi';
import { connectionsStyles } from '../connections.stylex';
import { setNotificationChannels } from '../connectionsSlice';
import { classifyConnectorError } from '../errorClassifier';
import { validateEndpointUrl, validateSecretRef } from '../validation';

const EMPTY_CHANNELS: NotificationChannel[] = [];

export interface NotificationsTabProps {
  onNotify: (toast: Omit<ToastItem, 'id'>) => void;
}

function channelStatusTone(ch: NotificationChannel): { label: string; tone: StatusPillTone } {
  if (!ch.enabled) {
    return { label: 'Disabled', tone: 'neutral' };
  }
  const testStatus = (ch.last_test_status ?? '').toLowerCase();
  if (testStatus === 'error' || testStatus === 'failed') {
    return { label: 'Error', tone: 'crit' };
  }
  if (testStatus === 'ok' || testStatus === 'healthy') {
    return { label: 'Healthy', tone: 'ok' };
  }
  return { label: 'Enabled', tone: 'info' };
}

export function NotificationsTab({ onNotify }: NotificationsTabProps) {
  const dispatch = useAppDispatch();
  const token = useAppSelector((s) => s.auth.token);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const channels = useAppSelector(
    (s) => s.connections?.notificationChannels ?? EMPTY_CHANNELS,
  );

  const catalogItems = getCatalogByCategory('notifications');

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [channelType, setChannelType] = useState<NotificationChannelType>('slack');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [urlPlaceholder, setUrlPlaceholder] = useState('https://hooks.slack.com/services/T000/B000/XXX');
  const [secretRef, setSecretRef] = useState('');
  const [allowPrivate, setAllowPrivate] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const openCreateForCatalog = (item?: IntegrationCatalogItem) => {
    setChannelType((item?.channelType as NotificationChannelType | undefined) ?? 'slack');
    setName(item ? `${item.name} Alerts` : '');
    setUrl('');
    setUrlPlaceholder(
      item?.defaultUrlPlaceholder ?? 'https://automation.corp.internal/hooks/zenvora',
    );
    setSecretRef('');
    setAllowPrivate(false);
    setEnabled(true);
    setFormError(null);
    setDrawerOpen(true);
  };

  // [HUMAN REVIEW] T-32-09: Client validates webhook URL via validateEndpointUrl & secret_ref via validateSecretRef; backend enforces validate_webhook_url SSRF guard
  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setActionError(null);

    if (!name.trim()) {
      setFormError('Channel name is required');
      return;
    }
    const urlErr = validateEndpointUrl(url, { allowedSchemes: ['http', 'https'] });
    if (urlErr) {
      setFormError(urlErr);
      return;
    }
    const secErr = validateSecretRef(secretRef);
    if (secErr) {
      setFormError(secErr);
      return;
    }

    const payload = {
      name: name.trim(),
      channel_type: channelType,
      url: url.trim(),
      secret_ref: secretRef.trim(),
      config: { allow_private: allowPrivate },
      enabled,
    };

    if (dataMode === 'demo') {
      const created: NotificationChannel = {
        id: `demo-chan-${Date.now()}`,
        ...payload,
        has_secret: Boolean(payload.secret_ref),
        last_test_status: 'ok',
        last_tested_at: new Date().toISOString(),
        last_test_detail: 'Demo webhook delivery succeeded',
      };
      dispatch(setNotificationChannels([created, ...channels]));
      setDrawerOpen(false);
      onNotify({ title: 'Notification channel added (demo)', description: created.name, tone: 'ok' });
      return;
    }

    setSaving(true);
    try {
      const created = await createNotificationChannel(payload, token);
      dispatch(setNotificationChannels([created, ...channels]));
      setDrawerOpen(false);
      onNotify({ title: 'Notification channel created', description: created.name, tone: 'ok' });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to create notification channel');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (ch: NotificationChannel) => {
    setActionError(null);
    if (dataMode === 'demo') {
      const testedAt = new Date().toISOString();
      dispatch(
        setNotificationChannels(
          channels.map((item) =>
            item.id === ch.id
              ? {
                  ...item,
                  last_test_status: 'ok',
                  last_tested_at: testedAt,
                  last_test_detail: 'Demo test delivery succeeded (200 OK)',
                }
              : item,
          ),
        ),
      );
      onNotify({ title: 'Test alert delivered (demo)', description: ch.name, tone: 'ok' });
      return;
    }

    setTestingId(ch.id);
    try {
      const res = await testNotificationChannel(ch.id, token);
      dispatch(
        setNotificationChannels(
          channels.map((item) =>
            item.id === ch.id
              ? {
                  ...item,
                  last_test_status: res.status,
                  last_tested_at: res.tested_at,
                  last_test_detail: res.detail,
                }
              : item,
          ),
        ),
      );
      if (res.status === 'ok') {
        onNotify({ title: 'Test notification sent', description: ch.name, tone: 'ok' });
      } else {
        setActionError(res.detail || `Test delivery failed for ${ch.name}`);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to test notification channel');
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (ch: NotificationChannel) => {
    setActionError(null);
    if (dataMode === 'demo') {
      dispatch(setNotificationChannels(channels.filter((item) => item.id !== ch.id)));
      onNotify({ title: 'Notification channel deleted (demo)', description: ch.name, tone: 'ok' });
      return;
    }

    setDeletingId(ch.id);
    try {
      await deleteNotificationChannel(ch.id, token);
      dispatch(setNotificationChannels(channels.filter((item) => item.id !== ch.id)));
      onNotify({ title: 'Notification channel deleted', description: ch.name, tone: 'ok' });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete notification channel');
    } finally {
      setDeletingId(null);
    }
  };

  const classifiedActionError = actionError ? classifyConnectorError(actionError) : null;
  const classifiedFormError = formError ? classifyConnectorError(formError) : null;

  return (
    <div {...stylex.props(connectionsStyles.stack)}>
      <Card>
        <div {...stylex.props(connectionsStyles.formStack)}>
          <div {...stylex.props(connectionsStyles.toolbar)}>
            <div>
              <h2 {...stylex.props(connectionsStyles.title)}>Notification Channels</h2>
              <p {...stylex.props(connectionsStyles.fieldHint)}>
                Route firing and resolved incident alerts to Slack, PagerDuty, Microsoft Teams, webhooks, or email.
              </p>
            </div>
            <Button type="button" variant="primary" onClick={() => openCreateForCatalog()}>
              Add Channel
            </Button>
          </div>

          <div {...stylex.props(connectionsStyles.catalogGrid)}>
            {catalogItems.map((item) => {
              const matching = channels.filter((c) => c.channel_type === item.channelType);
              const errored = matching.find(
                (c) => (c.last_test_status ?? '').toLowerCase() === 'error',
              );
              const active = matching.find((c) => c.enabled);
              const cardStatus: IntegrationCardStatus = errored
                ? 'Error'
                : active
                  ? 'Connected'
                  : 'Not connected';

              return (
                <IntegrationCatalogCard
                  key={item.id}
                  item={item}
                  status={cardStatus}
                  dataFlow={
                    active
                      ? {
                          lastSuccessAt: active.last_tested_at,
                          itemsSynced: matching.length,
                        }
                      : undefined
                  }
                  errorSummary={errored?.last_test_detail ?? undefined}
                  onConnect={openCreateForCatalog}
                />
              );
            })}
          </div>
        </div>
      </Card>

      <Card>
        <div {...stylex.props(connectionsStyles.formStack)}>
          <h3 {...stylex.props(connectionsStyles.sectionTitle)}>Configured Channels</h3>

          {classifiedActionError ? (
            <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
              <strong>{classifiedActionError.title}:</strong> {classifiedActionError.summary}{' '}
              <span>{classifiedActionError.remediation}</span>
            </div>
          ) : null}

          {channels.length === 0 ? (
            <EmptyState
              icon="alerts"
              title="No notification channels configured"
              description="Connect Slack, PagerDuty, Microsoft Teams, or a webhook to receive alert notifications."
              primaryAction={
                <Button type="button" variant="primary" onClick={() => openCreateForCatalog()}>
                  Add Channel
                </Button>
              }
            />
          ) : (
            <DataTable<NotificationChannel>
              label="Notification Channels"
              columns={
                [
                  {
                    accessorKey: 'name',
                    header: 'Name',
                  },
                  {
                    accessorKey: 'channel_type',
                    header: 'Type',
                    cell: ({ row }) => (
                      <span {...stylex.props(connectionsStyles.monoCell)}>
                        {row.original.channel_type}
                      </span>
                    ),
                  },
                  {
                    accessorKey: 'url',
                    header: 'Endpoint',
                    cell: ({ row }) => (
                      <span {...stylex.props(connectionsStyles.monoCell)}>
                        {row.original.url}
                      </span>
                    ),
                  },
                  {
                    id: 'status',
                    header: 'Status',
                    accessorFn: (c) => channelStatusTone(c).label,
                    cell: ({ row }) => {
                      const st = channelStatusTone(row.original);
                      return <StatusPill tone={st.tone} label={st.label} />;
                    },
                  },
                  {
                    id: 'actions',
                    header: 'Actions',
                    enableSorting: false,
                    cell: ({ row }) => (
                      <div {...stylex.props(connectionsStyles.actions)}>
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={testingId === row.original.id || deletingId === row.original.id}
                          onClick={() => void handleTest(row.original)}
                        >
                          {testingId === row.original.id ? 'Testing...' : 'Test'}
                        </Button>
                        <Button
                          type="button"
                          variant="danger"
                          disabled={deletingId === row.original.id || testingId === row.original.id}
                          onClick={() => void handleDelete(row.original)}
                        >
                          {deletingId === row.original.id ? 'Deleting...' : 'Delete'}
                        </Button>
                      </div>
                    ),
                  },
                ] satisfies ColumnDef<NotificationChannel>[]
              }
              queryKey={[
                'connections-notification-channels',
                channels.length,
                testingId ?? '',
                deletingId ?? '',
                channels.map((c) => `${c.id}:${c.last_test_status ?? ''}`).join(','),
              ]}
              fetchPage={(page) => Promise.resolve(paginateArray(channels, page, 25))}
              initialPage={paginateArray(channels, 0, 25)}
              height={320}
              initialSkeletonRows={6}
              getRowId={(ch) => ch.id}
              emptyMessage="No notification channels configured."
            />
          )}
        </div>
      </Card>

      {drawerOpen ? (
        <Drawer
          open={true}
          side="right"
          title="Add Notification Channel"
          description="Configure an outbound alert channel using a pointer-only secret_ref."
          onClose={() => {
            if (!saving) setDrawerOpen(false);
          }}
          footer={
            <div {...stylex.props(connectionsStyles.actions)}>
              <Button
                type="button"
                variant="secondary"
                disabled={saving}
                onClick={() => setDrawerOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                form="notification-channel-form"
                variant="primary"
                disabled={saving}
              >
                {saving ? 'Saving...' : 'Save Channel'}
              </Button>
            </div>
          }
        >
          <form
            id="notification-channel-form"
            onSubmit={(e) => void handleCreate(e)}
            {...stylex.props(connectionsStyles.formStack)}
          >
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Channel Type</span>
              <Select
                aria-label="Channel Type"
                value={channelType}
                disabled={saving}
                onChange={(e) => setChannelType(e.target.value as NotificationChannelType)}
              >
                <option value="slack">slack</option>
                <option value="pagerduty">pagerduty</option>
                <option value="teams">teams</option>
                <option value="webhook">webhook</option>
                <option value="email">email</option>
              </Select>
            </label>

            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Channel Name</span>
              <Input
                aria-label="Channel Name"
                value={name}
                disabled={saving}
                onChange={(e) => setName(e.target.value)}
                placeholder="SRE PagerDuty Critical"
              />
            </label>

            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Webhook / Endpoint URL</span>
              <Input
                aria-label="Channel URL"
                value={url}
                disabled={saving}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={urlPlaceholder}
              />
            </label>

            <SecretRefField
              value={secretRef}
              onChange={setSecretRef}
              disabled={saving}
              label="Channel Credential Reference"
            />

            <AllowPrivateField
              checked={allowPrivate}
              onChange={setAllowPrivate}
              disabled={saving}
            />

            <label {...stylex.props(connectionsStyles.checkboxRow)}>
              <input
                type="checkbox"
                aria-label="Channel Enabled"
                checked={enabled}
                disabled={saving}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              <span>Enabled</span>
            </label>

            {classifiedFormError ? (
              <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
                <strong>{classifiedFormError.title}:</strong> {classifiedFormError.summary}{' '}
                <span>{classifiedFormError.remediation}</span>
              </div>
            ) : null}
          </form>
        </Drawer>
      ) : null}
    </div>
  );
}
