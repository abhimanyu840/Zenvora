import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NavLink, useLocation, useNavigate } from 'react-router';
import * as stylex from '@stylexjs/stylex';
import {
  Banner,
  BrandLogo,
  CommandPalette,
  Drawer,
  Icon,
  PopoverMenu,
  type CommandItem,
  type IconName,
  type PopoverMenuItem,
} from '@zenvora/design-system';
import {
  darkTheme,
  highContrastDarkTheme,
  highContrastLightTheme,
  lightTheme,
} from '@zenvora/design-system/themes.stylex';
import { shellStyles } from './AppShell.stylex';
import { AppRouter } from '../router/AppRouter';
import { setActiveLocale, useI18n } from '../i18n';
import { apiFetch, setApiTenantId } from '../api/client';
import { InContextHelpDrawer } from '../components/InContextHelpDrawer';
import { GuidedTourOverlay } from '../components/GuidedTourOverlay';
import { KeyboardShortcutsModal } from '../components/KeyboardShortcutsModal';
import { IdleTimeoutModal } from './IdleTimeoutModal';
import { PresenterOverlay } from './PresenterOverlay';
import { UserPreferencesModal } from './UserPreferencesModal';

const SignInModal = lazy(() =>
  import('./SignInModal').then((m) => ({ default: m.SignInModal })),
);
import { setSignInModalOpen, signOut, expireSession, touchSessionActivity } from '../store/authSlice';
import {
  fetchSummary,
  resetSummary,
  useAlertSummary,
  useProblemSummary,
} from '../store/summarySlice';
import { fetchSavedViews, selectPinnedNavViews } from '../store/savedViewsSlice';
import {
  fetchNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  resetNotifications,
  selectFilteredNotifications,
  selectNotificationsState,
  selectUnreadNotificationCount,
  setNotificationCategoryFilter,
  type NotificationCategory,
} from '../store/notificationsSlice';
import { buildSavedViewUrl, type SavedViewScope } from '../api/savedViewsApi';
import { useAppDispatch, useAppSelector } from '../store/store';
import {
  resolveTheme,
  routeFromHash,
  selectBrandConfig,
  setActiveTenantId,
  setColorBlindMode,
  setCommandPaletteOpen,
  setDataMode,
  setPresenterMode,
  setScenarioPlaying,
  stepScenario,
  resetDemoWorkspace,
  setDirectionOverride,
  setLanguage,
  setPreferencesModalOpen,
  setReducedMotion,
  setRoute,
  setTenants,
  setSystemTheme,
  setThemeMode,
  setTimezone,
  setUiDensity,
  setWallboardActive,
  setWallboardIntervalSec,
  setWallboardPaused,
  toggleHighContrast,
  toggleRailCollapsed,
  toggleWallboardActive,
  toggleWallboardRoute,
  WALLBOARD_ROUTE_OPTIONS,
  type WallboardIntervalSec,
  type WallboardRoute,
} from '../store/uiShellSlice';

type NavSectionId = 'top' | 'monitor' | 'respond' | 'report' | 'connect' | 'admin';

interface NavEntry {
  id: string;
  path: string;
  labelKey: string;
  icon: IconName;
  section: NavSectionId;
  roles: ReadonlyArray<string>;
  keywords: string[];
}

const ALL_ROLES: ReadonlyArray<string> = ['viewer', 'operator', 'auditor', 'admin'];

const NAV_ITEMS: ReadonlyArray<NavEntry> = [
  {
    id: 'overview',
    path: '/home',
    labelKey: 'nav.home',
    icon: 'metrics',
    section: 'top',
    roles: ALL_ROLES,
    keywords: ['home', 'overview', 'executive', 'summary'],
  },
  {
    id: 'hosts',
    path: '/servers',
    labelKey: 'nav.servers',
    icon: 'hosts',
    section: 'monitor',
    roles: ALL_ROLES,
    keywords: ['hosts', 'inventory', 'agents', 'servers', 'devices'],
  },
  {
    id: 'topology',
    path: '/service-map',
    labelKey: 'nav.serviceMap',
    icon: 'topology',
    section: 'monitor',
    roles: ALL_ROLES,
    keywords: ['cmdb', 'graph', 'dependencies', 'map', 'topology'],
  },
  {
    id: 'metrics',
    path: '/metrics',
    labelKey: 'nav.metrics',
    icon: 'metrics',
    section: 'monitor',
    roles: ALL_ROLES,
    keywords: ['metrics', 'promql', 'cpu', 'charts', 'performance'],
  },
  {
    id: 'logs',
    path: '/logs',
    labelKey: 'nav.logs',
    icon: 'logs',
    section: 'monitor',
    roles: ALL_ROLES,
    keywords: ['logs', 'explorer', 'events', 'search'],
  },
  {
    id: 'traces',
    path: '/traces',
    labelKey: 'nav.traces',
    icon: 'topology',
    section: 'monitor',
    roles: ALL_ROLES,
    keywords: ['traces', 'otel', 'spans', 'waterfall'],
  },
  {
    id: 'storage',
    path: '/storage',
    labelKey: 'nav.storage',
    icon: 'hosts',
    section: 'monitor',
    roles: ALL_ROLES,
    keywords: ['storage', 'san', 'nas', 'arrays', 'pools', 'luns', 'paths', 'capacity', 'hitachi', 'netapp', 'dell'],
  },
  {
    id: 'incidents',
    path: '/problems',
    labelKey: 'nav.problems',
    icon: 'incidents',
    section: 'respond',
    roles: ALL_ROLES,
    keywords: ['incidents', 'problems', 'rca', 'root cause', 'ai'],
  },
  {
    id: 'alerts',
    path: '/alert-rules',
    labelKey: 'nav.alertRules',
    icon: 'alerts',
    section: 'respond',
    roles: ALL_ROLES,
    keywords: ['alerts', 'rules', 'thresholds'],
  },
  {
    id: 'dashboards',
    path: '/dashboards',
    labelKey: 'nav.dashboardsAndReports',
    icon: 'dashboard',
    section: 'report',
    roles: ALL_ROLES,
    keywords: ['dashboards', 'reports', 'charts'],
  },
  {
    id: 'slos',
    path: '/slos',
    labelKey: 'nav.slos',
    icon: 'report',
    section: 'report',
    roles: ALL_ROLES,
    keywords: ['slo', 'service health', 'uptime', 'error budget'],
  },
  {
    id: 'connections',
    path: '/integrations',
    labelKey: 'nav.integrations',
    icon: 'admin',
    section: 'connect',
    roles: ['operator', 'admin'],
    keywords: ['connections', 'integrations', 'add data', 'servicenow', 'dynatrace'],
  },
  {
    id: 'admin-users',
    path: '/admin/users',
    labelKey: 'nav.usersAccess',
    icon: 'user',
    section: 'admin',
    roles: ['admin'],
    keywords: ['admin', 'users', 'access', 'rbac', 'sso'],
  },
  {
    id: 'admin-privacy',
    path: '/admin/privacy',
    labelKey: 'nav.dataPrivacy',
    icon: 'shield',
    section: 'admin',
    roles: ['admin'],
    keywords: ['admin', 'privacy', 'pii', 'retention'],
  },
  {
    id: 'admin-audit',
    path: '/admin/audit',
    labelKey: 'nav.auditLog',
    icon: 'logs',
    section: 'admin',
    roles: ['admin', 'auditor'],
    keywords: ['admin', 'audit', 'log', 'compliance'],
  },
  {
    id: 'admin-settings',
    path: '/admin/settings',
    labelKey: 'nav.settingsLicense',
    icon: 'admin',
    section: 'admin',
    roles: ['admin'],
    keywords: ['admin', 'settings', 'license', 'system'],
  },
];

const NAV_SECTIONS: ReadonlyArray<{ id: NavSectionId; labelKey: string | null }> = [
  { id: 'top', labelKey: null },
  { id: 'monitor', labelKey: 'nav.groups.monitor' },
  { id: 'respond', labelKey: 'nav.groups.respond' },
  { id: 'report', labelKey: 'nav.groups.report' },
  { id: 'connect', labelKey: 'nav.groups.connect' },
  { id: 'admin', labelKey: 'nav.groups.admin' },
];

