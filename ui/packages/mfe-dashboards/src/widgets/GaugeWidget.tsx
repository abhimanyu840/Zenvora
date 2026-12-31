import * as stylex from '@stylexjs/stylex';
import { EmptyState, StatusPill, type StatusPillTone } from '@zenvora/design-system';
import { useI18n, type ResolvedTheme } from '@zenvora/shell';
import type { WidgetThresholdConfig } from '../dashboardsApi';
import { dashboardsStyles } from '../dashboards.stylex';

export interface GaugeWidgetProps {
  title: string;
  mode: 'radial' | 'bar';
  value: number | null;
  unit?: string;
  min?: number;
  max?: number;
  thresholds?: WidgetThresholdConfig[];
  theme: ResolvedTheme;
}

interface ResolvedThreshold {
  tone: StatusPillTone;
  color: string;
  label: string;
}

function resolveGaugeThreshold(
  value: number,
  thresholds: WidgetThresholdConfig[] | undefined,
  theme: ResolvedTheme,
  t: (key: string) => string,
): ResolvedThreshold {
  const isDark = theme === 'dark';
  const sorted = [...(thresholds ?? [])].sort((a, b) => a.value - b.value);
  let matched: WidgetThresholdConfig | undefined;
  for (const th of sorted) {
    if (value >= th.value) {
      matched = th;
    }
  }

  if (matched?.severity === 'crit') {
    return {
      tone: 'crit',
      color: isDark ? '#F87171' : '#DC2626',
      label: matched.label || t('dashboards.gauge.thresholdCrit'),
    };
  }
  if (matched?.severity === 'warn') {
    return {
      tone: 'warn',
      color: isDark ? '#FBBF24' : '#D97706',
      label: matched.label || t('dashboards.gauge.thresholdWarn'),
    };
  }
  if (matched?.severity === 'info') {
    return {
      tone: 'info',
      color: isDark ? '#60A5FA' : '#2563EB',
      label: matched.label || t('dashboards.gauge.thresholdInfo'),
    };
  }

  // Sensible default semantic bands when no explicit thresholds are provided.
  if (sorted.length === 0) {
    if (value >= 90) {
      return {
        tone: 'crit',
        color: isDark ? '#F87171' : '#DC2626',
        label: t('dashboards.gauge.thresholdCrit'),
      };
    }
    if (value >= 75) {
      return {
        tone: 'warn',
        color: isDark ? '#FBBF24' : '#D97706',
        label: t('dashboards.gauge.thresholdWarn'),
      };
    }
  }

  return {
    tone: 'ok',
    color: isDark ? '#34D399' : '#059669',
    label: t('dashboards.gauge.thresholdOk'),
  };
}

function formatGaugeValue(value: number, unit: string): string {
  const rounded = Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(1);
  return unit ? `${rounded}${unit}` : rounded;
}

export function GaugeWidget({
  title,
  mode,
  value,
  unit = '',
  min = 0,
  max = 100,
  thresholds,
  theme,
}: GaugeWidgetProps) {
  const { t } = useI18n();

  if (value === null || !Number.isFinite(value)) {
    return (
      <EmptyState
        title={t('dashboards.gauge.noData')}
        description={t('dashboards.gauge.noDataDescription')}
      />
    );
  }

  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) && max > safeMin ? max : safeMin + 100;
  const clamped = Math.max(safeMin, Math.min(safeMax, value));
  const ratio = (clamped - safeMin) / (safeMax - safeMin);
  const pct = Math.max(0, Math.min(100, ratio * 100));
  const threshold = resolveGaugeThreshold(value, thresholds, theme, t);
  const formatted = formatGaugeValue(value, unit);
  const trackColor = theme === 'dark' ? 'rgba(255, 255, 255, 0.12)' : '#E2E6ED';

  if (mode === 'bar') {
    return (
      <div
        data-testid="gauge-widget-bar"
        role="meter"
        aria-label={title}
        aria-valuemin={safeMin}
        aria-valuemax={safeMax}
        aria-valuenow={Number(clamped.toFixed(2))}
        aria-valuetext={`${formatted} (${threshold.label})`}
        {...stylex.props(dashboardsStyles.barGaugeRoot)}
      >
        <div {...stylex.props(dashboardsStyles.barGaugeHeader)}>
          <span {...stylex.props(dashboardsStyles.barGaugeValue)}>{formatted}</span>
          <StatusPill tone={threshold.tone} label={threshold.label} />
        </div>
        <div {...stylex.props(dashboardsStyles.barGaugeTrack)}>
          <div
            style={{ width: `${pct.toFixed(1)}%`, backgroundColor: threshold.color }}
            {...stylex.props(dashboardsStyles.barGaugeFill)}
          />
        </div>
        <div {...stylex.props(dashboardsStyles.barGaugeScaleRow)}>
          <span>{`${safeMin}${unit}`}</span>
          <span>
            {t('dashboards.gauge.rangeLabel', {
              min: `${safeMin}${unit}`,
              max: `${safeMax}${unit}`,
            })}
          </span>
          <span>{`${safeMax}${unit}`}</span>
        </div>
      </div>
    );
  }

  // Semicircle radial gauge using pure SVG (zero chart init overhead, instant SSR/jsdom support).
  const radius = 62;
  const circumference = Math.PI * radius;
  const dashOffset = circumference * (1 - ratio);

  return (
    <div
      data-testid="gauge-widget-radial"
      role="meter"
      aria-label={title}
      aria-valuemin={safeMin}
      aria-valuemax={safeMax}
      aria-valuenow={Number(clamped.toFixed(2))}
      aria-valuetext={`${formatted} (${threshold.label})`}
      {...stylex.props(dashboardsStyles.gaugeRoot)}
    >
      <div {...stylex.props(dashboardsStyles.gaugeSvgWrap)}>
        <svg viewBox="0 0 160 96" width="160" height="96" aria-hidden="true">
          <path
            d="M 18 82 A 62 62 0 0 1 142 82"
            fill="none"
            stroke={trackColor}
            strokeWidth="12"
            strokeLinecap="round"
          />
          <path
            d="M 18 82 A 62 62 0 0 1 142 82"
            fill="none"
            stroke={threshold.color}
            strokeWidth="12"
            strokeLinecap="round"
            strokeDasharray={`${circumference}`}
            strokeDashoffset={`${dashOffset}`}
          />
        </svg>
        <div {...stylex.props(dashboardsStyles.gaugeValueOverlay)}>{formatted}</div>
      </div>
      <div {...stylex.props(dashboardsStyles.gaugeMetaRow)}>
        <StatusPill tone={threshold.tone} label={threshold.label} />
        <span>
          {t('dashboards.gauge.rangeLabel', {
            min: `${safeMin}${unit}`,
            max: `${safeMax}${unit}`,
          })}
        </span>
      </div>
    </div>
  );
}
