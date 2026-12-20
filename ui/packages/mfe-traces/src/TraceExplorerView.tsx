import { useCallback, useEffect, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  PageHeader,
  Select,
  TableRegion,
} from '@zenvora/design-system';
import { useAppSelector, useI18n } from '@zenvora/shell';
import { tracesStyles } from './traces.stylex';
import {
  fetchTraceById,
  fetchTraces,
  type TraceDetailResponse,
  type TraceStatusCode,
  type TraceSummary,
  type TraceWindow,
} from './tracesApi';
import { TraceWaterfall } from './TraceWaterfall';

const PAGE_SIZE = 20;

export function TraceExplorerView() {
  const { t } = useI18n();
  const token = useAppSelector((s) => s.auth.token);

  const [serviceName, setServiceName] = useState('');
  const [statusCode, setStatusCode] = useState<TraceStatusCode | ''>('');
  const [windowKey, setWindowKey] = useState<TraceWindow>('1h');
  const [offset, setOffset] = useState(0);
  const [reloadTick, setReloadTick] = useState(0);

  const [items, setItems] = useState<TraceSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TraceDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const loadList = useCallback(
    async (signal: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchTraces(
          {
            service_name: serviceName,
            status_code: statusCode,
            window: windowKey,
            limit: PAGE_SIZE,
            offset,
          },
          token,
          signal,
        );
        if (signal.aborted) return;
        setItems(res.items);
        setTotal(res.total);
      } catch (err) {
        if (signal.aborted) return;
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        setItems([]);
        setTotal(0);
      } finally {
        if (!signal.aborted) {
          setLoading(false);
        }
      }
    },
    [serviceName, statusCode, windowKey, offset, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadList(controller.signal);
    return () => controller.abort();
  }, [loadList, reloadTick]);

  useEffect(() => {
    if (!selectedTraceId) {
      setDetail(null);
      setDetailError(null);
      return;
    }
    const controller = new AbortController();
    setDetailLoading(true);
    setDetailError(null);
    fetchTraceById(selectedTraceId, token, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setDetail(res);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          const msg = err instanceof Error ? err.message : String(err);
          setDetailError(msg);
          setDetail(null);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setDetailLoading(false);
        }
      });
    return () => controller.abort();
  }, [selectedTraceId, token]);

  const handleSelectRow = (traceId: string) => {
    setSelectedTraceId(traceId);
  };

  const hasPrev = offset > 0;
  const hasNext = offset + items.length < total;
  const rangeStart = total === 0 ? 0 : offset + 1;
  const rangeEnd = offset + items.length;

  return (
    <div {...stylex.props(tracesStyles.stack)}>
      <PageHeader
        title={t('pages.traces.title')}
        description={t('pages.traces.description')}
      />

      <Card>
        <div {...stylex.props(tracesStyles.toolbar)}>
          <label {...stylex.props(tracesStyles.field)}>
            <span>{t('traces.filters.service')}</span>
            <Input
              aria-label={t('traces.filters.service')}
              placeholder={t('traces.filters.servicePlaceholder')}
              value={serviceName}
              onChange={(e) => {
                setServiceName(e.target.value);
                setOffset(0);
              }}
              style={{ minWidth: '220px' }}
            />
          </label>

          <label {...stylex.props(tracesStyles.field)}>
            <span>{t('traces.filters.status')}</span>
            <Select
              aria-label={t('traces.filters.status')}
              value={statusCode}
              onChange={(e) => {
                setStatusCode(e.target.value as TraceStatusCode | '');
                setOffset(0);
              }}
            >
              <option value="">{t('traces.filters.statusAll')}</option>
              <option value="ERROR">{t('traces.filters.statusError')}</option>
              <option value="OK">{t('traces.filters.statusOk')}</option>
              <option value="UNSET">{t('traces.filters.statusUnset')}</option>
            </Select>
          </label>

          <label {...stylex.props(tracesStyles.field)}>
            <span>{t('traces.filters.window')}</span>
            <Select
              aria-label={t('traces.filters.window')}
              value={windowKey}
              onChange={(e) => {
                setWindowKey(e.target.value as TraceWindow);
                setOffset(0);
              }}
            >
              <option value="15m">{t('traces.filters.window15m')}</option>
              <option value="1h">{t('traces.filters.window1h')}</option>
              <option value="6h">{t('traces.filters.window6h')}</option>
              <option value="24h">{t('traces.filters.window24h')}</option>
            </Select>
          </label>

          <Button
            variant="secondary"
            onClick={() => setReloadTick((n) => n + 1)}
            disabled={loading}
          >
            {t('traces.actions.refresh')}
          </Button>
        </div>
      </Card>

      <Card>
        {loading ? (
          <div {...stylex.props(tracesStyles.loadingState)}>{t('traces.states.loading')}</div>
        ) : error ? (
          <div {...stylex.props(tracesStyles.errorBanner)} role="alert">
            <span>
              {t('traces.states.errorPrefix')}: {error}
            </span>
            <Button variant="secondary" onClick={() => setReloadTick((n) => n + 1)}>
              {t('traces.actions.retry')}
            </Button>
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            title={t('traces.states.emptyTitle')}
            description={t('traces.states.emptyDescription')}
          />
        ) : (
          <>
            <TableRegion label={t('traces.table.ariaLabel')}>
              <thead>
                <tr>
                  <th {...stylex.props(tracesStyles.th)}>{t('traces.table.traceId')}</th>
                  <th {...stylex.props(tracesStyles.th)}>{t('traces.table.service')}</th>
                  <th {...stylex.props(tracesStyles.th)}>{t('traces.table.operation')}</th>
                  <th {...stylex.props(tracesStyles.th)}>{t('traces.table.status')}</th>
                  <th {...stylex.props(tracesStyles.th)}>{t('traces.table.spans')}</th>
                  <th {...stylex.props(tracesStyles.th)}>{t('traces.table.duration')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((trace) => {
                  const isSelected = selectedTraceId === trace.trace_id;
                  const upperStatus = trace.status_code.toUpperCase();
                  const tone =
                    upperStatus === 'ERROR'
                      ? 'crit'
                      : upperStatus === 'OK'
                        ? 'ok'
                        : 'neutral';
                  return (
                    <tr
                      key={trace.trace_id}
                      {...stylex.props(
                        tracesStyles.row,
                        isSelected && tracesStyles.rowSelected,
                      )}
                      onClick={() => handleSelectRow(trace.trace_id)}
                      data-testid="trace-list-row"
                      aria-selected={isSelected}
                    >
                      <td {...stylex.props(tracesStyles.td, tracesStyles.mono)}>
                        {trace.trace_id}
                      </td>
                      <td {...stylex.props(tracesStyles.td)}>{trace.root_service}</td>
                      <td {...stylex.props(tracesStyles.td)}>{trace.root_span_name}</td>
                      <td {...stylex.props(tracesStyles.td)}>
                        <Badge tone={tone}>{trace.status_code}</Badge>
                      </td>
                      <td {...stylex.props(tracesStyles.td)}>{trace.span_count}</td>
                      <td {...stylex.props(tracesStyles.td, tracesStyles.mono)}>
                        {`${trace.duration_ms.toFixed(1)} ms`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </TableRegion>

            <div {...stylex.props(tracesStyles.paginationBar)}>
              <span {...stylex.props(tracesStyles.muted)}>
                {`${rangeStart}-${rangeEnd} / ${total}`}
              </span>
              <div {...stylex.props(tracesStyles.paginationActions)}>
                <Button
                  variant="secondary"
                  disabled={!hasPrev}
                  onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
                >
                  {t('traces.actions.previous')}
                </Button>
                <Button
                  variant="secondary"
                  disabled={!hasNext}
                  onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
                >
                  {t('traces.actions.next')}
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>

      {selectedTraceId ? (
        <Card>
          <div {...stylex.props(tracesStyles.detailHeader)}>
            <div {...stylex.props(tracesStyles.detailMeta)}>
              <strong {...stylex.props(tracesStyles.mono)}>
                {t('traces.waterfall.title')}: {selectedTraceId}
              </strong>
              {detail ? (
                <>
                  <span>{`${detail.span_count} ${t('traces.waterfall.spansLabel')}`}</span>
                  <span {...stylex.props(tracesStyles.mono)}>
                    {`${detail.duration_ms.toFixed(1)} ms`}
                  </span>
                </>
              ) : null}
            </div>
            <Button variant="secondary" onClick={() => setSelectedTraceId(null)}>
              {t('traces.actions.close')}
            </Button>
          </div>

          {detailLoading ? (
            <div {...stylex.props(tracesStyles.loadingState)}>
              {t('traces.waterfall.loading')}
            </div>
          ) : detailError ? (
            <div {...stylex.props(tracesStyles.errorBanner)} role="alert">
              <span>
                {t('traces.waterfall.errorPrefix')}: {detailError}
              </span>
            </div>
          ) : detail ? (
            <TraceWaterfall spans={detail.spans} />
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}