const RECENT_COMMANDS_PREFIX = 'zenvora.recentCommands';
const MAX_RECENT_COMMANDS = 5;

const NAV_SHORTCUTS: Readonly<Record<string, string>> = {
  '/home': 'g h',
  '/servers': 'g s',
  '/problems': 'g p',
  '/alert-rules': 'g a',
  '/metrics': 'g m',
  '/logs': 'g l',
  '/dashboards': 'g d',
  '/slos': 'g o',
};

const G_CHORD_ROUTES: Readonly<Record<string, string>> = {
  h: '/home',
  s: '/servers',
  p: '/problems',
  a: '/alert-rules',
  m: '/metrics',
  l: '/logs',
  d: '/dashboards',
  o: '/slos',
  '?': '/help',
};

interface RecentCommandEntry {
  id: string;
  label: string;
  subtitle?: string;
  icon?: IconName;
  shortcut?: string;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.isContentEditable;
}

function isAllowedCommandId(id: string): boolean {
  if (id.startsWith('nav:')) {
    const path = id.slice(4);
    return path.startsWith('/') && !path.startsWith('//');
  }
  return (
    id.startsWith('host:') ||
    id.startsWith('problem:') ||
    id.startsWith('rule:') ||
    id.startsWith('action:')
  );
}

function loadRecentCommands(tenantId: string): RecentCommandEntry[] {
  try {
    const raw = window.localStorage.getItem(`${RECENT_COMMANDS_PREFIX}.${tenantId}`);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((entry): entry is RecentCommandEntry => {
        if (!entry || typeof entry !== 'object') {
          return false;
        }
        const candidate = entry as Record<string, unknown>;
        return (
          typeof candidate.id === 'string' &&
          typeof candidate.label === 'string' &&
          isAllowedCommandId(candidate.id)
        );
      })
      .slice(0, MAX_RECENT_COMMANDS);
  } catch {
    return [];
  }
}

