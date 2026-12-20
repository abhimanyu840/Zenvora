import { useEffect, useMemo, useState, type FormEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  Input,
  Select,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import {
  KNOWN_METRIC_CATALOG,
  findCatalogMetric,
} from '@zenvora/mfe-metrics';
import {
  type AlertAggregation,
  type AlertOperator,
  type AlertRule,
  type AlertSeverity,
  type AlertTargetType,
  type CreateAlertRuleInput,
  type NotificationChannel,
  type RulePreviewInput,
  type RulePreviewResponse,
} from './alertsApi';
import {
  ALERT_TEMPLATES,
  type AlertTemplate,
  formatRuleCondition,
  formatScopeLabel,
  isSafeRunbookUrl,
} from './ruleTemplates';
import { RuleBacktestChart } from './RuleBacktestChart';

const CUSTOM_METRIC_SENTINEL = '__custom__';

const DURATION_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '60', label: '1m (1 minute)' },
  { value: '180', label: '3m (3 minutes)' },
  { value: '300', label: '5m (5 minutes)' },
  { value: '600', label: '10m (10 minutes)' },
  { value: '900', label: '15m (15 minutes)' },
  { value: '1800', label: '30m (30 minutes)' },
  { value: '3600', label: '1h (1 hour)' },
];

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceLg,
  },
  headerRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  heading: {
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    fontSize: '16px',
    fontWeight: 700,
    color: tokens.textPrimary,
  },
  templateBar: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
  },
  templateLabel: {
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.textMuted,
  },
  templatePills: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  templatePill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    paddingTop: '6px',
    paddingRight: '12px',
    paddingBottom: '6px',
    paddingLeft: '12px',
    borderRadius: tokens.radiusPill,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgSurfaceElevated,
    color: tokens.textSecondary,
    fontSize: '12px',
    fontWeight: 600,
    fontFamily: tokens.fontSans,
    cursor: 'pointer',
  },
  templatePillActive: {
    borderColor: tokens.accentPrimary,
    backgroundColor: tokens.accentSoft,
    color: tokens.accentPrimary,
  },
  sentenceBox: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
    paddingTop: tokens.spaceMd,
    paddingRight: tokens.spaceMd,
    paddingBottom: tokens.spaceMd,
    paddingLeft: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurfaceElevated,
    fontSize: '14px',
    lineHeight: 1.6,
    color: tokens.textPrimary,
  },
  sentenceWord: {
    fontWeight: 600,
    color: tokens.textSecondary,
  },
  channelPicker: {
    display: 'inline-flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px',
  },
  channelChip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    paddingTop: '4px',
    paddingRight: '10px',
    paddingBottom: '4px',
    paddingLeft: '10px',
    borderRadius: tokens.radiusPill,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgSurface,
    color: tokens.textSecondary,
    fontSize: '12px',
    fontWeight: 600,
    fontFamily: tokens.fontSans,
    cursor: 'pointer',
  },
  channelChipSelected: {
    borderColor: tokens.accentPrimary,
    backgroundColor: tokens.accentSoft,
    color: tokens.accentPrimary,
  },
  mutedHint: {
    fontSize: '12px',
    color: tokens.textMuted,
  },
  inlineGroup: {
    display: 'inline-flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px',
  },
  summaryLine: {
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    fontSize: '13px',
    color: tokens.textSecondary,
  },
  metaGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
    gap: tokens.spaceMd,
    alignItems: 'start',
  },
  label: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.textMuted,
  },
  textarea: {
    minHeight: '64px',
    backgroundColor: tokens.bgInput,
    color: tokens.textPrimary,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    borderRadius: tokens.radiusSm,
    paddingTop: '8px',
    paddingRight: '10px',
    paddingBottom: '8px',
    paddingLeft: '10px',
    fontSize: '13px',
    fontFamily: tokens.fontSans,
    resize: 'vertical',
  },
  warnBanner: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
    paddingTop: tokens.spaceMd,
    paddingRight: tokens.spaceMd,
    paddingBottom: tokens.spaceMd,
    paddingLeft: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.statusWarn,
    backgroundColor: tokens.statusWarnSoft,
    color: tokens.statusWarn,
    fontSize: '13px',
    fontWeight: 600,
  },
  checkboxLabel: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: tokens.spaceSm,
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.textPrimary,
    cursor: 'pointer',
  },
  errorText: {
    fontSize: '12px',
    color: tokens.statusCrit,
    fontWeight: 600,
  },
  actionsRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceMd,
  },
  buttonGroup: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
});

