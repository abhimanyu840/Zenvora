import { useMemo, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Button,
  Drawer,
  StatusPill,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import {
  KNOWN_METRIC_CATALOG,
  type MetricCatalogEntry,
} from './metricCatalog';
import { translatePromqlError, type ResultViewMode } from './metricsApi';
import { metricsStyles } from './metrics.stylex';

export interface PromqlStudioProps {
  open: boolean;
  onClose: () => void;
  expression: string;
  onExpressionChange: (expr: string) => void;
  labels: string[];
  seriesList: Record<string, string>[];
  resultView: ResultViewMode;
  onResultViewChange: (mode: ResultViewMode) => void;
  onRunQuery: (expr: string, mode: ResultViewMode) => void;
  running?: boolean;
  error?: string | null;
  catalog?: MetricCatalogEntry[];
}

interface CuratedExample {
  label: string;
  expr: string;
}

const CURATED_EXAMPLES: CuratedExample[] = [
  {
    label: 'CPU 95th percentile by server',
    expr: 'quantile by (host_id)(0.95, system.cpu.utilization)',
  },
  {
    label: 'Average memory by server',
    expr: 'avg by (host_id)(system.memory.utilization)',
  },
  {
    label: 'Network receive rate',
    expr: 'rate(system.network.rx_bytes_per_sec[5m])',
  },
  {
    label: 'Disk usage per host',
    expr: 'max by (host_id)(system.disk.utilization)',
  },
];

const FUNCTION_SNIPPETS: Array<{ label: string; insert: string }> = [
  { label: 'quantile(0.95, ...)', insert: 'quantile(0.95, system.cpu.utilization)' },
  { label: 'avg by (host_id)(...)', insert: 'avg by (host_id)(system.cpu.utilization)' },
  { label: 'rate(...[5m])', insert: 'rate(system.network.rx_bytes_per_sec[5m])' },
  { label: 'avg_over_time(...[5m])', insert: 'avg_over_time(system.cpu.utilization[5m])' },
  { label: 'sum(...)', insert: 'sum(system.cpu.utilization)' },
  { label: 'min(...)', insert: 'min(system.cpu.utilization)' },
  { label: 'max(...)', insert: 'max(system.cpu.utilization)' },
];

const studioLocalStyles = stylex.create({
  autocompleteBar: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px',
    paddingBlock: '6px',
    paddingInline: '8px',
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.bgSurfaceElevated,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
  },
  autocompleteLabel: {
    fontSize: '11px',
    fontWeight: 600,
    color: tokens.textMuted,
    marginRight: '4px',
  },
  explainPanel: {
    paddingBlock: tokens.spaceSm,
    paddingInline: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.accentSoft,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.accentPrimary,
    color: tokens.textPrimary,
    fontSize: '13px',
    lineHeight: 1.5,
  },
  supportDetails: {
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    borderRadius: tokens.radiusMd,
    paddingBlock: tokens.spaceSm,
    paddingInline: tokens.spaceMd,
    backgroundColor: tokens.bgSurfaceElevated,
  },
  supportSummary: {
    cursor: 'pointer',
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.textSecondary,
  },
  supportGrid: {
    marginTop: tokens.spaceSm,
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    fontSize: '12px',
    color: tokens.textSecondary,
    lineHeight: 1.45,
  },
  supportCode: {
    fontFamily: tokens.fontMono,
    fontSize: '11px',
    color: tokens.textPrimary,
  },
});

function formatSeriesChip(series: Record<string, string>): string {
  const metricName = series.__name__ ?? 'system.cpu.utilization';
  const hostId = series.host_id;
  return hostId ? `${metricName}{host_id="${hostId}"}` : metricName;
}

function insertLabelIntoExpression(expr: string, label: string): string {
  const trimmed = expr.trim();
  if (!trimmed) {
    return label === '__name__' ? 'system.cpu.utilization' : `{${label}=""}`;
  }
  if (label === '__name__') {
    return trimmed;
  }
  const closeBraceIdx = trimmed.lastIndexOf('}');
  if (closeBraceIdx !== -1) {
    const before = trimmed.slice(0, closeBraceIdx).trimEnd();
    const after = trimmed.slice(closeBraceIdx);
    const sep = before.endsWith('{') ? '' : ', ';
    return `${before}${sep}${label}=""${after}`;
  }
  return `${trimmed}{${label}=""}`;
}

