import { findCatalogMetric, formatMetricValue } from '@zenvora/mfe-metrics';
import type {
  AlertAggregation,
  AlertOperator,
  AlertRule,
  AlertSeverity,
  AlertTargetType,
} from './alertsApi';

export interface AlertTemplate {
  id: string;
  name: string;
  description: string;
  metric_name: string;
  aggregation: AlertAggregation;
  operator: AlertOperator;
  threshold: number;
  window_seconds: number;
  severity: AlertSeverity;
  target_type: AlertTargetType;
  target_value: string;
  i18nKey: string;
}

export const ALERT_TEMPLATES: AlertTemplate[] = [
  {
    id: 'high-cpu',
    name: 'High CPU',
    description: 'Triggers when average CPU usage exceeds 85% for 5 minutes.',
    metric_name: 'system.cpu.utilization',
    aggregation: 'avg',
    operator: '>',
    threshold: 85,
    window_seconds: 300,
    severity: 'critical',
    target_type: 'all',
    target_value: '',
    i18nKey: 'alertRules.templates.highCpu',
  },
  {
    id: 'low-disk',
    name: 'Low disk space',
    description: 'Triggers when filesystem usage reaches 85% or higher for 10 minutes.',
    metric_name: 'system.filesystem.utilization',
    aggregation: 'max',
    operator: '>=',
    threshold: 85,
    window_seconds: 600,
    severity: 'warning',
    target_type: 'all',
    target_value: '',
    i18nKey: 'alertRules.templates.lowDisk',
  },
  {
    id: 'host-not-reporting',
    name: 'Host not reporting',
    description: 'Triggers when a host stops sending heartbeat metrics for 5 minutes.',
    metric_name: 'agent.heartbeat',
    aggregation: 'count',
    operator: '==',
    threshold: 0,
    window_seconds: 300,
    severity: 'critical',
    target_type: 'all',
    target_value: '',
    i18nKey: 'alertRules.templates.hostNotReporting',
  },
  {
    id: 'service-down',
    name: 'Service down',
    description: 'Triggers when a monitored service reports zero availability for 3 minutes.',
    metric_name: 'service.up',
    aggregation: 'count',
    operator: '==',
    threshold: 0,
    window_seconds: 180,
    severity: 'critical',
    target_type: 'all',
    target_value: '',
    i18nKey: 'alertRules.templates.serviceDown',
  },
  {
    id: 'high-memory',
    name: 'High memory',
    description: 'Triggers when average memory usage exceeds 90% for 5 minutes.',
    metric_name: 'system.memory.utilization',
    aggregation: 'avg',
    operator: '>',
    threshold: 90,
    window_seconds: 300,
    severity: 'warning',
    target_type: 'all',
    target_value: '',
    i18nKey: 'alertRules.templates.highMemory',
  },
  {
    id: 'network-errors',
    name: 'Network interface errors',
    description:
      'Triggers when network throughput or interface error rate spikes above threshold for 5 minutes.',
    metric_name: 'system.network.rx_bytes_per_sec',
    aggregation: 'max',
    operator: '>',
    threshold: 100000000,
    window_seconds: 300,
    severity: 'warning',
    target_type: 'all',
    target_value: '',
    i18nKey: 'alertRules.templates.networkErrors',
  },
];

const AGGREGATION_LABELS: Record<AlertAggregation, string> = {
  avg: 'Average',
  max: 'Maximum',
  min: 'Minimum',
  count: 'Count of',
};

const OPERATOR_LABELS: Record<AlertOperator, string> = {
  '>': 'is above',
  '>=': 'is at or above',
  '<': 'is below',
  '<=': 'is at or below',
  '==': 'equals',
};

export function formatDurationLabel(windowSeconds: number): string {
  if (!Number.isFinite(windowSeconds) || windowSeconds <= 0) {
    return '0 seconds';
  }
  if (windowSeconds % 3600 === 0) {
    const hours = windowSeconds / 3600;
    return hours === 1 ? '1 hour' : `${hours} hours`;
  }
  if (windowSeconds % 60 === 0) {
    const minutes = windowSeconds / 60;
    return minutes === 1 ? '1 minute' : `${minutes} minutes`;
  }
  return windowSeconds === 1 ? '1 second' : `${windowSeconds} seconds`;
}

export function formatRuleCondition(
  rule: Pick<
    AlertRule,
    'metric_name' | 'aggregation' | 'operator' | 'threshold' | 'window_seconds'
  >,
): string {
  const catalogEntry = findCatalogMetric(rule.metric_name);
  const metricLabel = catalogEntry?.label ?? rule.metric_name;
  const unit = catalogEntry?.unit ?? '';
  const aggLabel = AGGREGATION_LABELS[rule.aggregation] ?? rule.aggregation;
  const opLabel = OPERATOR_LABELS[rule.operator] ?? rule.operator;

  let thresholdLabel: string;
  if (unit === '%') {
    thresholdLabel = `${rule.threshold}%`;
  } else if (unit === 'bytes' || unit === 'bytes/s' || unit === 'ms') {
    thresholdLabel = formatMetricValue(rule.threshold, unit);
  } else {
    thresholdLabel = String(rule.threshold);
  }

  const durationLabel = formatDurationLabel(rule.window_seconds);
  return `${aggLabel} ${metricLabel} ${opLabel} ${thresholdLabel} for ${durationLabel}`;
}

export function formatScopeLabel(
  targetType?: AlertTargetType,
  targetValue?: string,
): string {
  const trimmed = targetValue?.trim() ?? '';
  if (!targetType || targetType === 'all') {
    return 'All servers';
  }
  if (targetType === 'group') {
    return trimmed ? `Group: ${trimmed}` : 'Group';
  }
  if (targetType === 'tag') {
    return trimmed ? `Tag: ${trimmed}` : 'Tag';
  }
  return trimmed ? `Host: ${trimmed}` : 'Host';
}

export function isSafeRunbookUrl(url?: string | null): boolean {
  if (!url) {
    return true;
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
