import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  ErrorPanel,
  FreshnessBadge,
  ViewSkeleton,
} from '@zenvora/design-system';
import {
  highContrastDarkTheme,
  highContrastLightTheme,
} from '@zenvora/styles/themes.stylex';
import {
  ApiError,
  resolveTheme,
  toggleHighContrast,
  useAppDispatch,
  useAppSelector,
  useFormatters,
  type ErrorCauseClass,
} from '@zenvora/shell';
import {
  DEMO_DASHBOARDS,
  DEMO_LIVE_DATA,
  fetchKioskDashboard,
  type DashboardLiveData,
  type DashboardRecord,
} from './dashboardsApi';
import { DashboardGridCanvas } from './DashboardGridCanvas';
import { dashboardsStyles } from './dashboards.stylex';

const KIOSK_REFRESH_INTERVAL_MS = 30_000;

interface KioskErrorState {
  status: number;
  title: string;
  message: string;
  causeClass: ErrorCauseClass;
}

function mapKioskError(err: unknown): KioskErrorState {
  if (err instanceof ApiError) {
    if (err.status === 401) {
      return {
        status: 401,
        title: 'Invalid, expired, or revoked kiosk token',
        message:
          err.detail ||
          err.message ||
          'This kiosk URL is no longer valid. Ask an operator or administrator to mint a new read-only kiosk token.',
        causeClass: 'permission',
      };
    }
    if (err.status === 403) {
      return {
        status: 403,
        title: 'Token is not scoped to this dashboard',
        message:
          err.detail ||
          err.message ||
          'This kiosk token cannot access the requested dashboard.',
        causeClass: 'permission',
      };
    }
    if (err.status === 404) {
      return {
        status: 404,
        title: 'Dashboard not found',
        message: err.detail || err.message || 'The requested dashboard does not exist.',
        causeClass: 'not_found',
      };
    }
    return {
      status: err.status,
      title: 'Unable to load kiosk dashboard',
      message: err.detail || err.message || 'An error occurred while loading the kiosk view.',
      causeClass: err.causeClass,
    };
  }
  return {
    status: 0,
    title: 'Unable to load kiosk dashboard',
    message: err instanceof Error ? err.message : 'Unexpected error loading kiosk view.',
    causeClass: 'unknown',
  };
}

/**
 * [HUMAN REVIEW] Read-only NOC wall display view (U13-07, T-34-16).
 * Authenticates strictly via the `X-Kiosk-Token` HTTP header passed to
 * `fetchKioskDashboard` — never persists the raw token in `localStorage` or
 * `sessionStorage`, never sends user Bearer credentials, and renders zero
 * edit/share/admin controls.
 */