function extractCurrentToken(expr: string, cursorPos: number): {
  token: string;
  start: number;
  end: number;
} {
  const safeCursor = Math.max(0, Math.min(cursorPos, expr.length));
  let start = safeCursor;
  while (start > 0 && /[a-zA-Z0-9_.]/.test(expr[start - 1])) {
    start--;
  }
  let end = safeCursor;
  while (end < expr.length && /[a-zA-Z0-9_.]/.test(expr[end])) {
    end++;
  }
  return {
    token: expr.slice(start, safeCursor),
    start,
    end,
  };
}

export function explainPromqlExpression(
  rawExpr: string,
  catalog: MetricCatalogEntry[],
): string {
  const expr = rawExpr.trim();
  if (!expr) {
    return 'Enter a PromQL expression to see a plain-English breakdown.';
  }

  let prefix = 'Reads values for';
  const quantileMatch = expr.match(/^quantile(?:\s+by\s*\(([^)]+)\))?\s*\(\s*([0-9.]+)\s*,/i);
  const aggMatch = expr.match(/^(avg|sum|min|max)(?:\s+by\s*\(([^)]+)\))?\s*\(/i);
  const rangeFnMatch = expr.match(/^(rate|avg_over_time)\s*\(/i);
  const byClauseMatch = expr.match(/\bby\s*\(([^)]+)\)/i);
  const rangeWindowMatch = expr.match(/\[([0-9]+[smhdw])\]/i);

  if (quantileMatch) {
    const q = Number.parseFloat(quantileMatch[2]);
    const pct = Number.isFinite(q) ? `${Math.round(q * 100)}th percentile` : `quantile(${quantileMatch[2]})`;
    prefix = `Calculates the ${pct} of`;
  } else if (aggMatch) {
    const op = aggMatch[1].toLowerCase();
    const opLabels: Record<string, string> = {
      avg: 'Calculates the average of',
      sum: 'Calculates the total sum of',
      min: 'Finds the minimum of',
      max: 'Finds the maximum of',
    };
    prefix = opLabels[op] ?? `Applies ${op} to`;
  } else if (rangeFnMatch) {
    const fn = rangeFnMatch[1].toLowerCase();
    const win = rangeWindowMatch ? ` over ${rangeWindowMatch[1]}` : '';
    prefix =
      fn === 'rate'
        ? `Calculates the per-second rate of change${win} for`
        : `Calculates the rolling average${win} for`;
  }

  const metricMatch = expr.match(/\b([a-zA-Z_][a-zA-Z0-9_.]*\.[a-zA-Z0-9_.]+)\b/);
  const matchedCatalog = metricMatch
    ? catalog.find((item) => item.id === metricMatch[1])
    : undefined;
  const metricDesc = matchedCatalog
    ? `${matchedCatalog.label} (${matchedCatalog.id})`
    : metricMatch
      ? metricMatch[1]
      : 'the selected metric';

  const matcherMatch = expr.match(/\{([^}]+)\}/);
  const filterClause = matcherMatch ? ` filtered by ${matcherMatch[1].trim()}` : '';

  const groupLabels = quantileMatch?.[1] ?? aggMatch?.[2] ?? byClauseMatch?.[1];
  const groupClause = groupLabels ? ` grouped by ${groupLabels.trim()}` : '';

  return `${prefix} ${metricDesc}${filterClause}${groupClause}.`;
}