export interface GuidedRuleBuilderProps {
  channels: NotificationChannel[];
  initialRule?: AlertRule | null;
  mode?: 'create' | 'edit' | 'duplicate';
  initialMetric?: string;
  initialThreshold?: number;
  saving?: boolean;
  preview?: RulePreviewResponse | null;
  previewLoading?: boolean;
  onPreview?: (input: RulePreviewInput) => void | Promise<void>;
  onSubmit: (input: CreateAlertRuleInput) => void | Promise<void>;
  onCancel?: () => void;
}

function isKnownCatalogId(metricId: string): boolean {
  return KNOWN_METRIC_CATALOG.some((entry) => entry.id === metricId);
}

function buildInitialName(
  initialRule: AlertRule | null | undefined,
  mode: 'create' | 'edit' | 'duplicate',
  initialMetric?: string,
): string {
  if (initialRule) {
    return mode === 'duplicate' ? `${initialRule.name} (Copy)` : initialRule.name;
  }
  if (initialMetric) {
    const entry = findCatalogMetric(initialMetric);
    return entry ? `${entry.label} alert` : `${initialMetric} alert`;
  }
  return ALERT_TEMPLATES[0].name;
}

export function GuidedRuleBuilder({
  channels,
  initialRule = null,
  mode = 'create',
  initialMetric,
  initialThreshold,
  saving = false,
  preview = null,
  previewLoading = false,
  onPreview,
  onSubmit,
  onCancel,
}: GuidedRuleBuilderProps) {
  const defaultTemplate = ALERT_TEMPLATES[0];

  const startingMetric =
    initialRule?.metric_name ?? initialMetric?.trim() ?? defaultTemplate.metric_name;
  const startingThreshold =
    initialRule?.threshold ??
    (initialThreshold !== undefined && Number.isFinite(initialThreshold)
      ? initialThreshold
      : defaultTemplate.threshold);

  const [activeTemplateId, setActiveTemplateId] = useState<string | null>(
    initialRule || initialMetric ? null : defaultTemplate.id,
  );
  const [name, setName] = useState(() =>
    buildInitialName(initialRule, mode, initialMetric),
  );
  const [metricSelection, setMetricSelection] = useState(() =>
    isKnownCatalogId(startingMetric) ? startingMetric : CUSTOM_METRIC_SENTINEL,
  );
  const [customMetric, setCustomMetric] = useState(() =>
    isKnownCatalogId(startingMetric) ? '' : startingMetric,
  );
  const [aggregation, setAggregation] = useState<AlertAggregation>(
    initialRule?.aggregation ?? defaultTemplate.aggregation,
  );
  const [operator, setOperator] = useState<AlertOperator>(
    initialRule?.operator ?? defaultTemplate.operator,
  );
  const [thresholdText, setThresholdText] = useState(String(startingThreshold));
  const [windowSecondsText, setWindowSecondsText] = useState(
    String(initialRule?.window_seconds ?? defaultTemplate.window_seconds),
  );
  const [targetType, setTargetType] = useState<AlertTargetType>(
    initialRule?.target_type ?? 'all',
  );
  const [targetValue, setTargetValue] = useState(initialRule?.target_value ?? '');
  const [channelIds, setChannelIds] = useState<string[]>(
    initialRule?.channel_ids ?? [],
  );
  const [severity, setSeverity] = useState<AlertSeverity>(
    initialRule?.severity ?? defaultTemplate.severity,
  );
  const [owner, setOwner] = useState(initialRule?.owner ?? '');
  const [description, setDescription] = useState(
    initialRule?.description ??
      (initialRule || initialMetric ? '' : defaultTemplate.description),
  );
  const [runbookUrl, setRunbookUrl] = useState(initialRule?.runbook_url ?? '');
  const [confirmNoChannel, setConfirmNoChannel] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (initialRule) {
      const m = initialRule.metric_name;
      setActiveTemplateId(null);
      setName(mode === 'duplicate' ? `${initialRule.name} (Copy)` : initialRule.name);
      setMetricSelection(isKnownCatalogId(m) ? m : CUSTOM_METRIC_SENTINEL);
      setCustomMetric(isKnownCatalogId(m) ? '' : m);
      setAggregation(initialRule.aggregation);
      setOperator(initialRule.operator);
      setThresholdText(String(initialRule.threshold));
      setWindowSecondsText(String(initialRule.window_seconds));
      setTargetType(initialRule.target_type ?? 'all');
      setTargetValue(initialRule.target_value ?? '');
      setChannelIds(initialRule.channel_ids ?? []);
      setSeverity(initialRule.severity);
      setOwner(initialRule.owner ?? '');
      setDescription(initialRule.description ?? '');
      setRunbookUrl(initialRule.runbook_url ?? '');
      setConfirmNoChannel(false);
      setValidationError(null);
    } else if (initialMetric && initialMetric.trim()) {
      const m = initialMetric.trim();
      setActiveTemplateId(null);
      setName(buildInitialName(null, 'create', m));
      setMetricSelection(isKnownCatalogId(m) ? m : CUSTOM_METRIC_SENTINEL);
      setCustomMetric(isKnownCatalogId(m) ? '' : m);
      if (initialThreshold !== undefined && Number.isFinite(initialThreshold)) {
        setThresholdText(String(initialThreshold));
      }
      setValidationError(null);
    }
  }, [initialMetric, initialRule, initialThreshold, mode]);

  const effectiveMetricName =
    metricSelection === CUSTOM_METRIC_SENTINEL
      ? customMetric.trim()
      : metricSelection;

  const catalogEntry = useMemo(
    () => findCatalogMetric(effectiveMetricName),
    [effectiveMetricName],
  );
  const metricLabel = catalogEntry?.label ?? (effectiveMetricName || 'metric');
  const metricUnit = catalogEntry?.unit ?? '';

  const parsedThreshold = Number(thresholdText);
  const parsedWindow = Number(windowSecondsText) || 300;

  const isCriticalWithoutChannel =
    severity === 'critical' && channelIds.length === 0;
  const runbookInvalid = !isSafeRunbookUrl(runbookUrl);

  const plainEnglishSummary = useMemo(() => {
    const cond = formatRuleCondition({
      metric_name: effectiveMetricName || 'system.cpu.utilization',
      aggregation,
      operator,
      threshold: Number.isFinite(parsedThreshold) ? parsedThreshold : 0,
      window_seconds: parsedWindow,
    });
    const scope = formatScopeLabel(targetType, targetValue);
    return `${cond} on ${scope}.`;
  }, [
    aggregation,
    effectiveMetricName,
    operator,
    parsedThreshold,
    parsedWindow,
    targetType,
    targetValue,
  ]);

  const applyTemplate = (tpl: AlertTemplate) => {
    setActiveTemplateId(tpl.id);
    setName(tpl.name);
    setMetricSelection(
      isKnownCatalogId(tpl.metric_name)
        ? tpl.metric_name
        : CUSTOM_METRIC_SENTINEL,
    );
    setCustomMetric(
      isKnownCatalogId(tpl.metric_name) ? '' : tpl.metric_name,
    );
    setAggregation(tpl.aggregation);
    setOperator(tpl.operator);
    setThresholdText(String(tpl.threshold));
    setWindowSecondsText(String(tpl.window_seconds));
    setTargetType(tpl.target_type);
    setTargetValue(tpl.target_value);
    setSeverity(tpl.severity);
    setDescription(tpl.description);
    setConfirmNoChannel(false);
    setValidationError(null);
  };

  const toggleChannel = (id: string) => {
    setChannelIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
    setConfirmNoChannel(false);
  };

  const buildPayload = (
    overrideTemplate?: AlertTemplate,
  ): CreateAlertRuleInput => {
    if (overrideTemplate) {
      return {
        name: overrideTemplate.name,
        metric_name: overrideTemplate.metric_name,
        aggregation: overrideTemplate.aggregation,
        operator: overrideTemplate.operator,
        threshold: overrideTemplate.threshold,
        window_seconds: overrideTemplate.window_seconds,
        severity: overrideTemplate.severity,
        enabled: true,
        description: overrideTemplate.description,
        target_type: overrideTemplate.target_type,
        target_value: overrideTemplate.target_value,
        channel_ids: channelIds,
        owner: owner.trim() || undefined,
      };
    }
    return {
      name: name.trim(),
      metric_name: effectiveMetricName,
      aggregation,
      operator,
      threshold: parsedThreshold,
      window_seconds: parsedWindow,
      severity,
      enabled: initialRule ? initialRule.enabled : true,
      description: description.trim() || undefined,
      runbook_url: runbookUrl.trim() || undefined,
      target_type: targetType,
      target_value: targetType === 'all' ? '' : targetValue.trim(),
      channel_ids: channelIds,
      owner: owner.trim() || undefined,
    };
  };

  const handleCreateFromActiveTemplate = () => {
    const tpl =
      ALERT_TEMPLATES.find((item) => item.id === activeTemplateId) ??
      ALERT_TEMPLATES[0];
    applyTemplate(tpl);
    if (tpl.severity === 'critical' && channelIds.length === 0 && !confirmNoChannel) {
      setValidationError(
        'Select at least one notification channel or confirm saving without a channel.',
      );
      return;
    }
    setValidationError(null);
    void onSubmit(buildPayload(tpl));
  };

  const handlePreviewClick = () => {
    if (!effectiveMetricName) {
      setValidationError('Select or enter a metric name before previewing.');
      return;
    }
    if (!Number.isFinite(parsedThreshold)) {
      setValidationError('Enter a valid numeric threshold before previewing.');
      return;
    }
    setValidationError(null);
    void onPreview?.({
      metric_name: effectiveMetricName,
      aggregation,
      operator,
      threshold: parsedThreshold,
      window_seconds: parsedWindow,
      target_type: targetType,
      target_value: targetType === 'all' ? '' : targetValue.trim(),
    });
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setValidationError('Rule name is required.');
      return;
    }
    if (!effectiveMetricName) {
      setValidationError('Metric name is required.');
      return;
    }
    if (!Number.isFinite(parsedThreshold)) {
      setValidationError('Threshold must be a valid number.');
      return;
    }
    if (targetType !== 'all' && !targetValue.trim()) {
      setValidationError(`Enter a ${targetType} value for the target scope.`);
      return;
    }
    if (runbookInvalid) {
      setValidationError(
        'Runbook link must start with http:// or https://.',
      );
      return;
    }
    if (isCriticalWithoutChannel && !confirmNoChannel) {
      setValidationError(
        'Critical rules require a notification channel or explicit confirmation to save without one.',
      );
      return;
    }
    setValidationError(null);
    void onSubmit(buildPayload());
  };

  const metricOptions = useMemo(
    () => [
      ...KNOWN_METRIC_CATALOG.map((entry) => ({
        value: entry.id,
        label: `${entry.label} (${entry.id})`,
      })),
      { value: CUSTOM_METRIC_SENTINEL, label: 'Custom metric...' },
    ],
    [],
  );

  return (
    <Card>
      <form onSubmit={handleSubmit} {...stylex.props(styles.root)}>
        <div {...stylex.props(styles.headerRow)}>
          <h2 {...stylex.props(styles.heading)}>
            {mode === 'edit'
              ? 'Edit Alert Rule'
              : mode === 'duplicate'
                ? 'Duplicate Alert Rule'
                : 'Create Alert Rule'}
          </h2>
          {onCancel ? (
            <Button type="button" onClick={onCancel}>
              Cancel
            </Button>
          ) : null}
        </div>

        <div {...stylex.props(styles.templateBar)}>
          <div {...stylex.props(styles.headerRow)}>
            <span {...stylex.props(styles.templateLabel)}>
              Start from a template:
            </span>
            <Button
              type="button"
              onClick={handleCreateFromActiveTemplate}
              disabled={saving}
            >
              Create from template
            </Button>
          </div>
          <div {...stylex.props(styles.templatePills)}>
            {ALERT_TEMPLATES.map((tpl) => {
              const selected = activeTemplateId === tpl.id;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => applyTemplate(tpl)}
                  aria-pressed={selected}
                  {...stylex.props(
                    styles.templatePill,
                    selected && styles.templatePillActive,
                  )}
                >
                  <span>{tpl.name}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div {...stylex.props(styles.sentenceBox)} data-testid="guided-sentence-builder">
          <span {...stylex.props(styles.sentenceWord)}>Notify</span>
          <div {...stylex.props(styles.channelPicker)}>
            {channels.length === 0 ? (
              <span {...stylex.props(styles.mutedHint)}>
                No channels configured
              </span>
            ) : (
              channels.map((ch) => {
                const selected = channelIds.includes(ch.id);
                return (
                  <button
                    key={ch.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => toggleChannel(ch.id)}
                    {...stylex.props(
                      styles.channelChip,
                      selected && styles.channelChipSelected,
                    )}
                  >
                    <span>{ch.name}</span>
                  </button>
                );
              })
            )}
          </div>

          <span {...stylex.props(styles.sentenceWord)}>when</span>
          <div {...stylex.props(styles.inlineGroup)}>
            <Select
              aria-label="Metric"
              value={metricSelection}
              options={metricOptions}
              onChange={(e) => setMetricSelection(e.target.value)}
            />
            {metricSelection === CUSTOM_METRIC_SENTINEL ? (
              <Input
                aria-label="Custom metric name"
                placeholder="e.g. app.queue.depth"
                value={customMetric}
                onChange={(e) => setCustomMetric(e.target.value)}
              />
            ) : null}
          </div>

          <span {...stylex.props(styles.sentenceWord)}>on</span>
          <div {...stylex.props(styles.inlineGroup)}>
            <Select
              aria-label="Target scope"
              value={targetType}
              onChange={(e) =>
                setTargetType(e.target.value as AlertTargetType)
              }
              options={[
                { value: 'all', label: 'All servers' },
                { value: 'group', label: 'Group' },
                { value: 'tag', label: 'Tag' },
                { value: 'host', label: 'Host' },
              ]}
            />
            {targetType !== 'all' ? (
              <Input
                aria-label="Target scope value"
                placeholder={
                  targetType === 'group'
                    ? 'e.g. prod-web'
                    : targetType === 'tag'
                      ? 'e.g. env=prod'
                      : 'e.g. web-01'
                }
                value={targetValue}
                onChange={(e) => setTargetValue(e.target.value)}
              />
            ) : null}
          </div>

          <span {...stylex.props(styles.sentenceWord)}>is</span>
          <div {...stylex.props(styles.inlineGroup)}>
            <Select
              aria-label="Aggregation"
              value={aggregation}
              onChange={(e) =>
                setAggregation(e.target.value as AlertAggregation)
              }
              options={[
                { value: 'avg', label: 'Average' },
                { value: 'max', label: 'Maximum' },
                { value: 'min', label: 'Minimum' },
                { value: 'count', label: 'Count' },
              ]}
            />
            <Select
              aria-label="Operator"
              value={operator}
              onChange={(e) => setOperator(e.target.value as AlertOperator)}
              options={[
                { value: '>', label: 'is above (>)' },
                { value: '>=', label: 'is at or above (>=)' },
                { value: '<', label: 'is below (<)' },
                { value: '<=', label: 'is at or below (<=)' },
                { value: '==', label: 'equals (==)' },
              ]}
            />
            <Input
              aria-label="Threshold"
              type="number"
              step="any"
              value={thresholdText}
              onChange={(e) => setThresholdText(e.target.value)}
            />
            {metricUnit ? <Badge>{metricUnit}</Badge> : null}
          </div>

          <span {...stylex.props(styles.sentenceWord)}>for</span>
          <Select
            aria-label="Duration"
            value={windowSecondsText}
            onChange={(e) => setWindowSecondsText(e.target.value)}
            options={DURATION_OPTIONS}
          />
        </div>

        <p {...stylex.props(styles.summaryLine)} data-testid="rule-plain-summary">
          {plainEnglishSummary}
        </p>

        <div {...stylex.props(styles.metaGrid)}>
          <label {...stylex.props(styles.label)}>
            <span>Rule Name</span>
            <Input
              aria-label="Rule Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. High CPU on prod"
            />
          </label>
          <label {...stylex.props(styles.label)}>
            <span>Severity</span>
            <Select
              aria-label="Severity"
              value={severity}
              onChange={(e) => {
                setSeverity(e.target.value as AlertSeverity);
                setConfirmNoChannel(false);
              }}
              options={[
                { value: 'info', label: 'info' },
                { value: 'warning', label: 'warning' },
                { value: 'critical', label: 'critical' },
              ]}
            />
          </label>
          <label {...stylex.props(styles.label)}>
            <span>Owner</span>
            <Input
              aria-label="Owner"
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
              placeholder="e.g. sre-oncall"
            />
          </label>
          <label {...stylex.props(styles.label)}>
            <span>Runbook URL</span>
            <Input
              aria-label="Runbook URL"
              value={runbookUrl}
              onChange={(e) => setRunbookUrl(e.target.value)}
              placeholder="https://runbooks.internal/alerts/high-cpu"
            />
            {runbookInvalid ? (
              <span {...stylex.props(styles.errorText)}>
                Enter a valid http:// or https:// URL.
              </span>
            ) : null}
          </label>
        </div>

        <label {...stylex.props(styles.label)}>
          <span>Description</span>
          <textarea
            aria-label="Description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Explain what this alert means and what to check first..."
            {...stylex.props(styles.textarea)}
          />
        </label>

        {isCriticalWithoutChannel ? (
          <div
            role="alert"
            data-testid="critical-no-channel-warning"
            {...stylex.props(styles.warnBanner)}
          >
            <span>
              No notification channel selected — critical rules should have at
              least one destination so alerts reach your team.
            </span>
            <label {...stylex.props(styles.checkboxLabel)}>
              <input
                type="checkbox"
                checked={confirmNoChannel}
                onChange={(e) => setConfirmNoChannel(e.target.checked)}
              />
              <span>Save anyway without channel</span>
            </label>
          </div>
        ) : null}

        <RuleBacktestChart
          preview={preview}
          loading={previewLoading}
          threshold={Number.isFinite(parsedThreshold) ? parsedThreshold : 0}
          metricLabel={metricLabel}
          unit={metricUnit}
        />

        {validationError ? (
          <div role="alert" {...stylex.props(styles.errorText)}>
            {validationError}
          </div>
        ) : null}

        <div {...stylex.props(styles.actionsRow)}>
          <Button
            type="button"
            onClick={handlePreviewClick}
            disabled={previewLoading}
          >
            Preview 7-day impact
          </Button>
          <div {...stylex.props(styles.buttonGroup)}>
            {onCancel ? (
              <Button type="button" onClick={onCancel} disabled={saving}>
                Cancel
              </Button>
            ) : null}
            <Button
              type="submit"
              variant="primary"
              disabled={
                saving ||
                runbookInvalid ||
                (isCriticalWithoutChannel && !confirmNoChannel)
              }
            >
              {mode === 'edit' ? 'Update rule' : 'Save rule'}
            </Button>
          </div>
        </div>
      </form>
    </Card>
  );
}