export function KioskDashboardView() {
  const { dashboardId = '' } = useParams<{ dashboardId: string }>();
  const [searchParams] = useSearchParams();
  // Read strictly from hash query parameter in memory; never persisted to browser storage.
  const kioskToken = searchParams.get('token') ?? '';

  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const themeMode = useAppSelector((s) => s.uiShell.themeMode);
  const systemTheme = useAppSelector((s) => s.uiShell.systemTheme);
  const resolvedTheme = resolveTheme(themeMode, systemTheme);

  const dispatch = useAppDispatch();
  const { formatTime } = useFormatters();
  const highContrast = useAppSelector((s) => s.uiShell.highContrast);
  const resolved = resolveTheme(themeMode, systemTheme);

  const [dashboard, setDashboard] = useState<DashboardRecord | null>(null);
  const [liveData, setLiveData] = useState<DashboardLiveData | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorState, setErrorState] = useState<KioskErrorState | null>(null);
  const [autoRefreshPaused, setAutoRefreshPaused] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadSnapshot = useCallback(async () => {
    if (!dashboardId) {
      setDashboard(null);
      setLiveData(null);
      setErrorState({
        status: 404,
        title: 'Dashboard not specified',
        message: 'Provide a valid dashboard ID in the kiosk URL.',
        causeClass: 'not_found',
      });
      setLoading(false);
      return;
    }

    if (dataMode === 'demo' && !kioskToken) {
      const demoMatch =
        DEMO_DASHBOARDS.find((d) => d.id === dashboardId) ?? DEMO_DASHBOARDS[0];
      setDashboard(demoMatch);
      setLiveData({ ...DEMO_LIVE_DATA, fetchedAt: new Date().toISOString() });
      setFetchedAt(new Date().toISOString());
      setErrorState(null);
      setLoading(false);
      return;
    }

    try {
      const snapshot = await fetchKioskDashboard(dashboardId, kioskToken);
      setDashboard(snapshot.dashboard);
      setLiveData(snapshot.live_data);
      setFetchedAt(snapshot.fetched_at);
      setErrorState(null);
    } catch (err) {
      // Clear any previously displayed dashboard on 401/403 so zero data leaks.
      setDashboard(null);
      setLiveData(null);
      setErrorState(mapKioskError(err));
    } finally {
      setLoading(false);
    }
  }, [dashboardId, kioskToken, dataMode]);

  useEffect(() => {
    setLoading(true);
    void loadSnapshot();
  }, [loadSnapshot]);

  useEffect(() => {
    if (autoRefreshPaused) {
      return;
    }
    const timer = window.setInterval(() => {
      void loadSnapshot();
    }, KIOSK_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [autoRefreshPaused, loadSnapshot]);

  useEffect(() => {
    const clockTimer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(clockTimer);
  }, []);

  const isDemoPreview = dataMode === 'demo' && !kioskToken;

  const emptyLiveData = useMemo<DashboardLiveData>(
    () => ({
      hosts: [],
      incidents: [],
      overview: {
        active_hosts: null,
        online_hosts: null,
        open_incidents: null,
        firing_rules: null,
        metrics_per_sec: null,
      },
      seriesByMetric: {},
      fetchedAt: null,
    }),
    [],
  );

  return (
    <main
      data-testid="kiosk-dashboard-view"
      data-contrast={highContrast ? 'high' : 'standard'}
      style={{ fontSize: '18px' }}
      {...stylex.props(
        highContrast ? (resolved === 'dark' ? highContrastDarkTheme : highContrastLightTheme) : null,
        dashboardsStyles.kioskShell,
      )}
    >
      <header {...stylex.props(dashboardsStyles.kioskHeader)}>
        <div {...stylex.props(dashboardsStyles.toolbarGroup)}>
          <h1 style={{ fontSize: '30px' }} {...stylex.props(dashboardsStyles.kioskTitle)}>
            {dashboard?.name ?? 'Kiosk Display'}
          </h1>
          <Badge tone="neutral">Read-only Kiosk</Badge>
          {isDemoPreview && <Badge tone="warn">DEMO DATA</Badge>}
        </div>

        <div style={{ fontSize: '16px' }} {...stylex.props(dashboardsStyles.kioskMeta)}>
          <span aria-label="Current local time">{formatTime(nowMs)}</span>
          <FreshnessBadge updatedAt={fetchedAt} hasError={Boolean(errorState)} />
          <Button
            type="button"
            variant="secondary"
            aria-pressed={highContrast}
            onClick={() => dispatch(toggleHighContrast())}
          >
            {highContrast ? 'Standard Contrast' : 'High Contrast'}
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => setAutoRefreshPaused((prev) => !prev)}
          >
            {autoRefreshPaused ? 'Resume 30s refresh' : 'Pause refresh'}
          </Button>
          <Button type="button" variant="secondary" onClick={() => void loadSnapshot()}>
            Refresh now
          </Button>
        </div>
      </header>

      {loading ? (
        <ViewSkeleton />
      ) : errorState ? (
        <div {...stylex.props(dashboardsStyles.kioskErrorBox)}>
          <ErrorPanel
            title={errorState.title}
            error={{
              status: errorState.status,
              message: errorState.message,
              detail: errorState.message,
              causeClass: errorState.causeClass,
            }}
            context={`kiosk:${dashboardId}`}
            onRetry={() => void loadSnapshot()}
          />
        </div>
      ) : dashboard ? (
        <>
          {liveData?.partialErrors && liveData.partialErrors.length > 0 && (
            <div role="status" {...stylex.props(dashboardsStyles.exportBanner)}>
              Partial telemetry warning: {liveData.partialErrors.join(' · ')}
            </div>
          )}
          <DashboardGridCanvas
            widgets={dashboard.widgets}
            liveData={liveData ?? emptyLiveData}
            variables={dashboard.variables}
            theme={resolvedTheme}
            timeRange={dashboard.time_range}
            editMode={false}
            kioskMode={true}
            demoData={isDemoPreview}
          />
        </>
      ) : null}
    </main>
  );
}