function saveRecentCommands(tenantId: string, entries: RecentCommandEntry[]): void {
  try {
    window.localStorage.setItem(
      `${RECENT_COMMANDS_PREFIX}.${tenantId}`,
      JSON.stringify(entries.slice(0, MAX_RECENT_COMMANDS)),
    );
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

const WALLBOARD_INTERVALS: ReadonlyArray<WallboardIntervalSec> = [15, 30, 60];
const WALLBOARD_ROUTE_LABEL_KEYS: Record<WallboardRoute, string> = {
  '/home': 'nav.home',
  '/service-map': 'nav.serviceMap',
  '/problems': 'nav.problems',
  '/metrics': 'nav.metrics',
};

const SAVED_VIEW_SCOPE_KEYS: Record<SavedViewScope, string> = {
  servers: 'savedViews.scopes.servers',
  logs: 'savedViews.scopes.logs',
  problems: 'savedViews.scopes.problems',
  metrics: 'savedViews.scopes.metrics',
};

const IDLE_WARNING_MS = 14 * 60 * 1000;
const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const ACTIVITY_THROTTLE_MS = 30 * 1000;

function getTimezoneOptions(): string[] {
  let localTz = 'UTC';
  try {
    localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    localTz = 'UTC';
  }
  const base = [localTz, 'UTC', 'America/New_York', 'Europe/London', 'Asia/Tokyo'];
  return Array.from(new Set(base));
}

function resolvePageTitle(pathname: string, t: (key: string) => string): string {
  if (pathname === '/help' || pathname.startsWith('/help/')) {
    return t('pages.help.title');
  }
  if (pathname.startsWith('/dashboards/') || pathname.startsWith('/kiosk/dashboards/')) {
    return t('pages.dashboards.title');
  }
  if (pathname.startsWith('/servers/')) {
    return t('pages.servers.title');
  }
  if (pathname.startsWith('/problems/')) {
    return t('pages.problems.title');
  }
  if (pathname === '/storage' || pathname.startsWith('/storage/')) {
    return t('pages.storage.title');
  }
  switch (pathname) {
    case '/home':
    case '/overview':
      return t('pages.home.title');
    case '/servers':
    case '/hosts':
      return t('pages.servers.title');
    case '/service-map':
    case '/topology':
      return t('pages.serviceMap.title');
    case '/metrics':
      return t('pages.metrics.title');
    case '/logs':
      return t('pages.logs.title');
    case '/traces':
      return t('pages.traces.title');
    case '/problems':
    case '/incidents':
      return t('pages.problems.title');
    case '/alert-rules':
    case '/alerts':
      return t('pages.alertRules.title');
    case '/dashboards':
      return t('pages.dashboards.title');
    case '/reports':
      return t('pages.reports.title');
    case '/slos':
      return t('pages.slos.title');
    case '/integrations':
    case '/connections':
      return t('pages.integrations.title');
    case '/admin':
    case '/admin/users':
      return t('pages.admin.usersAccess.title');
    case '/admin/privacy':
      return t('pages.admin.dataPrivacy.title');
    case '/admin/audit':
      return t('pages.admin.auditLog.title');
    case '/admin/settings':
      return t('pages.admin.settingsLicense.title');
    case '/admin/resolution':
      return t('common.possibleDuplicateServers');
    case '/admin/sso':
      return 'Sign-in & Access';
    case '/login':
      return t('header.signIn');
    case '/invite':
      return t('invite.title');
    default:
      return t('pages.home.title');
  }
}

function userInitials(label: string): string {
  const parts = label.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return 'HB';
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export function AppShell() {
  const dispatch = useAppDispatch();
  const location = useLocation();
  const navigate = useNavigate();
  const { t } = useI18n();

  const token = useAppSelector((s) => s.auth.token);
  const authMethod = useAppSelector((s) => s.auth.authMethod);
  const userLabel = useAppSelector((s) => s.auth.userLabel);
  const role = useAppSelector((s) => s.auth.role);
  const email = useAppSelector((s) => s.auth.email);
  const signInModalOpen = useAppSelector((s) => s.auth.signInModalOpen);
  const lastActivityAt = useAppSelector((s) => s.auth.lastActivityAt);
  const reauthRequired = useAppSelector((s) => s.auth.reauthRequired);

  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const scenarioPlaying = useAppSelector((s) => s.uiShell.scenarioPlaying);
  const scenarioStep = useAppSelector((s) => s.uiShell.scenarioStep);
  const presenterMode = useAppSelector((s) => s.uiShell.presenterMode);
  const themeMode = useAppSelector((s) => s.uiShell.themeMode);
  const systemTheme = useAppSelector((s) => s.uiShell.systemTheme);
  const railCollapsed = useAppSelector((s) => s.uiShell.railCollapsed);
  const activeTenantId = useAppSelector((s) => s.uiShell.activeTenantId);
  const [notifOpen, setNotifOpen] = useState(false);
  const notificationsState = useAppSelector(selectNotificationsState);
  const filteredNotifications = useAppSelector(selectFilteredNotifications);
  const unreadNotificationCount = useAppSelector(selectUnreadNotificationCount);
  const tenants = useAppSelector((s) => s.uiShell.tenants);
  const commandPaletteOpen = useAppSelector((s) => s.uiShell.commandPaletteOpen);
  const wallboardActive = useAppSelector((s) => s.uiShell.wallboardActive);
  const wallboardPaused = useAppSelector((s) => s.uiShell.wallboardPaused);
  const wallboardIntervalSec = useAppSelector((s) => s.uiShell.wallboardIntervalSec);
  const storedWallboardRoutes = useAppSelector((s) => s.uiShell.wallboardRoutes);
  const wallboardRoutes: ReadonlyArray<WallboardRoute> =
    storedWallboardRoutes.length > 0 ? storedWallboardRoutes : WALLBOARD_ROUTE_OPTIONS;
  const language = useAppSelector((s) => s.uiShell.language);
  const timezone = useAppSelector((s) => s.uiShell.timezone);
  const highContrast = useAppSelector((s) => s.uiShell.highContrast);
  const reducedMotion = useAppSelector((s) => s.uiShell.reducedMotion);
  const colorBlindMode = useAppSelector((s) => s.uiShell.colorBlindMode);
  const directionOverride = useAppSelector((s) => s.uiShell.directionOverride);
  const uiDensity = useAppSelector((s) => s.uiShell.uiDensity);
  const resolvedDir = directionOverride === 'auto' ? 'ltr' : directionOverride;

  useEffect(() => {
    setActiveLocale(language);
    if (typeof document !== 'undefined') {
      document.documentElement.lang = language;
      document.documentElement.dir = resolvedDir;
      document.documentElement.dataset.contrast = highContrast ? 'high' : 'standard';
      document.documentElement.dataset.reducedMotion = reducedMotion === 'reduce' ? 'true' : 'false';
      document.documentElement.dataset.colorBlind = colorBlindMode;
    }
  }, [language, resolvedDir, highContrast, reducedMotion, colorBlindMode]);
  useEffect(() => {
    if (dataMode !== 'demo' || !scenarioPlaying) {
      return;
    }
    if (scenarioStep >= 5) {
      dispatch(setScenarioPlaying(false));
      return;
    }
    const timer = window.setInterval(() => {
      dispatch(stepScenario(undefined));
    }, 5000);
    return () => window.clearInterval(timer);
  }, [dataMode, scenarioPlaying, scenarioStep, dispatch]);

  const brand = useAppSelector(selectBrandConfig);

  const { openCount } = useProblemSummary();
  const { firingCount } = useAlertSummary();
  const pinnedNavViews = useAppSelector(selectPinnedNavViews);

  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [idleWarningOpen, setIdleWarningOpen] = useState(false);
  const [idleRemainingSec, setIdleRemainingSec] = useState(60);
  const [shortcutsModalOpen, setShortcutsModalOpen] = useState(false);
  const [paletteEntities, setPaletteEntities] = useState<CommandItem[]>([]);
  const [recentCommands, setRecentCommands] = useState<RecentCommandEntry[]>(() =>
    loadRecentCommands(activeTenantId),
  );
  const lastTouchRef = useRef(0);
  const pendingGRef = useRef(false);
  const gChordTimerRef = useRef<number | null>(null);

  const resolved = resolveTheme(themeMode, systemTheme);
  const effectiveRole = role || 'viewer';
  const isAuthStandaloneRoute =
    location.pathname === '/login' || location.pathname === '/invite';
  const isKioskMode =
    location.pathname.startsWith('/kiosk/dashboards/') ||
    new URLSearchParams(location.search).get('kiosk') === '1';
  const activeTenant = useMemo(
    () => tenants.find((item) => item.id === activeTenantId) ?? tenants[0],
    [tenants, activeTenantId],
  );
  const visibleNavItems = useMemo(
    () => NAV_ITEMS.filter((item) => item.roles.includes(effectiveRole)),
    [effectiveRole],
  );

  useEffect(() => {
    if (!token && dataMode !== 'demo' && !isAuthStandaloneRoute && !isKioskMode) {
      navigate('/login', { replace: true });
    }
  }, [token, dataMode, isAuthStandaloneRoute, isKioskMode, navigate]);

  useEffect(() => {
    const pageTitle = resolvePageTitle(location.pathname, t);
    document.title = t('title.format', { page: pageTitle, product: brand.name });
    let iconLink = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!iconLink) {
      iconLink = document.createElement('link');
      iconLink.rel = 'icon';
      iconLink.type = 'image/svg+xml';
      document.head.appendChild(iconLink);
    }
    if (!iconLink.getAttribute('href')) {
      iconLink.href = brand.faviconDataUri;
    }
  }, [location.pathname, t, brand.name, brand.faviconDataUri]);

  useEffect(() => {
    document.documentElement.style.colorScheme = resolved;
    document.documentElement.dataset.theme = resolved;
  }, [resolved]);

  useEffect(() => {
    document.documentElement.dataset.density = uiDensity;
  }, [uiDensity]);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = (e: MediaQueryListEvent) => {
      dispatch(setSystemTheme(e.matches ? 'light' : 'dark'));
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [dispatch]);

  useEffect(() => {
    dispatch(setRoute(routeFromHash(location.pathname)));
    if (typeof window.scrollTo === 'function' && typeof navigator !== 'undefined' && !/jsdom/i.test(navigator.userAgent)) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [dispatch, location.pathname]);

  useEffect(() => {
    if ((isKioskMode && !token) || (!token && dataMode !== 'demo')) {
      dispatch(resetSummary());
      return;
    }
    const promise = dispatch(fetchSummary());
    return () => {
      promise.abort();
    };
  }, [dispatch, activeTenantId, dataMode, token, isKioskMode]);

  useEffect(() => {
    if (isKioskMode && !token) {
      return;
    }
    const promise = dispatch(fetchSavedViews());
    return () => {
      promise.abort();
    };
  }, [dispatch, activeTenantId, dataMode, token, isKioskMode]);

  useEffect(() => {
    setApiTenantId(activeTenantId);
  }, [activeTenantId]);

  useEffect(() => {
    if (isKioskMode || (!token && dataMode !== 'demo')) {
      return;
    }
    void dispatch(fetchNotifications({ token, dataMode }));
  }, [dispatch, activeTenantId, dataMode, token, isKioskMode]);

  useEffect(() => {
    if (isKioskMode || dataMode === 'demo' || !token) {
      return;
    }
    let cancelled = false;
    void apiFetch<
      Array<{ id?: string; name?: string; tier?: string }> | { workspaces?: Array<{ id?: string; name?: string; tier?: string }> }
    >('/api/v1/workspaces', token)
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res) ? res : Array.isArray(res?.workspaces) ? res.workspaces : [];
        const normalized = list
          .filter((w) => typeof w?.id === 'string' && w.id.trim() && typeof w?.name === 'string' && w.name.trim())
          .map((w) => ({
            id: w.id!.trim(),
            name: w.name!.trim(),
            tier: typeof w.tier === 'string' && w.tier.trim() ? w.tier.trim() : 'Enterprise',
          }));
        if (normalized.length > 0) {
          dispatch(setTenants(normalized));
        }
      })
      .catch(() => {
        // Keep default tenants when /api/v1/workspaces is unavailable
      });
    return () => {
      cancelled = true;
    };
  }, [dispatch, token, dataMode, isKioskMode]);

  useEffect(() => {
    setRecentCommands(loadRecentCommands(activeTenantId));
  }, [activeTenantId]);

  useEffect(() => {
    if (!commandPaletteOpen || !token || dataMode !== 'live') {
      if (!token || dataMode !== 'live') {
        setPaletteEntities([]);
      }
      return;
    }
    const controller = new AbortController();
    void (async () => {
      const [hostsRes, incidentsRes, rulesRes] = await Promise.allSettled([
        apiFetch<{ hosts?: Array<{ host_id?: string; hostname?: string; status?: string; os?: string }> } | Array<{ host_id?: string; hostname?: string; status?: string; os?: string }>>(
          '/api/v1/hosts?limit=25',
          token,
          { method: 'GET', signal: controller.signal },
        ),
        apiFetch<{ incidents?: Array<{ id?: string; title?: string; service?: string; severity?: string; status?: string }> } | Array<{ id?: string; title?: string; service?: string; severity?: string; status?: string }>>(
          '/api/v1/incidents?limit=25',
          token,
          { method: 'GET', signal: controller.signal },
        ),
        apiFetch<{ rules?: Array<{ id?: string; name?: string; metric_name?: string; severity?: string }> } | Array<{ id?: string; name?: string; metric_name?: string; severity?: string }>>(
          '/api/v1/alerts/rules?limit=25',
          token,
          { method: 'GET', signal: controller.signal },
        ),
      ]);

      if (controller.signal.aborted) {
        return;
      }

      const nextEntities: CommandItem[] = [];

      if (hostsRes.status === 'fulfilled') {
        const rawHosts = Array.isArray(hostsRes.value)
          ? hostsRes.value
          : Array.isArray(hostsRes.value.hosts)
            ? hostsRes.value.hosts
            : [];
        for (const host of rawHosts.slice(0, 25)) {
          const hostId = host.host_id;
          if (!hostId) {
            continue;
          }
          const label = host.hostname || hostId;
          const subtitle = [host.status, host.os].filter(Boolean).join(' · ') || hostId;
          nextEntities.push({
            id: `host:${hostId}`,
            label,
            subtitle,
            group: 'Servers & Devices',
            icon: 'hosts',
            keywords: [hostId, host.hostname ?? '', host.os ?? '', host.status ?? ''].filter(Boolean),
          });
        }
      }

      if (incidentsRes.status === 'fulfilled') {
        const rawIncidents = Array.isArray(incidentsRes.value)
          ? incidentsRes.value
          : Array.isArray(incidentsRes.value.incidents)
            ? incidentsRes.value.incidents
            : [];
        for (const incident of rawIncidents.slice(0, 25)) {
          const incId = incident.id;
          if (!incId) {
            continue;
          }
          const label = incident.title || incId;
          const subtitle = [incident.severity, incident.status, incident.service]
            .filter(Boolean)
            .join(' · ');
          nextEntities.push({
            id: `problem:${incId}`,
            label,
            subtitle: subtitle || undefined,
            group: 'Problems',
            icon: 'incidents',
            keywords: [
              incId,
              incident.title ?? '',
              incident.service ?? '',
              incident.severity ?? '',
              incident.status ?? '',
            ].filter(Boolean),
          });
        }
      }

      if (rulesRes.status === 'fulfilled') {
        const rawRules = Array.isArray(rulesRes.value)
          ? rulesRes.value
          : Array.isArray(rulesRes.value.rules)
            ? rulesRes.value.rules
            : [];
        for (const rule of rawRules.slice(0, 25)) {
          const ruleId = rule.id;
          if (!ruleId) {
            continue;
          }
          const label = rule.name || ruleId;
          const subtitle = [rule.severity, rule.metric_name].filter(Boolean).join(' · ');
          nextEntities.push({
            id: `rule:${ruleId}`,
            label,
            subtitle: subtitle || undefined,
            group: 'Alert Rules',
            icon: 'alerts',
            keywords: [
              ruleId,
              rule.name ?? '',
              rule.metric_name ?? '',
              rule.severity ?? '',
            ].filter(Boolean),
          });
        }
      }

      setPaletteEntities(nextEntities);
    })();

    return () => {
      controller.abort();
    };
  }, [commandPaletteOpen, token, dataMode]);

  useEffect(() => {
    if (isKioskMode) {
      return;
    }
    const clearPendingG = () => {
      pendingGRef.current = false;
      if (gChordTimerRef.current !== null) {
        window.clearTimeout(gChordTimerRef.current);
        gChordTimerRef.current = null;
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        clearPendingG();
        dispatch(setCommandPaletteOpen(!commandPaletteOpen));
        return;
      }
      if (wallboardActive && event.key === 'Escape') {
        event.preventDefault();
        clearPendingG();
        dispatch(setWallboardActive(false));
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey || isEditableTarget(event.target)) {
        return;
      }
      if (commandPaletteOpen || signInModalOpen) {
        return;
      }
      const key = event.key;
      const lower = key.toLowerCase();
      if (pendingGRef.current) {
        clearPendingG();
        const targetRoute = G_CHORD_ROUTES[lower] ?? (key === '?' ? '/help' : undefined);
        if (targetRoute) {
          event.preventDefault();
          navigate(targetRoute);
          return;
        }
      }
      if (key === '?') {
        event.preventDefault();
        setShortcutsModalOpen((prev) => !prev);
        return;
      }
      if (lower === 'g' && !shortcutsModalOpen) {
        pendingGRef.current = true;
        if (gChordTimerRef.current !== null) {
          window.clearTimeout(gChordTimerRef.current);
        }
        gChordTimerRef.current = window.setTimeout(() => {
          pendingGRef.current = false;
          gChordTimerRef.current = null;
        }, 800);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      clearPendingG();
    };
  }, [dispatch, commandPaletteOpen, signInModalOpen, shortcutsModalOpen, wallboardActive, isKioskMode, navigate]);

  const advanceWallboardRoute = () => {
    const idx = wallboardRoutes.indexOf(location.pathname as WallboardRoute);
    const nextPath = wallboardRoutes[(idx + 1) % wallboardRoutes.length];
    navigate(nextPath);
  };

  useEffect(() => {
    if (!token || isAuthStandaloneRoute || isKioskMode) {
      return;
    }
    const onActivity = () => {
      const now = Date.now();
      if (!idleWarningOpen && now - lastTouchRef.current >= ACTIVITY_THROTTLE_MS) {
        lastTouchRef.current = now;
        dispatch(touchSessionActivity());
      }
    };
    window.addEventListener('pointerdown', onActivity, { passive: true });
    window.addEventListener('keydown', onActivity, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onActivity);
      window.removeEventListener('keydown', onActivity);
    };
  }, [dispatch, token, isAuthStandaloneRoute, isKioskMode, idleWarningOpen]);

  useEffect(() => {
    if (!token || isAuthStandaloneRoute || isKioskMode) {
      setIdleWarningOpen(false);
      return;
    }
    const timerId = window.setInterval(() => {
      const elapsed = Date.now() - lastActivityAt;
      if (elapsed >= IDLE_TIMEOUT_MS) {
        setIdleWarningOpen(false);
        dispatch(expireSession(t('login.errors.expiredSession.message')));
        navigate('/login');
      } else if (elapsed >= IDLE_WARNING_MS) {
        setIdleWarningOpen(true);
        setIdleRemainingSec(Math.max(1, Math.ceil((IDLE_TIMEOUT_MS - elapsed) / 1000)));
      } else if (idleWarningOpen) {
        setIdleWarningOpen(false);
      }
    }, 1000);
    return () => window.clearInterval(timerId);
  }, [dispatch, token, isAuthStandaloneRoute, isKioskMode, lastActivityAt, idleWarningOpen, navigate, t]);

  useEffect(() => {
    if (!wallboardActive || wallboardPaused || isAuthStandaloneRoute || isKioskMode) {
      return;
    }
    const timerId = window.setInterval(() => {
      const idx = wallboardRoutes.indexOf(location.pathname as WallboardRoute);
      const nextPath = wallboardRoutes[(idx + 1) % wallboardRoutes.length];
      navigate(nextPath);
    }, wallboardIntervalSec * 1000);
    return () => window.clearInterval(timerId);
  }, [
    wallboardActive,
    wallboardPaused,
    wallboardIntervalSec,
    wallboardRoutes,
    isAuthStandaloneRoute,
    isKioskMode,
    location.pathname,
    navigate,
  ]);

  const tenantMenuItems: PopoverMenuItem[] = useMemo(
    () =>
      tenants.map((tenant) => ({
        id: tenant.id,
        label: tenant.name,
        description: `${tenant.tier}${tenant.id === activeTenantId ? ' · Active' : ''}`,
      })),
    [tenants, activeTenantId],
  );

  const timezoneOptions = useMemo(() => getTimezoneOptions(), []);

  const authMenuItems: PopoverMenuItem[] = useMemo(() => {
    const items: PopoverMenuItem[] = [
      {
        id: 'profile',
        label: 'Profile',
      },
      {
        id: 'preferences',
        label: t('profile.preferences'),
      },
      {
        id: 'toggle-theme',
        label: resolved === 'dark' ? t('header.switchToLight') : t('header.switchToDark'),
      },
      {
        id: 'toggle-density',
        label:
          uiDensity === 'compact'
            ? 'Density: Compact (switch to Comfortable)'
            : 'Density: Comfortable (switch to Compact)',
      },
      {
        id: 'language',
        label: `${t('profile.languageLabel')}: ${language === 'en' ? 'English (en)' : 'Español (es)'}`,
      },
      {
        id: 'timezone',
        label: `${t('profile.timezoneLabel')}: ${timezone}`,
      },
      {
        id: 'toggle-high-contrast',
        label: `High Contrast: ${highContrast ? 'On' : 'Off'}`,
      },
      {
        id: 'toggle-reduced-motion',
        label: `Reduced Motion: ${reducedMotion === 'reduce' ? 'Reduce' : 'System'}`,
      },
      {
        id: 'toggle-color-blind',
        label: `Color-Blind Mode: ${colorBlindMode === 'high-differentiation' ? 'High Differentiation' : 'Standard'}`,
      },
      {
        id: 'toggle-direction',
        label: `Direction: ${directionOverride.toUpperCase()}`,
      },
    ];
    if (effectiveRole === 'admin') {
      items.push(
        {
          id: 'personal-api-tokens',
          label: t('profile.personalApiTokens'),
        },
        {
          id: 'settings',
          label: 'Settings',
        },
      );
    }
    if (token) {
      items.push({
        id: 'sign-out',
        label: t('header.signOut'),
        danger: true,
      });
    } else {
      items.push({
        id: 'open-login-page',
        label: t('header.signIn'),
      });
    }
    return items;
  }, [token, resolved, uiDensity, effectiveRole, language, timezone, t]);

  const commandItems: CommandItem[] = useMemo(() => {
    const canManageActions = effectiveRole === 'operator' || effectiveRole === 'admin';
    const allowedNavPaths = new Set(visibleNavItems.map((item) => item.path));
    allowedNavPaths.add('/help');
    const recentItems: CommandItem[] = recentCommands
      .filter((entry) => {
        if (entry.id.startsWith('nav:')) {
          return allowedNavPaths.has(entry.id.slice(4));
        }
        if (entry.id === 'action:add-server' || entry.id === 'action:create-alert-rule') {
          return canManageActions;
        }
        return true;
      })
      .map((entry) => ({
        id: `recent:${entry.id}`,
        label: entry.label,
        subtitle: entry.subtitle,
        group: 'Recent',
        icon: entry.icon,
        shortcut: entry.shortcut,
        keywords: [entry.label, entry.subtitle ?? ''].filter(Boolean),
      }));

    const navItems: CommandItem[] = visibleNavItems.map((item) => {
      const sectionDef = NAV_SECTIONS.find((s) => s.id === item.section);
      return {
        id: `nav:${item.path}`,
        label: t(item.labelKey),
        group: sectionDef?.labelKey ? t(sectionDef.labelKey) : t('nav.home'),
        icon: item.icon,
        shortcut: NAV_SHORTCUTS[item.path],
        keywords: item.keywords,
      };
    });

    const quickActions: CommandItem[] = [
      ...(canManageActions
        ? [
            {
              id: 'action:create-alert-rule',
              label: 'Create alert rule',
              group: 'Quick actions',
              icon: 'alerts' as IconName,
              keywords: ['alert', 'rule', 'create', 'threshold'],
            },
            {
              id: 'action:add-server',
              label: 'Add server',
              group: 'Quick actions',
              icon: 'hosts' as IconName,
              keywords: ['server', 'host', 'agent', 'install', 'integrations'],
            },
          ]
        : []),
      {
        id: 'action:keyboard-shortcuts',
        label: 'Keyboard shortcuts',
        group: 'Quick actions',
        icon: 'help',
        shortcut: '?',
        keywords: ['keyboard', 'shortcuts', 'hotkeys', 'chords'],
      },
      {
        id: 'action:system-status',
        label: 'System status',
        group: 'Quick actions',
        icon: 'shield',
        keywords: ['system', 'status', 'health', 'diagnostics'],
      },
    ];

    return [
      ...recentItems,
      ...navItems,
      {
        id: 'nav:/help',
        label: t('nav.help'),
        group: t('nav.help'),
        icon: 'help',
        shortcut: 'g ?',
        keywords: ['help', 'glossary', 'scope', 'guides'],
      },
      ...paletteEntities,
      ...quickActions,
      {
        id: 'action:toggle-theme',
        label: resolved === 'dark' ? t('header.switchToLight') : t('header.switchToDark'),
        group: 'Actions',
        icon: resolved === 'dark' ? 'sun' : 'moon',
        keywords: ['theme', 'dark', 'light', 'appearance'],
      },
      {
        id: 'action:auth-modal',
        label: 'Open Workspace Authentication Modal',
        group: 'Actions',
        icon: 'key',
        keywords: ['auth', 'token', 'sso', 'saml', 'oidc'],
      },
      {
        id: 'action:login-page',
        label: 'Open Enterprise Login Page (#/login)',
        group: 'Actions',
        icon: 'shield',
        keywords: ['login', 'sign in', 'portal'],
      },
      {
        id: 'action:toggle-wallboard',
        label: wallboardActive ? 'Exit Wallboard' : 'Launch Wallboard',
        group: 'Actions',
        icon: 'metrics',
        keywords: ['wallboard', 'noc', 'kiosk', 'rotate'],
      },
    ];
  }, [recentCommands, visibleNavItems, effectiveRole, paletteEntities, resolved, wallboardActive, t]);

  const handleCommandSelect = (item: CommandItem) => {
    const rawId = item.id.startsWith('recent:') ? item.id.slice(7) : item.id;
    if (!isAllowedCommandId(rawId)) {
      return;
    }

    const nextRecent: RecentCommandEntry[] = [
      {
        id: rawId,
        label: item.label,
        subtitle: item.subtitle,
        icon: item.icon,
        shortcut: item.shortcut,
      },
      ...recentCommands.filter((entry) => entry.id !== rawId),
    ].slice(0, MAX_RECENT_COMMANDS);
    setRecentCommands(nextRecent);
    saveRecentCommands(activeTenantId, nextRecent);

    if (rawId.startsWith('nav:')) {
      navigate(rawId.slice(4));
      return;
    }
    if (rawId.startsWith('host:')) {
      navigate(`/servers/${encodeURIComponent(rawId.slice(5))}`);
      return;
    }
    if (rawId.startsWith('problem:')) {
      navigate(`/problems/${encodeURIComponent(rawId.slice(8))}`);
      return;
    }
    if (rawId.startsWith('rule:')) {
      navigate('/alert-rules');
      return;
    }
    if (rawId === 'action:create-alert-rule') {
      navigate('/alert-rules');
      return;
    }
    if (rawId === 'action:add-server') {
      navigate('/integrations');
      return;
    }
    if (rawId === 'action:keyboard-shortcuts') {
      setShortcutsModalOpen(true);
      return;
    }
    if (rawId === 'action:system-status') {
      navigate('/help/status');
      return;
    }
    if (rawId === 'action:toggle-theme') {
      dispatch(setThemeMode(resolved === 'dark' ? 'light' : 'dark'));
      return;
    }
    if (rawId === 'action:auth-modal') {
      dispatch(setSignInModalOpen(true));
      return;
    }
    if (rawId === 'action:login-page') {
      navigate('/login');
      return;
    }
    if (rawId === 'action:toggle-wallboard') {
      const nextActive = !wallboardActive;
      dispatch(toggleWallboardActive());
      if (
        nextActive &&
        !wallboardRoutes.includes(location.pathname as WallboardRoute)
      ) {
        navigate(wallboardRoutes[0]);
      }
    }
  };

  const renderNavSections = (collapsed: boolean, onNavigate?: () => void) => (
    <nav aria-label="Primary sections" {...stylex.props(shellStyles.railNav)}>
      {NAV_SECTIONS.map((section) => {
        const sectionItems = visibleNavItems.filter((item) => item.section === section.id);
        if (sectionItems.length === 0) {
          return null;
        }
        return (
          <div key={section.id} {...stylex.props(shellStyles.railSection)}>
            {!collapsed && section.labelKey ? (
              <p {...stylex.props(shellStyles.railSectionLabel)}>{t(section.labelKey)}</p>
            ) : null}
            {sectionItems.map((item) => {
              const label = t(item.labelKey);
              const badgeCount =
                item.id === 'incidents' ? openCount : item.id === 'alerts' ? firingCount : 0;
              return (
                <NavLink
                  key={item.id}
                  to={item.path}
                  title={label}
                  aria-label={collapsed ? label : undefined}
                  onClick={onNavigate}
                  {...({
                    className: ({ isActive }: { isActive: boolean }) =>
                      stylex.props(
                        shellStyles.navItem,
                        collapsed && shellStyles.navItemCollapsed,
                        (isActive ||
                          (item.id === 'dashboards' &&
                            location.pathname.startsWith('/reports'))) &&
                          shellStyles.navItemActive,
                      ).className,
                  })}
                >
                  <span {...stylex.props(shellStyles.navItemLeft)}>
                    <Icon name={item.icon} size={16} />
                    {!collapsed ? (
                      <span {...stylex.props(shellStyles.navItemLabel)}>{label}</span>
                    ) : null}
                  </span>
                  {!collapsed && badgeCount > 0 ? (
                    <span
                      data-testid={`nav-badge-${item.id}`}
                      aria-label={`${badgeCount}`}
                      {...stylex.props(shellStyles.navBadge)}
                    >
                      {badgeCount}
                    </span>
                  ) : null}
                </NavLink>
              );
            })}
          </div>
        );
      })}
    </nav>
  );

  const renderPinnedViewsNav = (collapsed: boolean, onNavigate?: () => void) => {
    if (collapsed || pinnedNavViews.length === 0) {
      return null;
    }
    return (
      <nav
        aria-label={t('savedViews.pinnedViews')}
        data-testid="pinned-views-nav"
        {...stylex.props(shellStyles.pinnedNav)}
      >
        <div {...stylex.props(shellStyles.railSection)}>
          <p {...stylex.props(shellStyles.railSectionLabel)}>
            {t('savedViews.pinnedViews')}
          </p>
          {pinnedNavViews.map((view) => {
            const targetUrl = buildSavedViewUrl(view);
            const scopeLabel = t(SAVED_VIEW_SCOPE_KEYS[view.scope]);
            return (
              <NavLink
                key={view.id}
                to={targetUrl}
                title={`${view.name} (${scopeLabel})`}
                onClick={onNavigate}
                {...({
                  className: ({ isActive }: { isActive: boolean }) =>
                    stylex.props(
                      shellStyles.navItem,
                      isActive && shellStyles.navItemActive,
                    ).className,
                })}
              >
                <span {...stylex.props(shellStyles.navItemLeft)}>
                  <span {...stylex.props(shellStyles.navItemLabel)}>{view.name}</span>
                </span>
                <span {...stylex.props(shellStyles.pinnedScopeTag)}>{scopeLabel}</span>
              </NavLink>
            );
          })}
        </div>
      </nav>
    );
  };

  return (
    <QueryClientProvider client={queryClient}>
      <div
        data-testid="app-shell"
        data-kiosk={isKioskMode ? 'true' : 'false'}
        data-theme={resolved}
        data-density={uiDensity}
        data-contrast={highContrast ? 'high' : 'standard'}
        data-reduced-motion={reducedMotion === 'reduce' ? 'true' : 'false'}
        data-color-blind={colorBlindMode}
        dir={resolvedDir}
        style={{ '--hb-brand-accent': brand.accent } as CSSProperties}
        {...stylex.props(
          highContrast
            ? resolved === 'dark'
              ? highContrastDarkTheme
              : highContrastLightTheme
            : resolved === 'dark'
              ? darkTheme
              : lightTheme,
          shellStyles.root,
        )}
      >
      <a href="#main-content" {...stylex.props(shellStyles.skipLink)}>
        Skip to main content
      </a>
      <div className="hb-ambient-bg" aria-hidden="true">
        <div className="hb-ambient-orb hb-ambient-orb-1" />
        <div className="hb-ambient-orb hb-ambient-orb-2" />
        <div className="hb-ambient-orb hb-ambient-orb-3" />
      </div>
      {isKioskMode ? (
        <main id="main-content" tabIndex={-1} data-testid="kiosk-main" {...stylex.props(shellStyles.wallboardMain)}>
          <AppRouter />
        </main>
      ) : isAuthStandaloneRoute ? (
        <main id="main-content" tabIndex={-1} {...stylex.props(shellStyles.loginMain)}>
          <AppRouter />
        </main>
      ) : wallboardActive ? (
        <main id="main-content" tabIndex={-1} {...stylex.props(shellStyles.wallboardMain)}>
          <AppRouter />
          <div
            data-testid="wallboard-hud"
            role="region"
            aria-label="NOC Wallboard controls"
            {...stylex.props(shellStyles.wallboardHud)}
          >
            <span {...stylex.props(shellStyles.wallboardHudBadge)}>
              {WALLBOARD_ROUTE_LABEL_KEYS[location.pathname as WallboardRoute]
                ? t(WALLBOARD_ROUTE_LABEL_KEYS[location.pathname as WallboardRoute])
                : t('common.wallboard')}
            </span>
            <span aria-hidden="true" {...stylex.props(shellStyles.wallboardHudDivider)} />
            <div
              role="group"
              aria-label="Rotating views"
              {...stylex.props(shellStyles.wallboardHudGroup)}
            >
              <span {...stylex.props(shellStyles.wallboardHudLabel)}>Views:</span>
              {WALLBOARD_ROUTE_OPTIONS.map((route) => {
                const selected = wallboardRoutes.includes(route);
                return (
                  <button
                    key={route}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => dispatch(toggleWallboardRoute(route))}
                    {...stylex.props(
                      shellStyles.wallboardHudBtn,
                      selected && shellStyles.wallboardHudBtnActive,
                    )}
                  >
                    {t(WALLBOARD_ROUTE_LABEL_KEYS[route])}
                  </button>
                );
              })}
            </div>
            <span aria-hidden="true" {...stylex.props(shellStyles.wallboardHudDivider)} />
            <button
              type="button"
              onClick={() => dispatch(setWallboardPaused(!wallboardPaused))}
              {...stylex.props(shellStyles.wallboardHudBtn)}
            >
              {wallboardPaused ? 'Resume' : 'Pause'}
            </button>
            <div
              role="group"
              aria-label="Rotation interval"
              {...stylex.props(shellStyles.wallboardHudGroup)}
            >
              {WALLBOARD_INTERVALS.map((sec) => (
                <button
                  key={sec}
                  type="button"
                  aria-pressed={wallboardIntervalSec === sec}
                  onClick={() => dispatch(setWallboardIntervalSec(sec))}
                  {...stylex.props(
                    shellStyles.wallboardHudBtn,
                    wallboardIntervalSec === sec && shellStyles.wallboardHudBtnActive,
                  )}
                >
                  {sec}s
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={advanceWallboardRoute}
              {...stylex.props(shellStyles.wallboardHudBtn)}
            >
              Next
            </button>
            <button
              type="button"
              onClick={() => dispatch(setWallboardActive(false))}
              {...stylex.props(shellStyles.wallboardHudBtn)}
            >
              Exit Wallboard (Esc)
            </button>
          </div>
        </main>
      ) : (
        <div {...stylex.props(shellStyles.workspaceBody)}>
          <aside
            aria-label="Workspace navigation rail"
            data-collapsed={railCollapsed ? 'true' : 'false'}
            {...stylex.props(shellStyles.rail, railCollapsed && shellStyles.railCollapsed)}
          >
            <div {...stylex.props(shellStyles.railTop)}>
              <div {...stylex.props(shellStyles.railBrandRow)}>
                <NavLink to="/home" {...stylex.props(shellStyles.railBrandLink)}>
                  <BrandLogo name={brand.name} logoDataUri={brand.logoDataUri} size={26} />
                  {!railCollapsed ? (
                    <span {...stylex.props(shellStyles.railBrandText)}>{brand.name}</span>
                  ) : null}
                </NavLink>
              </div>

              {renderNavSections(railCollapsed)}
              {renderPinnedViewsNav(railCollapsed)}
            </div>

            <div {...stylex.props(shellStyles.railBottom)}>
              <NavLink
                to="/help"
                title={t('nav.help')}
                aria-label={railCollapsed ? t('nav.help') : undefined}
                {...({
                  className: ({ isActive }: { isActive: boolean }) =>
                    stylex.props(
                      shellStyles.navItem,
                      railCollapsed && shellStyles.navItemCollapsed,
                      isActive && shellStyles.navItemActive,
                    ).className,
                })}
              >
                <span {...stylex.props(shellStyles.navItemLeft)}>
                  <Icon name="help" size={16} />
                  {!railCollapsed ? (
                    <span {...stylex.props(shellStyles.navItemLabel)}>{t('nav.help')}</span>
                  ) : null}
                </span>
              </NavLink>

              {!railCollapsed ? (
                <>
                  <div {...stylex.props(shellStyles.railCard)}>
                    <div {...stylex.props(shellStyles.railTenantMeta)}>
                      <span>Workspace</span>
                      <span>{activeTenant?.tier ?? 'Enterprise'}</span>
                    </div>
                    <strong>{activeTenant?.name ?? activeTenantId}</strong>
                  </div>

                  <button
                    type="button"
                    onClick={() => dispatch(setSignInModalOpen(true))}
                    {...stylex.props(shellStyles.railUserBtn)}
                  >
                    <span {...stylex.props(shellStyles.avatar)}>{userInitials(userLabel)}</span>
                    <span {...stylex.props(shellStyles.userTextWrap)}>
                      <span {...stylex.props(shellStyles.userName)}>
                        {token ? `Signed in as ${userLabel}` : userLabel}
                      </span>
                      <span {...stylex.props(shellStyles.userSub)}>
                        {token
                          ? tenants.length > 1
                            ? 'Sign out / Switch workspace'
                            : 'Sign out'
                          : 'Signed out · Sign in'}
                      </span>
                    </span>
                  </button>
                </>
              ) : null}

              <button
                type="button"
                aria-expanded={!railCollapsed}
                aria-label={railCollapsed ? 'Expand navigation rail' : undefined}
                title={railCollapsed ? 'Expand navigation rail' : 'Collapse Sidebar'}
                onClick={() => dispatch(toggleRailCollapsed())}
                {...stylex.props(shellStyles.collapseBtn)}
              >
                <Icon name={railCollapsed ? 'chevronRight' : 'chevronLeft'} size={16} />
                {!railCollapsed ? <span>Collapse Sidebar</span> : null}
              </button>
            </div>
          </aside>

          <div {...stylex.props(shellStyles.contentColumn)}>
            <header {...stylex.props(shellStyles.header)}>
              <div {...stylex.props(shellStyles.headerLeft)}>
                <button
                  type="button"
                  aria-label="Open navigation menu"
                  title="Open navigation menu"
                  onClick={() => setMobileNavOpen(true)}
                  {...stylex.props(shellStyles.mobileMenuBtn)}
                >
                  <Icon name="menu" size={18} />
                </button>

                <div {...stylex.props(shellStyles.brandWrap)}>
                  <NavLink to="/home" {...stylex.props(shellStyles.brandLink)}>
                    <BrandLogo name={brand.name} logoDataUri={brand.logoDataUri} size={22} />
                    <h1 {...stylex.props(shellStyles.brandTitle)}>{brand.name}</h1>
                  </NavLink>
                </div>

                {tenants.length > 1 ? (
                  <PopoverMenu
                    triggerAriaLabel={`${activeTenant?.name ?? activeTenantId} — ${t('header.workspaceSwitcherLabel')}`}
                    triggerLabel={
                      <span {...stylex.props(shellStyles.popoverTriggerContent)}>
                        <Icon name="tenant" size={14} />
                        <span {...stylex.props(shellStyles.tenantLabelText)}>
                          {activeTenant?.name ?? activeTenantId}
                        </span>
                      </span>
                    }
                    items={tenantMenuItems}
                    onSelect={(item) => {
                      setApiTenantId(item.id);
                      dispatch(setActiveTenantId(item.id));
                      dispatch(resetNotifications());
                      dispatch(resetSummary());
                    }}
                  />
                ) : null}
              </div>

              <div {...stylex.props(shellStyles.controls)}>
                <button
                  type="button"
                  onClick={() => dispatch(setCommandPaletteOpen(true))}
                  {...stylex.props(shellStyles.cmdTrigger)}
                >
                  <Icon name="search" size={14} />
                  <span {...stylex.props(shellStyles.hideOnMobile)}>{t('header.searchLabel')}</span>
                  <span {...stylex.props(shellStyles.kbdBadge)}>Ctrl+K</span>
                </button>

                <div style={{ position: 'relative' }}>
                  <button
                    type="button"
                    aria-label={t('header.notificationsLabel')}
                    title={t('header.notificationsLabel')}
                    aria-expanded={notifOpen}
                    onClick={() => setNotifOpen((prev) => !prev)}
                    {...stylex.props(shellStyles.headerIconBtn)}
                    style={{ position: 'relative' }}
                  >
                    <Icon name="bell" size={16} />
                    {unreadNotificationCount > 0 ? (
                      <span
                        data-testid="notifications-unread-badge"
                        style={{
                          position: 'absolute',
                          top: 2,
                          right: 2,
                          minWidth: 16,
                          height: 16,
                          borderRadius: 999,
                          backgroundColor: '#EF4444',
                          color: '#FFFFFF',
                          fontSize: 10,
                          fontWeight: 700,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          padding: '0 4px',
                          lineHeight: 1,
                        }}
                      >
                        {unreadNotificationCount > 99 ? '99+' : unreadNotificationCount}
                      </span>
                    ) : null}
                  </button>
                  {notifOpen ? (
                    <div
                      role="dialog"
                      aria-label={t('header.notificationsLabel')}
                      style={{
                        position: 'absolute',
                        right: 0,
                        top: 'calc(100% + 6px)',
                        width: 340,
                        maxHeight: 420,
                        overflowY: 'auto',
                        backgroundColor: 'var(--hb-surface-1, #111827)',
                        border: '1px solid var(--hb-border, #374151)',
                        borderRadius: 8,
                        boxShadow: '0 10px 25px rgba(0, 0, 0, 0.35)',
                        padding: 12,
                        zIndex: 60,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <strong style={{ fontSize: 13 }}>{t('header.notificationsTitle')}</strong>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                          {unreadNotificationCount > 0 ? (
                            <button
                              type="button"
                              onClick={() => dispatch(markAllNotificationsRead({ token, dataMode }))}
                              style={{ fontSize: 11, background: 'none', border: 'none', color: '#14B8A6', cursor: 'pointer' }}
                            >
                              {t('header.notificationsMarkAllRead')}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => {
                              setNotifOpen(false);
                              dispatch(setPreferencesModalOpen(true));
                            }}
                            style={{ fontSize: 11, background: 'none', border: 'none', color: 'inherit', opacity: 0.8, cursor: 'pointer' }}
                          >
                            {t('header.notificationsSettings')}
                          </button>
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                        {(['all', 'problem', 'assignment', 'mention', 'system'] as NotificationCategory[]).map((cat) => (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => dispatch(setNotificationCategoryFilter(cat))}
                            style={{
                              fontSize: 11,
                              padding: '2px 8px',
                              borderRadius: 999,
                              border: '1px solid var(--hb-border, #374151)',
                              backgroundColor:
                                notificationsState.categoryFilter === cat ? '#14B8A6' : 'transparent',
                              color: notificationsState.categoryFilter === cat ? '#042F2E' : 'inherit',
                              cursor: 'pointer',
                            }}
                          >
                            {t(`header.notificationsCategory.${cat}`)}
                          </button>
                        ))}
                      </div>
                      {filteredNotifications.length === 0 ? (
                        <div style={{ fontSize: 12, opacity: 0.75, padding: '12px 4px', textAlign: 'center' }}>
                          {t('header.notificationsEmpty')}
                        </div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {filteredNotifications.map((item) => (
                            <div
                              key={item.id}
                              style={{
                                padding: 8,
                                borderRadius: 6,
                                border: '1px solid var(--hb-border, #374151)',
                                backgroundColor: item.read ? 'transparent' : 'rgba(20, 184, 166, 0.08)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 4,
                              }}
                            >
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (!item.read) {
                                      void dispatch(markNotificationRead({ id: item.id, token, dataMode }));
                                    }
                                    if (item.route) {
                                      setNotifOpen(false);
                                      navigate(item.route);
                                    }
                                  }}
                                  style={{
                                    background: 'none',
                                    border: 'none',
                                    padding: 0,
                                    textAlign: 'left',
                                    color: 'inherit',
                                    fontWeight: item.read ? 400 : 600,
                                    fontSize: 12,
                                    cursor: 'pointer',
                                  }}
                                >
                                  {item.title}
                                </button>
                                {!item.read ? (
                                  <button
                                    type="button"
                                    aria-label={t('header.notificationsMarkRead')}
                                    onClick={() => dispatch(markNotificationRead({ id: item.id, token, dataMode }))}
                                    style={{
                                      fontSize: 10,
                                      background: 'none',
                                      border: 'none',
                                      color: '#14B8A6',
                                      cursor: 'pointer',
                                      flexShrink: 0,
                                    }}
                                  >
                                    {t('header.notificationsMarkRead')}
                                  </button>
                                ) : null}
                              </div>
                              {item.message ? (
                                <span style={{ fontSize: 11, opacity: 0.75 }}>{item.message}</span>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>

                <NavLink
                  to="/help"
                  aria-label={t('header.helpLabel')}
                  title={t('header.helpLabel')}
                  {...stylex.props(shellStyles.headerIconBtn)}
                >
                  <Icon name="help" size={16} />
                </NavLink>

                <PopoverMenu
                  align="right"
                  triggerAriaLabel={`${userLabel}${token && role ? ` ${role}` : !token ? ' Signed out' : ''} — Workspace authentication menu`}
                  triggerLabel={
                    <span {...stylex.props(shellStyles.popoverTriggerContent)}>
                      <Icon name="user" size={14} />
                      <span>{userLabel}</span>
                      {' '}
                      {token && role ? (
                        <span {...stylex.props(shellStyles.userMenuRole)}>{role}</span>
                      ) : !token ? (
                        <span {...stylex.props(shellStyles.userMenuRole)}>Signed out</span>
                      ) : null}
                    </span>
                  }
                  header={
                    <div {...stylex.props(shellStyles.userMenuHeader)}>
                      <span {...stylex.props(shellStyles.userMenuAvatar)}>
                        {userInitials(userLabel)}
                      </span>
                      <div {...stylex.props(shellStyles.userMenuMeta)}>
                        <span {...stylex.props(shellStyles.userMenuName)}>{userLabel}</span>
                        {email ? (
                          <span {...stylex.props(shellStyles.userMenuRole)}>{email}</span>
                        ) : null}
                        <span {...stylex.props(shellStyles.userMenuRole)}>
                          {token
                            ? authMethod === 'token'
                              ? `Signed in with API token · ${role}`
                              : `${authMethod.toUpperCase()} · ${role}`
                            : 'Signed out'}
                        </span>
                        <span {...stylex.props(shellStyles.userMenuRole)}>
                          {`${t('profile.workspaceLabel')}: ${activeTenant?.name ?? activeTenantId}`}
                        </span>
                      </div>
                    </div>
                  }
                  items={authMenuItems}
                  onSelect={(item) => {
                    if (item.id === 'profile') {
                      dispatch(setSignInModalOpen(true));
                    } else if (item.id === 'preferences') {
                      dispatch(setPreferencesModalOpen(true));
                    } else if (item.id === 'toggle-theme') {
                      dispatch(setThemeMode(resolved === 'dark' ? 'light' : 'dark'));
                    } else if (item.id === 'toggle-density') {
                      dispatch(setUiDensity(uiDensity === 'compact' ? 'comfortable' : 'compact'));
                    } else if (item.id === 'language') {
                      dispatch(setLanguage(language === 'en' ? 'es' : 'en'));
                    } else if (item.id === 'timezone') {
                      const currentIdx = timezoneOptions.indexOf(timezone);
                      const nextTz =
                        timezoneOptions[(currentIdx + 1) % timezoneOptions.length] ?? 'UTC';
                      dispatch(setTimezone(nextTz));
                    } else if (item.id === 'toggle-high-contrast') {
                      dispatch(toggleHighContrast());
                    } else if (item.id === 'toggle-reduced-motion') {
                      dispatch(setReducedMotion(reducedMotion === 'reduce' ? 'system' : 'reduce'));
                    } else if (item.id === 'toggle-color-blind') {
                      dispatch(
                        setColorBlindMode(
                          colorBlindMode === 'high-differentiation'
                            ? 'standard'
                            : 'high-differentiation',
                        ),
                      );
                    } else if (item.id === 'toggle-direction') {
                      const nextDir =
                        directionOverride === 'auto'
                          ? 'rtl'
                          : directionOverride === 'rtl'
                            ? 'ltr'
                            : 'auto';
                      dispatch(setDirectionOverride(nextDir));
                    } else if (item.id === 'personal-api-tokens') {
                      navigate('/admin/users');
                    } else if (item.id === 'settings') {
                      navigate('/admin/settings');
                    } else if (item.id === 'open-login-page') {
                      navigate('/login');
                    } else if (item.id === 'sign-out') {
                      dispatch(signOut());
                      navigate('/login', { replace: true });
                    }
                  }}
                />
              </div>
            </header>

            {dataMode === 'demo' ? (
              <div data-testid="demo-data-banner">
                <Banner
                  tone="demo"
                  actions={
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      <span data-testid="demo-scenario-step-label">
                        {t('onboarding.demoBanner.stepLabel', { step: scenarioStep + 1 })}
                      </span>
                      <button
                        type="button"
                        data-testid="demo-scenario-play-toggle"
                        onClick={() => dispatch(setScenarioPlaying(!scenarioPlaying))}
                        {...stylex.props(shellStyles.demoBannerBtn)}
                      >
                        {scenarioPlaying
                          ? t('onboarding.demoBanner.pause')
                          : t('onboarding.demoBanner.play')}
                      </button>
                      <button
                        type="button"
                        data-testid="demo-scenario-step-btn"
                        disabled={scenarioStep >= 5}
                        onClick={() => dispatch(stepScenario(undefined))}
                        {...stylex.props(shellStyles.demoBannerBtn)}
                      >
                        {t('onboarding.demoBanner.step')}
                      </button>
                      <button
                        type="button"
                        data-testid="demo-scenario-reset-btn"
                        onClick={() => dispatch(resetDemoWorkspace())}
                        {...stylex.props(shellStyles.demoBannerBtn)}
                      >
                        {t('onboarding.demoBanner.reset')}
                      </button>
                      <button
                        type="button"
                        data-testid="demo-presenter-toggle-btn"
                        aria-pressed={presenterMode}
                        onClick={() => dispatch(setPresenterMode(!presenterMode))}
                        {...stylex.props(shellStyles.demoBannerBtn)}
                      >
                        {t('onboarding.demoBanner.presenter')}
                      </button>
                      <button
                        type="button"
                        data-testid="demo-exit-btn"
                        onClick={() => dispatch(setDataMode('live'))}
                        {...stylex.props(shellStyles.demoBannerBtn)}
                      >
                        {t('onboarding.demoBanner.exitCta')}
                      </button>
                    </div>
                  }
                >
                  {t('onboarding.demoBanner.text')}
                </Banner>
              </div>
            ) : null}

            <main id="main-content" tabIndex={-1} {...stylex.props(shellStyles.main)}>
              <AppRouter />
            </main>
          </div>
        </div>
      )}

      {!isKioskMode ? (
        <>
          {mobileNavOpen ? (
            <Drawer
              open={true}
              onClose={() => setMobileNavOpen(false)}
              title={`${brand.name} Navigation`}
              description="Enterprise observability sections"
              side="left"
            >
              {renderNavSections(false, () => setMobileNavOpen(false))}
              {renderPinnedViewsNav(false, () => setMobileNavOpen(false))}
            </Drawer>
          ) : null}

          {commandPaletteOpen ? (
            <CommandPalette
              open={true}
              onClose={() => dispatch(setCommandPaletteOpen(false))}
              items={commandItems}
              onSelect={handleCommandSelect}
            />
          ) : null}

          {signInModalOpen ? (
            <Suspense fallback={null}>
              <SignInModal />
            </Suspense>
          ) : null}

          {reauthRequired ? (
            <IdleTimeoutModal open={true} mode="reauth" />
          ) : idleWarningOpen && token && !isAuthStandaloneRoute ? (
            <IdleTimeoutModal
              open={true}
              mode="idle"
              remainingSeconds={idleRemainingSec}
              onStaySignedIn={() => setIdleWarningOpen(false)}
              onSignOut={() => setIdleWarningOpen(false)}
            />
          ) : null}

          <InContextHelpDrawer />
          <GuidedTourOverlay />
          <PresenterOverlay />
          <KeyboardShortcutsModal
            open={shortcutsModalOpen}
            onClose={() => setShortcutsModalOpen(false)}
          />
          <UserPreferencesModal />
        </>
      ) : null}
      </div>
    </QueryClientProvider>
  );
}
