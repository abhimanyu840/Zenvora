export type TimeWindow = '5m' | '15m' | '1h' | '6h' | '24h' | '7d' | '30d' | 'custom';
export type PromqlAggregation = 'none' | 'avg' | 'sum' | 'min' | 'max' | 'p95';
export type GroupByMode = 'none' | 'host' | 'tag';

export interface TargetFilterState {
  hosts: string[];
  groups: string[];
  tags: string[];
}

export interface MetricTargetOption {
  host_id: string;
  hostname: string;
  host_type: string;
  group?: string | null;
  tags: Record<string, string>;
}
