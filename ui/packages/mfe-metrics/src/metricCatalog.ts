import type { GroupByMode, PromqlAggregation, TimeWindow } from './metricsApi';

export type MetricCategory = 'CPU' | 'Memory' | 'Disk' | 'Network' | 'Process' | 'Custom';

export interface MetricCatalogEntry {
  id: string;
  label: string;
  category: MetricCategory;
  unit: string;
  description: string;
  isCustom?: boolean;
}

export const KNOWN_METRIC_CATALOG: MetricCatalogEntry[] = [
  {
    id: 'system.cpu.utilization',
    label: 'CPU usage',
    category: 'CPU',
    unit: '%',
    description: 'Percentage of total CPU capacity currently in use across all cores.',
  },
  {
    id: 'system.load.1m',
    label: 'Load average (1m)',
    category: 'CPU',
    unit: 'count',
    description: 'Average number of runnable and uninterruptible processes over the last minute.',
  },
  {
    id: 'system.memory.utilization',
    label: 'Memory usage',
    category: 'Memory',
    unit: '%',
    description: 'Percentage of physical RAM currently allocated to processes and buffers.',
  },
  {
    id: 'system.disk.utilization',
    label: 'Disk used',
    category: 'Disk',
    unit: '%',
    description: 'Percentage of mounted filesystem capacity currently occupied.',
  },
  {
    id: 'system.filesystem.utilization',
    label: 'Filesystem usage',
    category: 'Disk',
    unit: '%',
    description: 'Percentage of mounted filesystem capacity currently occupied.',
  },
  {
    id: 'system.disk.free_bytes',
    label: 'Disk free space',
    category: 'Disk',
    unit: 'bytes',
    description: 'Available filesystem space remaining for writes.',
  },
  {
    id: 'system.network.rx_bytes_per_sec',
    label: 'Network received',
    category: 'Network',
    unit: 'bytes/s',
    description: 'Inbound network throughput across active interfaces.',
  },
  {
    id: 'system.network.tx_bytes_per_sec',
    label: 'Network sent',
    category: 'Network',
    unit: 'bytes/s',
    description: 'Outbound network throughput across active interfaces.',
  },
  {
    id: 'process.cpu.utilization',
    label: 'Process CPU usage',
    category: 'Process',
    unit: '%',
    description: 'CPU capacity consumed by individual monitored processes.',
  },
  {
    id: 'process.memory.rss_bytes',
    label: 'Process memory (RSS)',
    category: 'Process',
    unit: 'bytes',
    description: 'Resident set size memory held in RAM by monitored processes.',
  },
  {
    id: 'agent.heartbeat',
    label: 'Host heartbeat',
    category: 'Process',
    unit: 'count',
    description: 'Periodic heartbeat count reported by the Zenvora host agent.',
  },
  {
    id: 'service.up',
    label: 'Service availability',
    category: 'Process',
    unit: 'count',
    description: 'Availability check count indicating whether a monitored service is responding (1 = up, 0 = down).',
  },
];

function inferUnitFromName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('bytes_per_sec') || lower.includes('bytes/s') || lower.endsWith('_bps')) {
    return 'bytes/s';
  }
  if (lower.includes('bytes')) {
    return 'bytes';
  }
  if (
    lower.includes('utilization') ||
    lower.includes('percent') ||
    lower.includes('pct') ||
    lower.includes('ratio')
  ) {
    return '%';
  }
  if (lower.includes('latency') || lower.includes('duration') || lower.endsWith('_ms')) {
    return 'ms';
  }
  return 'count';
}

export function mergeLiveMetricCatalog(liveNames: string[]): MetricCatalogEntry[] {
  const knownIds = new Set(KNOWN_METRIC_CATALOG.map((entry) => entry.id));
  const customEntries: MetricCatalogEntry[] = [];
  const seenCustom = new Set<string>();

  for (const raw of liveNames) {
    const trimmed = raw.trim();
    if (!trimmed || knownIds.has(trimmed) || seenCustom.has(trimmed)) {
      continue;
    }
    seenCustom.add(trimmed);
    customEntries.push({
      id: trimmed,
      label: trimmed,
      category: 'Custom',
      unit: inferUnitFromName(trimmed),
      description: `Discovered live metric (${trimmed}).`,
      isCustom: true,
    });
  }

  customEntries.sort((a, b) => a.id.localeCompare(b.id));
  return [...KNOWN_METRIC_CATALOG, ...customEntries];
}

export function findCatalogMetric(
  metricId: string,
  catalog: MetricCatalogEntry[] = KNOWN_METRIC_CATALOG,
): MetricCatalogEntry | undefined {
  const direct = catalog.find((entry) => entry.id === metricId);
  if (direct) {
    return direct;
  }
  if (metricId === 'system.filesystem.utilization') {
    return catalog.find((entry) => entry.id === 'system.disk.utilization');
  }
  return undefined;
}

export function formatMetricValue(value: number, unit: string): string {
  if (!Number.isFinite(value)) {
    return '—';
  }
  const normalizedUnit = unit.trim().toLowerCase();
  if (normalizedUnit === '%') {
    return `${value.toFixed(1)}%`;
  }
  if (normalizedUnit === 'bytes/s' || normalizedUnit === 'bytes') {
    const abs = Math.abs(value);
    const suffix = normalizedUnit === 'bytes/s' ? '/s' : '';
    if (abs >= 1024 * 1024 * 1024) {
      return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB${suffix}`;
    }
    if (abs >= 1024 * 1024) {
      return `${(value / (1024 * 1024)).toFixed(2)} MB${suffix}`;
    }
    if (abs >= 1024) {
      return `${(value / 1024).toFixed(1)} KB${suffix}`;
    }
    return `${Math.round(value)} B${suffix}`;
  }
  if (normalizedUnit === 'ms') {
    return `${value.toFixed(1)} ms`;
  }
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

export interface StarterViewPreset {
  id: string;
  label: string;
  targetTypes: string[];
  metric: string;
  aggregation: PromqlAggregation;
  groupBy: GroupByMode;
  windowRange: TimeWindow;
}

export const STARTER_VIEWS: StarterViewPreset[] = [
  {
    id: 'server-health',
    label: 'Server health',
    targetTypes: ['agent', 'ssh', 'winrm', 'server'],
    metric: 'system.cpu.utilization',
    aggregation: 'avg',
    groupBy: 'host',
    windowRange: '1h',
  },
  {
    id: 'network-traffic',
    label: 'Network interface traffic',
    targetTypes: ['agent', 'snmp', 'network', 'switch', 'router'],
    metric: 'system.network.rx_bytes_per_sec',
    aggregation: 'avg',
    groupBy: 'host',
    windowRange: '1h',
  },
  {
    id: 'disk-space',
    label: 'Disk space',
    targetTypes: ['agent', 'ssh', 'winrm', 'server', 'storage'],
    metric: 'system.disk.utilization',
    aggregation: 'max',
    groupBy: 'host',
    windowRange: '6h',
  },
];