export function PromqlStudio({
  open,
  onClose,
  expression,
  onExpressionChange,
  labels,
  seriesList,
  resultView,
  onResultViewChange,
  onRunQuery,
  running = false,
  error = null,
  catalog = KNOWN_METRIC_CATALOG,
}: PromqlStudioProps) {
  const [cursorPos, setCursorPos] = useState(expression.length);
  const [showExplain, setShowExplain] = useState(true);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const tokenInfo = useMemo(
    () => extractCurrentToken(expression, cursorPos),
    [expression, cursorPos],
  );

  const autocompleteItems = useMemo(() => {
    const query = tokenInfo.token.toLowerCase();
    const metricNames = new Set<string>(catalog.map((c) => c.id));
    for (const series of seriesList) {
      if (series.__name__) {
        metricNames.add(series.__name__);
      }
    }

    const candidates: Array<{ label: string; insert: string; kind: 'fn' | 'metric' | 'label' }> = [
      ...FUNCTION_SNIPPETS.map((fn) => ({ label: fn.label, insert: fn.insert, kind: 'fn' as const })),
      ...Array.from(metricNames).map((m) => ({ label: m, insert: m, kind: 'metric' as const })),
      ...labels
        .filter((l) => l !== '__name__')
        .map((l) => ({ label: `label:${l}`, insert: l, kind: 'label' as const })),
    ];

    if (!query) {
      return candidates.slice(0, 7);
    }

    return candidates
      .filter(
        (item) =>
          item.label.toLowerCase().includes(query) ||
          item.insert.toLowerCase().includes(query),
      )
      .slice(0, 8);
  }, [catalog, labels, seriesList, tokenInfo.token]);

  const applyAutocomplete = (item: { insert: string; kind: 'fn' | 'metric' | 'label' }) => {
    if (item.kind === 'fn' && expression.trim().length === 0) {
      onExpressionChange(item.insert);
      setCursorPos(item.insert.length);
      return;
    }
    if (item.kind === 'label') {
      const next = insertLabelIntoExpression(expression, item.insert);
      onExpressionChange(next);
      setCursorPos(next.length);
      return;
    }
    const before = expression.slice(0, tokenInfo.start);
    const after = expression.slice(tokenInfo.end);
    const next = `${before}${item.insert}${after}`;
    onExpressionChange(next);
    const nextPos = tokenInfo.start + item.insert.length;
    setCursorPos(nextPos);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  };

  const explanationText = useMemo(
    () => explainPromqlExpression(expression, catalog),
    [expression, catalog],
  );

  const friendlyError = error ? translatePromqlError(error) : null;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Advanced query"
      description="Execute PromQL HTTP v1 queries against /api/v1/query_range & /api/v1/query with autocomplete and plain-English explanations."
      side="right"
      footer={
        <div {...stylex.props(metricsStyles.studioActions)}>
          <StatusPill tone="info" label="PromQL HTTP v1" />
          <Button type="button" variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      <div {...stylex.props(metricsStyles.studioBody)}>
        <label {...stylex.props(metricsStyles.label)}>
          <span>PromQL Expression</span>
          <textarea
            ref={textareaRef}
            aria-label="PromQL Expression"
            value={expression}
            onChange={(e) => {
              onExpressionChange(e.target.value);
              setCursorPos(e.target.selectionStart ?? e.target.value.length);
            }}
            onClick={(e) => setCursorPos(e.currentTarget.selectionStart ?? expression.length)}
            onKeyUp={(e) => setCursorPos(e.currentTarget.selectionStart ?? expression.length)}
            placeholder="avg by (host_id)(system.cpu.utilization)"
            {...stylex.props(metricsStyles.studioTextarea)}
          />
        </label>

        <div aria-label="PromQL autocomplete suggestions" {...stylex.props(studioLocalStyles.autocompleteBar)}>
          <span {...stylex.props(studioLocalStyles.autocompleteLabel)}>Suggestions:</span>
          {autocompleteItems.map((item) => (
            <button
              key={`${item.kind}-${item.label}`}
              type="button"
              onClick={() => applyAutocomplete(item)}
              {...stylex.props(metricsStyles.chipButton)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div {...stylex.props(metricsStyles.studioActions)}>
          <div role="group" aria-label="Studio result mode" {...stylex.props(metricsStyles.windowRow)}>
            <Button
              type="button"
              variant={resultView === 'range' ? 'primary' : 'secondary'}
              aria-pressed={resultView === 'range'}
              onClick={() => onResultViewChange('range')}
            >
              Range
            </Button>
            <Button
              type="button"
              variant={resultView === 'instant' ? 'primary' : 'secondary'}
              aria-pressed={resultView === 'instant'}
              onClick={() => onResultViewChange('instant')}
            >
              Instant
            </Button>
          </div>

          <div {...stylex.props(metricsStyles.windowRow)}>
            <Button
              type="button"
              variant="secondary"
              aria-pressed={showExplain}
              onClick={() => setShowExplain((prev) => !prev)}
            >
              Explain query
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={running || expression.trim().length === 0}
              onClick={() => onRunQuery(expression, resultView)}
            >
              {running ? 'Running...' : 'Run Query'}
            </Button>
          </div>
        </div>

        {showExplain ? (
          <div role="note" aria-label="Query explanation" {...stylex.props(studioLocalStyles.explainPanel)}>
            {explanationText}
          </div>
        ) : null}

        {friendlyError ? (
          <div role="alert" {...stylex.props(metricsStyles.errorBanner)}>
            {friendlyError}
          </div>
        ) : null}

        <div {...stylex.props(metricsStyles.studioSection)}>
          <h3 {...stylex.props(metricsStyles.sectionHeading)}>Curated Examples</h3>
          <div {...stylex.props(metricsStyles.chipRow)}>
            {CURATED_EXAMPLES.map((example) => (
              <button
                key={example.label}
                type="button"
                title={example.expr}
                onClick={() => {
                  onExpressionChange(example.expr);
                  setCursorPos(example.expr.length);
                }}
                {...stylex.props(metricsStyles.chipButton)}
              >
                {example.label}
              </button>
            ))}
          </div>
        </div>

        <div {...stylex.props(metricsStyles.studioSection)}>
          <h3 {...stylex.props(metricsStyles.sectionHeading)}>Discovered Labels (/api/v1/labels)</h3>
          <div {...stylex.props(metricsStyles.chipRow)}>
            {labels.length > 0 ? (
              labels.map((label) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => onExpressionChange(insertLabelIntoExpression(expression, label))}
                  {...stylex.props(metricsStyles.chipButton)}
                >
                  {label}
                </button>
              ))
            ) : (
              <span {...stylex.props(metricsStyles.mutedMono)}>No labels discovered yet</span>
            )}
          </div>
        </div>

        <div {...stylex.props(metricsStyles.studioSection)}>
          <h3 {...stylex.props(metricsStyles.sectionHeading)}>Active Series (/api/v1/series)</h3>
          <div {...stylex.props(metricsStyles.chipRow)}>
            {seriesList.length > 0 ? (
              seriesList.slice(0, 8).map((series, idx) => {
                const chipExpr = formatSeriesChip(series);
                return (
                  <button
                    key={`${chipExpr}-${idx}`}
                    type="button"
                    onClick={() => onExpressionChange(chipExpr)}
                    {...stylex.props(metricsStyles.chipButton)}
                  >
                    {chipExpr}
                  </button>
                );
              })
            ) : (
              <span {...stylex.props(metricsStyles.mutedMono)}>No series discovered yet</span>
            )}
          </div>
        </div>

        <details {...stylex.props(studioLocalStyles.supportDetails)}>
          <summary {...stylex.props(studioLocalStyles.supportSummary)}>
            Supported &amp; unsupported functions
          </summary>
          <div {...stylex.props(studioLocalStyles.supportGrid)}>
            <div>
              <strong>Supported:</strong>{' '}
              <span {...stylex.props(studioLocalStyles.supportCode)}>
                rate(...), avg_over_time(...), sum(...), avg(...), min(...), max(...), quantile(q, ...), by (...), matchers (=, !=, =~, !~)
              </span>
            </div>
            <div>
              <strong>Unsupported (returns 400 bad_data):</strong>{' '}
              <span {...stylex.props(studioLocalStyles.supportCode)}>
                count, histogram_quantile, increase, irate, holt_winters, predict_linear, binary math (+, -, *, /), without (...), subqueries ([5m:1m])
              </span>
            </div>
          </div>
        </details>
      </div>
    </Drawer>
  );
}
