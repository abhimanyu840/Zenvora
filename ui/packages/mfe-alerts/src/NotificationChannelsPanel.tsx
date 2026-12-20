import { useState, type FormEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Select,
  StatusPill,
  formatRelativeTime,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import type {
  CreateChannelInput,
  NotificationChannel,
  NotificationChannelConfig,
  NotificationChannelType,
} from './alertsApi';
import { alertsStyles } from './alerts.stylex';

export interface NotificationChannelsPanelProps {
  channels: NotificationChannel[];
  loading?: boolean;
  error?: string | null;
  canManageChannels?: boolean;
  testingChannelId?: string | null;
  deletingChannelId?: string | null;
  onCreateChannel: (input: CreateChannelInput) => Promise<void> | void;
  onTestChannel: (id: string) => Promise<void> | void;
  onDeleteChannel: (id: string) => Promise<void> | void;
}

const CHANNEL_TYPE_OPTIONS: Array<{ value: NotificationChannelType; label: string }> = [
  { value: 'webhook', label: 'Webhook' },
  { value: 'email', label: 'Email' },
  { value: 'slack', label: 'Slack' },
  { value: 'teams', label: 'Microsoft Teams' },
  { value: 'pagerduty', label: 'PagerDuty' },
  { value: 'servicenow', label: 'ServiceNow' },
  { value: 'jira', label: 'Jira' },
];

const CHANNEL_TYPE_LABELS: Record<NotificationChannelType, string> = {
  webhook: 'Webhook',
  email: 'Email',
  slack: 'Slack',
  teams: 'Teams',
  pagerduty: 'PagerDuty',
  servicenow: 'ServiceNow',
  jira: 'Jira',
};

const localStyles = stylex.create({
  sectionStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  helperText: {
    marginTop: '4px',
    marginBottom: 0,
    fontSize: '12px',
    color: tokens.textMuted,
    lineHeight: 1.4,
  },
  noticeBanner: {
    paddingTop: tokens.spaceSm,
    paddingRight: tokens.spaceMd,
    paddingBottom: tokens.spaceSm,
    paddingLeft: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.bgSurfaceElevated,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    color: tokens.textSecondary,
    fontSize: '12px',
  },
  metaRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
    marginTop: '6px',
    fontSize: '12px',
    color: tokens.textMuted,
  },
  errorDetail: {
    marginTop: '6px',
    fontSize: '12px',
    color: tokens.statusCrit,
    fontFamily: tokens.fontMono,
    wordBreak: 'break-word',
  },
  fullSpan: {
    gridColumn: '1 / -1',
  },
  submitRow: {
    display: 'flex',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: tokens.spaceSm,
    marginTop: tokens.spaceMd,
  },
});

function needsUrlField(type: NotificationChannelType): boolean {
  return type !== 'email';
}

function summarizeDestination(channel: NotificationChannel): string {
  if (channel.channel_type === 'email') {
    return channel.config?.recipient || channel.url || 'Email recipient';
  }
  if (channel.channel_type === 'slack') {
    const target = channel.config?.channel ? `${channel.config.channel} · ` : '';
    return `${target}${channel.url || 'Slack webhook'}`;
  }
  if (channel.channel_type === 'jira') {
    const key = channel.config?.project_key ? `[${channel.config.project_key}] ` : '';
    return `${key}${channel.url || 'Jira instance'}`;
  }
  return channel.url || CHANNEL_TYPE_LABELS[channel.channel_type];
}

function renderDeliveryStatus(channel: NotificationChannel) {
  if (channel.last_test_status === 'ok') {
    return <StatusPill tone="ok" label="Delivered" />;
  }
  if (channel.last_test_status === 'error') {
    return <StatusPill tone="crit" label="Failed" />;
  }
  return <StatusPill tone="neutral" label="Untested" />;
}

