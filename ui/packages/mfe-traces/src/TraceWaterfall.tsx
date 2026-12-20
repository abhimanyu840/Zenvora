import * as stylex from '@stylexjs/stylex';
import { Badge, EmptyState } from '@zenvora/design-system';
import { useI18n } from '@zenvora/shell';
import { tracesStyles } from './traces.stylex';
import type { TraceSpan } from './tracesApi';

export interface TraceWaterfallProps {
  spans: TraceSpan[];
}

interface PositionedSpan {
  span: TraceSpan;
  depth: number;
  leftPct: number;
  widthPct: number;
}

const MAX_INDENT_DEPTH = 16;

function parseTimeMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function buildOrderedWaterfall(spans: TraceSpan[]): PositionedSpan[] {
  if (spans.length === 0) {
    return [];
  }

  let minStart = Infinity;
  let maxEnd = -Infinity;
  const byId = new Map<string, TraceSpan>();
  const childrenByParent = new Map<string, TraceSpan[]>();

  for (const span of spans) {
    byId.set(span.span_id, span);
    const startMs = parseTimeMs(span.start_time);
    const rawEndMs = parseTimeMs(span.end_time);
    const durationMs = Math.max(0, span.duration_ms || 0);
    const endMs = rawEndMs >= startMs ? rawEndMs : startMs + durationMs;
    if (startMs < minStart) minStart = startMs;
    if (endMs > maxEnd) maxEnd = endMs;
  }

  const roots: TraceSpan[] = [];
  for (const span of spans) {
    const parentId = span.parent_span_id;
    if (!parentId || parentId === span.span_id || !byId.has(parentId)) {
      roots.push(span);
    } else {
      const list = childrenByParent.get(parentId) ?? [];
      list.push(span);
      childrenByParent.set(parentId, list);
    }
  }

  const byStartThenId = (a: TraceSpan, b: TraceSpan): number => {
    const diff = parseTimeMs(a.start_time) - parseTimeMs(b.start_time);
    if (diff !== 0) return diff;
    return a.span_id.localeCompare(b.span_id);
  };

  roots.sort(byStartThenId);
  for (const list of childrenByParent.values()) {
    list.sort(byStartThenId);
  }

  const totalSpanMs = maxEnd - minStart;
  const ordered: Array<{ span: TraceSpan; depth: number }> = [];
  const visited = new Set<string>();

  const visit = (span: TraceSpan, depth: number) => {
    if (visited.has(span.span_id)) return;
    visited.add(span.span_id);
    ordered.push({ span, depth: Math.min(depth, MAX_INDENT_DEPTH) });
    const children = childrenByParent.get(span.span_id);
    if (!children) return;
    for (const child of children) {
      visit(child, depth + 1);
    }
  };

  for (const root of roots) {
    visit(root, 0);
  }
  // Guard against any disconnected cycles in malformed telemetry.
  for (const span of spans) {
    if (!visited.has(span.span_id)) {
      visit(span, 0);
    }
  }

  return ordered.map(({ span, depth }) => {
    const startMs = parseTimeMs(span.start_time);
    const rawEndMs = parseTimeMs(span.end_time);
    const durMs = Math.max(0, rawEndMs >= startMs ? rawEndMs - startMs : span.duration_ms || 0);

    if (totalSpanMs <= 0) {
      return { span, depth, leftPct: 0, widthPct: 100 };
    }
    const leftPct = clamp(((startMs - minStart) / totalSpanMs) * 100, 0, 99);
    const rawWidthPct = (durMs / totalSpanMs) * 100;
    const widthPct = clamp(rawWidthPct, 1, 100 - leftPct);
    return { span, depth, leftPct, widthPct };
  });
}

function formatDurationMs(durationMs: number): string {
  const safe = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
  return `${safe.toFixed(1)} ms`;
}

export function TraceWaterfall({ spans }: TraceWaterfallProps) {
  const { t } = useI18n();
  const rows = buildOrderedWaterfall(spans);

  if (rows.length === 0) {
    return (
      <EmptyState
        title={t('traces.waterfall.emptyTitle')}
        description={t('traces.waterfall.emptyDescription')}
      />
    );
  }

  return (
    <div {...stylex.props(tracesStyles.waterfallList)} data-testid="trace-waterfall">
      {rows.map(({ span, depth, leftPct, widthPct }) => {
        const isError = span.status_code.toUpperCase() === 'ERROR';
        const isOk = span.status_code.toUpperCase() === 'OK';
        const attrEntries = Object.entries(span.span_attrs ?? {}).slice(0, 4);

        return (
          <div
            key={span.span_id}
            {...stylex.props(tracesStyles.waterfallRow)}
            data-testid="waterfall-span-row"
            data-depth={depth}
            data-status={span.status_code.toUpperCase()}
          >
            <div
              {...stylex.props(tracesStyles.spanLabel)}
              style={{ paddingLeft: `${depth * 14}px` }}
            >
              <div {...stylex.props(tracesStyles.spanTitleLine)}>
                <span {...stylex.props(tracesStyles.spanService)}>{span.service_name}</span>
                <span {...stylex.props(tracesStyles.spanName)} title={span.span_name}>
                  {span.span_name}
                </span>
                <Badge tone={isError ? 'crit' : isOk ? 'ok' : 'neutral'}>
                  {span.status_code}
                </Badge>
              </div>
              {span.status_message ? (
                <div {...stylex.props(tracesStyles.spanStatusMessage)}>
                  {span.status_message}
                </div>
              ) : null}
              {attrEntries.length > 0 ? (
                <div {...stylex.props(tracesStyles.spanAttrsLine)}>
                  {attrEntries.map(([k, v]) => (
                    <span key={k} {...stylex.props(tracesStyles.attrChip)}>
                      {`${k}=${v}`}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>

            <div {...stylex.props(tracesStyles.track)} aria-label={span.span_name}>
              <div
                {...stylex.props(
                  tracesStyles.barBase,
                  isError
                    ? tracesStyles.barError
                    : isOk
                      ? tracesStyles.barOk
                      : tracesStyles.barNormal,
                )}
                data-testid="waterfall-span-bar"
                data-status={span.status_code.toUpperCase()}
                style={{
                  left: `${leftPct}%`,
                  width: `${widthPct}%`,
                }}
              />
            </div>

            <div {...stylex.props(tracesStyles.durationCell)}>
              {formatDurationMs(span.duration_ms)}
            </div>
          </div>
        );
      })}
    </div>
  );
}
