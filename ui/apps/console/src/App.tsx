/// <reference types="vite/client" />
import { useEffect, useMemo, useState } from 'react';
import {
  fetchMetricsQuery,
  streamMetrics,
  type MetricPoint,
  type StreamStatus,
  type TimeWindow,
} from './api/metrics';
import MetricChart from './components/MetricChart';

export const MAX_CHART_POINTS = 2000;

const METRIC_OPTIONS = [
  { name: 'system.cpu.utilization', unit: '%' },
  { name: 'system.memory.utilization', unit: '%' },
] as const;

const TIME_WINDOWS: TimeWindow[] = ['15m', '1h', '6h'];

const DEFAULT_DEV_TOKEN =
  import.meta.env.VITE_DEV_TOKEN ?? 'hb_dev_token_local_only_00000001';

function appendBoundedPoint(prev: MetricPoint[], next: MetricPoint): MetricPoint[] {
  const combined = [...prev, next];
  if (combined.length > MAX_CHART_POINTS) {
    return combined.slice(combined.length - MAX_CHART_POINTS);
  }
  return combined;
}

export default function App() {
  const [metricName, setMetricName] = useState<string>(METRIC_OPTIONS[0].name);
  const [hostId, setHostId] = useState<string>('dev-host-01');
  const [windowRange, setWindowRange] = useState<TimeWindow>('15m');
  const [token, setToken] = useState<string>(DEFAULT_DEV_TOKEN);
  const [points, setPoints] = useState<MetricPoint[]>([]);
  const [streamStatus, setStreamStatus] = useState<StreamStatus>('connecting');
  const [queryError, setQueryError] = useState<string | null>(null);

  const activeUnit = useMemo(() => {
    const matched = METRIC_OPTIONS.find((m) => m.name === metricName);
    return points.at(-1)?.unit ?? matched?.unit ?? '';
  }, [metricName, points]);

  useEffect(() => {
    const controller = new AbortController();
    const trimmedHost = hostId.trim() || undefined;
    let active = true;

    async function loadAndStream() {
      setQueryError(null);
      setStreamStatus('connecting');

      try {
        const backfill = await fetchMetricsQuery(
          {
            metric_name: metricName,
            host_id: trimmedHost,
            window: windowRange,
          },
          token,
          controller.signal,
        );

        if (!active || controller.signal.aborted) {
          return;
        }

        const boundedBackfill =
          backfill.length > MAX_CHART_POINTS
            ? backfill.slice(backfill.length - MAX_CHART_POINTS)
            : backfill;
        setPoints(boundedBackfill);

        const lastTimestamp = boundedBackfill.at(-1)?.timestamp;
        await streamMetrics(
          {
            metric_name: metricName,
            host_id: trimmedHost,
            since: lastTimestamp,
          },
          token,
          (sample) => {
            if (!active) {
              return;
            }
            setPoints((prev) => appendBoundedPoint(prev, sample));
          },
          (status) => {
            if (!active) {
              return;
            }
            setStreamStatus(status);
          },
          controller.signal,
        );
      } catch (err) {
        if (controller.signal.aborted || !active) {
          return;
        }
        setStreamStatus('error');
        setQueryError(err instanceof Error ? err.message : 'Failed to load metrics');
      }
    }

    void loadAndStream();

    return () => {
      active = false;
      controller.abort();
    };
  }, [metricName, hostId, windowRange, token]);

  const statusColor =
    streamStatus === 'live'
      ? '#22c55e'
      : streamStatus === 'connecting'
        ? '#f59e0b'
        : '#ef4444';

  return (
    <div
      style={{
        minHeight: '100vh',
        backgroundColor: '#020617',
        color: '#e2e8f0',
        fontFamily:
          'Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        padding: '24px',
      }}
    >
      <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '20px',
          borderBottom: '1px solid #1e293b',
          paddingBottom: '16px',
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 600 }}>
            Zenvora — Live Metrics
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#94a3b8' }}>
            Real-time host telemetry backfill &amp; SSE stream
          </p>
        </div>

        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            padding: '6px 12px',
            borderRadius: '9999px',
            backgroundColor: '#0f172a',
            border: '1px solid #1e293b',
            fontSize: '13px',
            textTransform: 'capitalize',
          }}
        >
          <span
            style={{
              width: '8px',
              height: '8px',
              borderRadius: '50%',
              backgroundColor: statusColor,
            }}
          />
          <span>{streamStatus}</span>
        </div>
      </header>

      <section
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '16px',
          alignItems: 'flex-end',
          marginBottom: '20px',
          padding: '16px',
          backgroundColor: '#0f172a',
          borderRadius: '8px',
          border: '1px solid #1e293b',
        }}
      >
        <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
          <span>Metric</span>
          <select
            aria-label="Metric"
            value={metricName}
            onChange={(e) => setMetricName(e.target.value)}
            style={{
              backgroundColor: '#020617',
              color: '#f8fafc',
              border: '1px solid #334155',
              borderRadius: '6px',
              padding: '6px 10px',
            }}
          >
            {METRIC_OPTIONS.map((opt) => (
              <option key={opt.name} value={opt.name}>
                {opt.name}
              </option>
            ))}
          </select>
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
          <span>Host</span>
          <input
            aria-label="Host"
            type="text"
            value={hostId}
            placeholder="All hosts"
            onChange={(e) => setHostId(e.target.value)}
            style={{
              backgroundColor: '#020617',
              color: '#f8fafc',
              border: '1px solid #334155',
              borderRadius: '6px',
              padding: '6px 10px',
              width: '160px',
            }}
          />
        </label>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
          <span>Time Range</span>
          <div style={{ display: 'flex', gap: '6px' }}>
            {TIME_WINDOWS.map((win) => {
              const selected = windowRange === win;
              return (
                <button
                  key={win}
                  type="button"
                  onClick={() => setWindowRange(win)}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '6px',
                    border: '1px solid',
                    borderColor: selected ? '#38bdf8' : '#334155',
                    backgroundColor: selected ? '#0c4a6e' : '#020617',
                    color: selected ? '#e0f2fe' : '#cbd5e1',
                    cursor: 'pointer',
                  }}
                >
                  {win}
                </button>
              );
            })}
          </div>
        </div>

        <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
          <span>Bearer Token</span>
          <input
            aria-label="Bearer Token"
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            style={{
              backgroundColor: '#020617',
              color: '#f8fafc',
              border: '1px solid #334155',
              borderRadius: '6px',
              padding: '6px 10px',
              width: '240px',
            }}
          />
        </label>
      </section>

      {queryError ? (
        <div
          role="alert"
          style={{
            marginBottom: '16px',
            padding: '10px 14px',
            borderRadius: '6px',
            backgroundColor: '#450a0a',
            border: '1px solid #991b1b',
            color: '#fecaca',
            fontSize: '13px',
          }}
        >
          {queryError}
        </div>
      ) : null}

      <main
        style={{
          backgroundColor: '#0f172a',
          borderRadius: '8px',
          border: '1px solid #1e293b',
          padding: '16px',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            marginBottom: '8px',
            fontSize: '13px',
            color: '#94a3b8',
          }}
        >
          <span>
            {metricName} {hostId.trim() ? `(${hostId.trim()})` : '(all hosts)'}
          </span>
          <span>{points.length} samples</span>
        </div>
        <MetricChart points={points} metricName={metricName} unit={activeUnit} />
      </main>
    </div>
  );
}