export function NotificationChannelsPanel({
  channels,
  loading = false,
  error = null,
  canManageChannels = true,
  testingChannelId = null,
  deletingChannelId = null,
  onCreateChannel,
  onTestChannel,
  onDeleteChannel,
}: NotificationChannelsPanelProps) {
  const [name, setName] = useState('');
  const [channelType, setChannelType] = useState<NotificationChannelType>('webhook');
  const [url, setUrl] = useState('');
  const [recipient, setRecipient] = useState('');
  const [slackChannel, setSlackChannel] = useState('');
  const [projectKey, setProjectKey] = useState('');
  // [HUMAN REVIEW] Only accept secret_ref (vault:// or env://), never raw secrets/passwords/API keys.
  const [secretRef, setSecretRef] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManageChannels || submitting) {
      return;
    }

    const trimmedName = name.trim();
    const trimmedUrl = url.trim();
    const trimmedRecipient = recipient.trim();
    const trimmedSlackChannel = slackChannel.trim();
    const trimmedProjectKey = projectKey.trim();
    const trimmedSecretRef = secretRef.trim();

    if (!trimmedName) {
      setFormError('Channel name is required.');
      return;
    }
    if (channelType === 'email' && !trimmedRecipient) {
      setFormError('Recipient email address is required for email channels.');
      return;
    }
    if (needsUrlField(channelType) && !trimmedUrl) {
      setFormError('Destination URL is required for this channel type.');
      return;
    }
    if (channelType === 'jira' && !trimmedProjectKey) {
      setFormError('Jira project key is required.');
      return;
    }

    const config: NotificationChannelConfig = {};
    if (channelType === 'email' && trimmedRecipient) {
      config.recipient = trimmedRecipient;
    }
    if (channelType === 'slack' && trimmedSlackChannel) {
      config.channel = trimmedSlackChannel;
    }
    if (channelType === 'jira' && trimmedProjectKey) {
      config.project_key = trimmedProjectKey;
    }

    setFormError(null);
    setSubmitting(true);
    try {
      await onCreateChannel({
        name: trimmedName,
        channel_type: channelType,
        url: needsUrlField(channelType) ? trimmedUrl : '',
        secret_ref: trimmedSecretRef || null,
        config: Object.keys(config).length > 0 ? config : undefined,
        enabled: true,
      });
      setName('');
      setUrl('');
      setRecipient('');
      setSlackChannel('');
      setProjectKey('');
      setSecretRef('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to create notification channel.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div {...stylex.props(alertsStyles.stack)}>
      <Card>
        <div {...stylex.props(alertsStyles.titleRow)}>
          <h3 {...stylex.props(alertsStyles.title)}>Add Notification Channel</h3>
          <Badge tone="neutral">{channels.length} configured</Badge>
        </div>

        {!canManageChannels ? (
          <div {...stylex.props(localStyles.noticeBanner)} role="status">
            Read-only view: channel creation, testing, and deletion require administrator
            permissions (<code>webhooks:write</code>).
          </div>
        ) : null}

        {error ? (
          <div {...stylex.props(alertsStyles.errorBanner)} role="alert">
            {error}
          </div>
        ) : null}

        {formError ? (
          <div {...stylex.props(alertsStyles.errorBanner)} role="alert">
            {formError}
          </div>
        ) : null}

        <form onSubmit={handleSubmit}>
          <div {...stylex.props(alertsStyles.formGrid)}>
            <label {...stylex.props(alertsStyles.label)}>
              Channel name
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Ops Slack"
                disabled={!canManageChannels || submitting}
                required
              />
            </label>

            <label {...stylex.props(alertsStyles.label)}>
              Channel type
              <Select
                aria-label="Channel type"
                value={channelType}
                options={CHANNEL_TYPE_OPTIONS}
                onValueChange={(value) => {
                  setChannelType(value as NotificationChannelType);
                  setFormError(null);
                }}
                disabled={!canManageChannels || submitting}
              />
            </label>

            {channelType === 'email' ? (
              <label {...stylex.props(alertsStyles.label)}>
                Recipient email
                <Input
                  type="email"
                  value={recipient}
                  onChange={(e) => setRecipient(e.target.value)}
                  placeholder="oncall@company.internal"
                  disabled={!canManageChannels || submitting}
                  required
                />
              </label>
            ) : (
              <label {...stylex.props(alertsStyles.label)}>
                Destination URL
                <Input
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://hooks.internal/alerts"
                  disabled={!canManageChannels || submitting}
                  required
                />
              </label>
            )}

            {channelType === 'slack' ? (
              <label {...stylex.props(alertsStyles.label)}>
                Slack channel
                <Input
                  value={slackChannel}
                  onChange={(e) => setSlackChannel(e.target.value)}
                  placeholder="#ops-alerts"
                  disabled={!canManageChannels || submitting}
                />
              </label>
            ) : null}

            {channelType === 'jira' ? (
              <label {...stylex.props(alertsStyles.label)}>
                Jira project key
                <Input
                  value={projectKey}
                  onChange={(e) => setProjectKey(e.target.value)}
                  placeholder="OPS"
                  disabled={!canManageChannels || submitting}
                  required
                />
              </label>
            ) : null}

            <div {...stylex.props(localStyles.fullSpan)}>
              <label {...stylex.props(alertsStyles.label)}>
                Secret reference (secret_ref)
                <Input
                  value={secretRef}
                  onChange={(e) => setSecretRef(e.target.value)}
                  placeholder="vault://kv/alerts/slack-webhook or env://SLACK_WEBHOOK_SECRET"
                  disabled={!canManageChannels || submitting}
                />
              </label>
              <p {...stylex.props(localStyles.helperText)}>
                Reference a secret stored in Vault (<code>vault://...</code>) or environment
                variables (<code>env://...</code>). Raw API keys, tokens, and passwords are never
                accepted or stored in the UI.
              </p>
            </div>
          </div>

          <div {...stylex.props(localStyles.submitRow)}>
            <Button
              type="submit"
              variant="primary"
              disabled={!canManageChannels || submitting}
            >
              {submitting ? 'Saving...' : 'Add channel'}
            </Button>
          </div>
        </form>
      </Card>

      <div {...stylex.props(localStyles.sectionStack)}>
        {loading && channels.length === 0 ? (
          <Card>
            <EmptyState message="Loading notification channels..." />
          </Card>
        ) : channels.length === 0 ? (
          <EmptyState
            icon="bell"
            title="No notification channels configured"
            description="Add an email, Slack, Teams, Webhook, PagerDuty, ServiceNow, or Jira destination to route alert notifications."
          />
        ) : (
          channels.map((channel) => {
            const isTesting = testingChannelId === channel.id;
            const isDeleting = deletingChannelId === channel.id;
            return (
              <Card key={channel.id}>
                <div {...stylex.props(alertsStyles.ruleCard)}>
                  <div>
                    <div {...stylex.props(localStyles.metaRow)}>
                      <h4 {...stylex.props(alertsStyles.ruleTitle)}>{channel.name}</h4>
                      <Badge tone="neutral">{CHANNEL_TYPE_LABELS[channel.channel_type]}</Badge>
                      {renderDeliveryStatus(channel)}
                    </div>
                    <p {...stylex.props(alertsStyles.ruleExpr)}>
                      {summarizeDestination(channel)}
                    </p>
                    <div {...stylex.props(localStyles.metaRow)}>
                      <span>
                        Last tested:{' '}
                        {channel.last_tested_at
                          ? formatRelativeTime(channel.last_tested_at)
                          : 'Never'}
                      </span>
                      {channel.secret_ref ? (
                        <span>
                          Secret ref: <code>{channel.secret_ref}</code>
                        </span>
                      ) : null}
                    </div>
                    {channel.last_test_status === 'error' && channel.last_test_error ? (
                      <div {...stylex.props(localStyles.errorDetail)} role="status">
                        {channel.last_test_error}
                      </div>
                    ) : null}
                  </div>

                  <div {...stylex.props(alertsStyles.actions)}>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!canManageChannels || isTesting || isDeleting}
                      onClick={() => onTestChannel(channel.id)}
                    >
                      {isTesting ? 'Sending...' : 'Send test'}
                    </Button>
                    <Button
                      type="button"
                      variant="danger"
                      disabled={!canManageChannels || isDeleting || isTesting}
                      onClick={() => onDeleteChannel(channel.id)}
                    >
                      {isDeleting ? 'Deleting...' : 'Delete'}
                    </Button>
                  </div>
                </div>
              </Card>
            );
          })
        )}
      </div>
    </div>
  );
}
