import { createSelector, createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { resolveBrandConfig, type ResolvedBrandConfig } from '../config/brand';

const SUPPORTED_LANGUAGE_BASES = ['en', 'es'] as const;

export type MfeRoute =
  | 'home'
  | 'servers'
  | 'service-map'
  | 'metrics'
  | 'logs'
  | 'problems'
  | 'alert-rules'
  | 'dashboards'
  | 'reports'
  | 'slos'
  | 'integrations'
  | 'admin-users'
  | 'admin-privacy'
  | 'admin-audit'
  | 'admin-settings'
  | 'help'
  | 'overview'
  | 'hosts'
  | 'alerts'
  | 'incidents'
  | 'topology'
  | 'admin'
  | 'connections';
export type WallboardIntervalSec = 15 | 30 | 60;
export type HomeSectionId =
  | 'needsAttention'
  | 'recentChanges'
  | 'fleetSummary'
  | 'dataFreshness'
  | 'setupChecklist';
export type HomeSectionsConfig = Record<HomeSectionId, boolean>;
export const WALLBOARD_ROUTE_OPTIONS = ['/home', '/service-map', '/problems', '/metrics'] as const;
export type WallboardRoute = (typeof WALLBOARD_ROUTE_OPTIONS)[number];
export const DEFAULT_HOME_SECTIONS: HomeSectionsConfig = {
  needsAttention: true,
  recentChanges: true,
  fleetSummary: true,
  dataFreshness: true,
  setupChecklist: true,
};
export type ThemeMode = 'system' | 'dark' | 'light';
export type ResolvedTheme = 'dark' | 'light';
export type ReducedMotionPreference = 'system' | 'reduce';
export type ColorBlindMode = 'standard' | 'high-differentiation';
export type DirectionOverride = 'auto' | 'ltr' | 'rtl';
export type DataMode = 'live' | 'demo';
export type ScenarioStep = 0 | 1 | 2 | 3 | 4 | 5;
export type PresenterAudience = 'noc' | 'sre' | 'executive' | 'security';
export type HostsDensity = 'comfortable' | 'compact';
export type UiDensity = HostsDensity;
export interface HostsSavedView {
  id: string;
  name: string;
  filters: Record<string, string | boolean>;
  columnVisibility: Record<string, boolean>;
  groupBy: string;
}
export type HelpTopicId =
  | 'home'
  | 'hosts'
  | 'problems'
  | 'alerts'
  | 'logs'
  | 'topology'
  | 'connections'
  | 'admin'
  | 'metrics'
  | 'dashboards'
  | 'reports'
  | 'slos';
export type TenantOption = { id: string; name: string; tier: string };
export interface LdapServerConfig {
  id: string;
  name: string;
  host: string;
  port: number;
  useTls: boolean;
  baseDn: string;
  bindDn: string;
  userFilter: string;
  enabled: boolean;
}

export const DEFAULT_TENANTS: TenantOption[] = [
  { id: 'default', name: 'Global Prod (Default)', tier: 'Enterprise' },
  { id: 'emea-core', name: 'EMEA Core Banking', tier: 'Regulated' },
  { id: 'apac-edge', name: 'APAC Edge Fleet', tier: 'Hybrid' },
];

const THEME_STORAGE_KEY = 'zenvora.themeMode';
const RAIL_STORAGE_KEY = 'zenvora.railCollapsed';
const TENANT_STORAGE_KEY = 'zenvora.activeTenantId';
const DATA_MODE_STORAGE_KEY = 'zenvora.dataMode';
const LDAP_SERVERS_STORAGE_KEY = 'zenvora.ldapServers';
const LANGUAGE_STORAGE_KEY = 'zenvora.language';
const TIMEZONE_STORAGE_KEY = 'zenvora.timezone';
const HIGH_CONTRAST_STORAGE_KEY = 'zenvora.highContrast';
const REDUCED_MOTION_STORAGE_KEY = 'zenvora.reducedMotion';
const COLOR_BLIND_MODE_STORAGE_KEY = 'zenvora.colorBlindMode';
const DIRECTION_OVERRIDE_STORAGE_KEY = 'zenvora.directionOverride';
const REMEMBER_DEVICE_STORAGE_KEY = 'zenvora.rememberDevice';
const REMEMBERED_EMAIL_STORAGE_KEY = 'zenvora.rememberedEmail';
const WELCOME_DISMISSED_PREFIX = 'zenvora.welcomeDismissed';
const CHECKLIST_DISMISSED_PREFIX = 'zenvora.checklistDismissed';
const HOME_SECTIONS_PREFIX = 'zenvora.homeSections';
const WALLBOARD_ROUTES_STORAGE_KEY = 'zenvora.wallboardRoutes';
const HOSTS_DENSITY_PREFIX = 'hb.hostsDensity';
const UI_DENSITY_STORAGE_KEY = 'zenvora.uiDensity';
const HOSTS_SAVED_VIEWS_PREFIX = 'hb.hostsSavedViews';
const WHITE_LABEL_STORAGE_KEY = 'zenvora.whiteLabelSettings';

export interface WhiteLabelSettingsPayload {
  brandName?: string;
  brandLogoDataUri?: string;
  brandAccent?: string;
  timezone?: string;
  language?: string;
  defaultLandingPage?: string;
  notificationDefaults?: Record<string, boolean>;
}

interface StoredWhiteLabelSettings {
  brandName: string;
  brandLogoDataUri: string;
  brandAccent: string;
  defaultLandingPage: string;
  notificationDefaults: Record<string, boolean>;
}

const DEFAULT_WHITE_LABEL_SETTINGS: StoredWhiteLabelSettings = {
  brandName: 'Zenvora',
  brandLogoDataUri: '',
  brandAccent: '#14B8A6',
  defaultLandingPage: '/home',
  notificationDefaults: { email_incidents: true, digest_daily: false },
};

export function sanitizeBrandLogoDataUri(raw: string | undefined): string {
  if (!raw) {
    return '';
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  const lower = trimmed.toLowerCase();
  // Air-gap & SSRF rule: reject any external http(s)://, protocol-relative //, or scriptable URI
  if (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('//') ||
    lower.startsWith('javascript:') ||
    lower.startsWith('data:image/svg+xml')
  ) {
    return '';
  }
  if (trimmed.length > 131072) {
    return '';
  }
  if (/^data:image\/(png|webp|jpeg|jpg|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  return '';
}

function loadStoredWhiteLabelSettings(): StoredWhiteLabelSettings {
  if (typeof window === 'undefined') {
    return {
      ...DEFAULT_WHITE_LABEL_SETTINGS,
      notificationDefaults: { ...DEFAULT_WHITE_LABEL_SETTINGS.notificationDefaults },
    };
  }
  try {
    const raw = window.localStorage.getItem(WHITE_LABEL_STORAGE_KEY);
    if (!raw) {
      return {
        ...DEFAULT_WHITE_LABEL_SETTINGS,
        notificationDefaults: { ...DEFAULT_WHITE_LABEL_SETTINGS.notificationDefaults },
      };
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') {
      return {
        ...DEFAULT_WHITE_LABEL_SETTINGS,
        notificationDefaults: { ...DEFAULT_WHITE_LABEL_SETTINGS.notificationDefaults },
      };
    }
    const record = parsed as Record<string, unknown>;
    const rawNotifs =
      record.notificationDefaults && typeof record.notificationDefaults === 'object'
        ? (record.notificationDefaults as Record<string, unknown>)
        : {};
    const notificationDefaults: Record<string, boolean> = {
      ...DEFAULT_WHITE_LABEL_SETTINGS.notificationDefaults,
    };
    for (const [k, v] of Object.entries(rawNotifs)) {
      if (typeof v === 'boolean') {
        notificationDefaults[k] = v;
      }
    }
    return {
      brandName:
        typeof record.brandName === 'string' && record.brandName.trim()
          ? record.brandName.trim()
          : DEFAULT_WHITE_LABEL_SETTINGS.brandName,
      brandLogoDataUri: sanitizeBrandLogoDataUri(
        typeof record.brandLogoDataUri === 'string' ? record.brandLogoDataUri : '',
      ),
      brandAccent:
        typeof record.brandAccent === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(record.brandAccent.trim())
          ? record.brandAccent.trim()
          : DEFAULT_WHITE_LABEL_SETTINGS.brandAccent,
      defaultLandingPage:
        typeof record.defaultLandingPage === 'string' && record.defaultLandingPage.trim().startsWith('/')
          ? record.defaultLandingPage.trim()
          : DEFAULT_WHITE_LABEL_SETTINGS.defaultLandingPage,
      notificationDefaults,
    };
  } catch {
    return {
      ...DEFAULT_WHITE_LABEL_SETTINGS,
      notificationDefaults: { ...DEFAULT_WHITE_LABEL_SETTINGS.notificationDefaults },
    };
  }
}

function loadStoredHostsDensity(tenantId: string): HostsDensity {
  if (typeof window === 'undefined') {
    return 'comfortable';
  }
  try {
    const raw = window.localStorage.getItem(`${HOSTS_DENSITY_PREFIX}.${tenantId}`);
    if (raw === 'comfortable' || raw === 'compact') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'comfortable';
}

function loadStoredUiDensity(tenantId: string): UiDensity {
  if (typeof window === 'undefined') {
    return 'comfortable';
  }
  try {
    const raw = window.localStorage.getItem(UI_DENSITY_STORAGE_KEY);
    if (raw === 'comfortable' || raw === 'compact') {
      return raw;
    }
    return loadStoredHostsDensity(tenantId);
  } catch {
    // ignore storage errors
  }
  return 'comfortable';
}

function loadStoredHostsSavedViews(tenantId: string): HostsSavedView[] {
  if (typeof window === 'undefined') {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(`${HOSTS_SAVED_VIEWS_PREFIX}.${tenantId}`);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(
      (item): item is HostsSavedView =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as HostsSavedView).id === 'string' &&
        typeof (item as HostsSavedView).name === 'string' &&
        typeof (item as HostsSavedView).groupBy === 'string' &&
        Boolean((item as HostsSavedView).filters) &&
        typeof (item as HostsSavedView).filters === 'object' &&
        Boolean((item as HostsSavedView).columnVisibility) &&
        typeof (item as HostsSavedView).columnVisibility === 'object',
    );
  } catch {
    return [];
  }
}

function loadStoredHomeSections(tenantId: string): HomeSectionsConfig {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_HOME_SECTIONS };
  }
  try {
    const raw = window.localStorage.getItem(`${HOME_SECTIONS_PREFIX}.${tenantId}`);
    if (!raw) {
      return { ...DEFAULT_HOME_SECTIONS };
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_HOME_SECTIONS };
    }
    const record = parsed as Record<string, unknown>;
    return {
      needsAttention:
        typeof record.needsAttention === 'boolean'
          ? record.needsAttention
          : DEFAULT_HOME_SECTIONS.needsAttention,
      recentChanges:
        typeof record.recentChanges === 'boolean'
          ? record.recentChanges
          : DEFAULT_HOME_SECTIONS.recentChanges,
      fleetSummary:
        typeof record.fleetSummary === 'boolean'
          ? record.fleetSummary
          : DEFAULT_HOME_SECTIONS.fleetSummary,
      dataFreshness:
        typeof record.dataFreshness === 'boolean'
          ? record.dataFreshness
          : DEFAULT_HOME_SECTIONS.dataFreshness,
      setupChecklist:
        typeof record.setupChecklist === 'boolean'
          ? record.setupChecklist
          : DEFAULT_HOME_SECTIONS.setupChecklist,
    };
  } catch {
    return { ...DEFAULT_HOME_SECTIONS };
  }
}

function loadStoredWallboardRoutes(): WallboardRoute[] {
  if (typeof window === 'undefined') {
    return [...WALLBOARD_ROUTE_OPTIONS];
  }
  try {
    const raw = window.localStorage.getItem(WALLBOARD_ROUTES_STORAGE_KEY);
    if (!raw) {
      return [...WALLBOARD_ROUTE_OPTIONS];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [...WALLBOARD_ROUTE_OPTIONS];
    }
    const valid = parsed.filter(
      (item): item is WallboardRoute =>
        typeof item === 'string' &&
        (WALLBOARD_ROUTE_OPTIONS as readonly string[]).includes(item),
    );
    return valid.length > 0 ? valid : [...WALLBOARD_ROUTE_OPTIONS];
  } catch {
    return [...WALLBOARD_ROUTE_OPTIONS];
  }
}

function loadTenantFlag(prefix: string, tenantId: string): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    return window.localStorage.getItem(`${prefix}.${tenantId}`) === 'true';
  } catch {
    return false;
  }
}

export function detectSystemTheme(): ResolvedTheme {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}

export function loadStoredThemeMode(): ThemeMode {
  if (typeof window === 'undefined') {
    return 'system';
  }
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'system' || raw === 'dark' || raw === 'light') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'system';
}

function loadStoredRailCollapsed(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    const raw = window.localStorage.getItem(RAIL_STORAGE_KEY);
    if (raw === 'true') {
      return true;
    }
    if (raw === 'false') {
      return false;
    }
  } catch {
    // ignore storage errors
  }
  return false;
}

function loadStoredActiveTenantId(): string {
  if (typeof window === 'undefined') {
    return 'default';
  }
  try {
    const raw = window.localStorage.getItem(TENANT_STORAGE_KEY);
    if (raw && DEFAULT_TENANTS.some((tenant) => tenant.id === raw)) {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'default';
}

function loadStoredDataMode(): DataMode {
  if (typeof window === 'undefined') {
    return 'live';
  }
  try {
    const raw = window.localStorage.getItem(DATA_MODE_STORAGE_KEY);
    if (raw === 'live' || raw === 'demo') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'live';
}

function loadStoredLdapServers(): LdapServerConfig[] {
  if (typeof window === 'undefined') {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(LDAP_SERVERS_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(
      (item): item is LdapServerConfig =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as LdapServerConfig).id === 'string' &&
        typeof (item as LdapServerConfig).name === 'string' &&
        typeof (item as LdapServerConfig).host === 'string' &&
        typeof (item as LdapServerConfig).baseDn === 'string',
    );
  } catch {
    return [];
  }
}

function isSupportedLanguage(value: string): boolean {
  const base = value.split('-')[0]?.toLowerCase() ?? '';
  return (SUPPORTED_LANGUAGE_BASES as readonly string[]).includes(base);
}

function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function loadStoredLanguage(): string {
  if (typeof window === 'undefined') {
    return 'en';
  }
  try {
    const raw = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (raw && raw.trim() && isSupportedLanguage(raw.trim())) {
      return raw.trim();
    }
  } catch {
    // ignore storage errors
  }
  return 'en';
}

function detectDefaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function loadStoredTimezone(): string {
  if (typeof window === 'undefined') {
    return detectDefaultTimezone();
  }
  try {
    const raw = window.localStorage.getItem(TIMEZONE_STORAGE_KEY);
    if (raw && raw.trim() && isValidTimezone(raw.trim())) {
      return raw.trim();
    }
  } catch {
    // ignore storage errors
  }
  return detectDefaultTimezone();
}

function loadStoredHighContrast(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    return window.localStorage.getItem(HIGH_CONTRAST_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function loadStoredReducedMotion(): ReducedMotionPreference {
  if (typeof window === 'undefined') {
    return 'system';
  }
  try {
    const raw = window.localStorage.getItem(REDUCED_MOTION_STORAGE_KEY);
    return raw === 'reduce' ? 'reduce' : 'system';
  } catch {
    return 'system';
  }
}

function loadStoredColorBlindMode(): ColorBlindMode {
  if (typeof window === 'undefined') {
    return 'standard';
  }
  try {
    const raw = window.localStorage.getItem(COLOR_BLIND_MODE_STORAGE_KEY);
    return raw === 'high-differentiation' ? 'high-differentiation' : 'standard';
  } catch {
    return 'standard';
  }
}

function loadStoredDirectionOverride(): DirectionOverride {
  if (typeof window === 'undefined') {
    return 'auto';
  }
  try {
    const raw = window.localStorage.getItem(DIRECTION_OVERRIDE_STORAGE_KEY);
    if (raw === 'ltr' || raw === 'rtl' || raw === 'auto') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'auto';
}

function loadStoredRememberDevice(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    return window.localStorage.getItem(REMEMBER_DEVICE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function loadStoredRememberedEmail(): string {
  if (typeof window === 'undefined' || !loadStoredRememberDevice()) {
    return '';
  }
  try {
    const raw = window.localStorage.getItem(REMEMBERED_EMAIL_STORAGE_KEY);
    return raw ? raw.trim() : '';
  } catch {
    return '';
  }
}

function persistStorageItem(key: string, value: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

function removeStorageItem(key: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

export function resolveTheme(mode: ThemeMode, systemTheme: ResolvedTheme): ResolvedTheme {
  return mode === 'system' ? systemTheme : mode;
}

export function routeFromHash(hash: string): MfeRoute {
  const cleaned = hash.replace(/^#?\/?/, '').split('?')[0].replace(/\/+$/, '');
  if (cleaned === 'help' || cleaned.startsWith('help/')) {
    return 'help';
  }
  if (cleaned.startsWith('dashboards/') || cleaned.startsWith('kiosk/dashboards/')) {
    return 'dashboards';
  }
  if (cleaned.startsWith('servers/')) {
    return 'servers';
  }
  if (cleaned.startsWith('problems/')) {
    return 'problems';
  }
  switch (cleaned) {
    case 'home':
    case 'servers':
    case 'service-map':
    case 'metrics':
    case 'logs':
    case 'problems':
    case 'alert-rules':
    case 'dashboards':
    case 'reports':
    case 'slos':
    case 'integrations':
    case 'overview':
    case 'hosts':
    case 'alerts':
    case 'incidents':
    case 'topology':
    case 'admin':
    case 'connections':
      return cleaned;
    case 'admin/users':
      return 'admin-users';
    case 'admin/privacy':
      return 'admin-privacy';
    case 'admin/audit':
      return 'admin-audit';
    case 'admin/settings':
      return 'admin-settings';
    default:
      return 'home';
  }
}

export interface UiShellState {
  route: MfeRoute;
  themeMode: ThemeMode;
  systemTheme: ResolvedTheme;
  selectedHostId: string;
  railCollapsed: boolean;
  activeTenantId: string;
  tenants: TenantOption[];
  ldapServers: LdapServerConfig[];
  dataMode: DataMode;
  scenarioPlaying: boolean;
  scenarioStep: ScenarioStep;
  scenarioElapsedSec: number;
  evalWorkspaceActive: boolean;
  presenterMode: boolean;
  presenterAudience: PresenterAudience;
  commandPaletteOpen: boolean;
  wallboardActive: boolean;
  wallboardPaused: boolean;
  wallboardIntervalSec: WallboardIntervalSec;
  wallboardRoutes: WallboardRoute[];
  homeSections: HomeSectionsConfig;
  helpDrawerTopic: HelpTopicId | null;
  tourOpen: boolean;
  tourStep: number;
  welcomeDismissed: boolean;
  checklistDismissed: boolean;
  language: string;
  timezone: string;
  highContrast: boolean;
  reducedMotion: ReducedMotionPreference;
  colorBlindMode: ColorBlindMode;
  directionOverride: DirectionOverride;
  rememberDevice: boolean;
  rememberedEmail: string;
  uiDensity: UiDensity;
  hostsDensity: HostsDensity;
  hostsSavedViews: HostsSavedView[];
  brandName: string;
  brandLogoDataUri: string;
  brandAccent: string;
  defaultLandingPage: string;
  notificationDefaults: Record<string, boolean>;
  preferencesModalOpen: boolean;
  notificationRules: {
    problem: boolean;
    assignment: boolean;
    mention: boolean;
    system: boolean;
  };
}

const initialThemeMode = loadStoredThemeMode();
const initialTenantId = loadStoredActiveTenantId();
const initialWhiteLabel = loadStoredWhiteLabelSettings();

const initialState: UiShellState = {
  route: typeof window !== 'undefined' ? routeFromHash(window.location.hash) : 'home',
  themeMode: initialThemeMode,
  systemTheme: detectSystemTheme(),
  selectedHostId: 'dev-host-01',
  railCollapsed: loadStoredRailCollapsed(),
  activeTenantId: initialTenantId,
  tenants: DEFAULT_TENANTS,
  ldapServers: loadStoredLdapServers(),
  dataMode: loadStoredDataMode(),
  scenarioPlaying: false,
  scenarioStep: 0,
  scenarioElapsedSec: 0,
  evalWorkspaceActive: false,
  presenterMode: false,
  presenterAudience: 'sre',
  commandPaletteOpen: false,
  wallboardActive: false,
  wallboardPaused: false,
  wallboardIntervalSec: 30,
  wallboardRoutes: loadStoredWallboardRoutes(),
  homeSections: loadStoredHomeSections(initialTenantId),
  helpDrawerTopic: null,
  tourOpen: false,
  tourStep: 0,
  welcomeDismissed: loadTenantFlag(WELCOME_DISMISSED_PREFIX, initialTenantId),
  checklistDismissed: loadTenantFlag(CHECKLIST_DISMISSED_PREFIX, initialTenantId),
  language: loadStoredLanguage(),
  timezone: loadStoredTimezone(),
  highContrast: loadStoredHighContrast(),
  reducedMotion: loadStoredReducedMotion(),
  colorBlindMode: loadStoredColorBlindMode(),
  directionOverride: loadStoredDirectionOverride(),
  rememberDevice: loadStoredRememberDevice(),
  rememberedEmail: loadStoredRememberedEmail(),
  uiDensity: loadStoredUiDensity(initialTenantId),
  hostsDensity: loadStoredHostsDensity(initialTenantId),
  hostsSavedViews: loadStoredHostsSavedViews(initialTenantId),
  brandName: initialWhiteLabel.brandName,
  brandLogoDataUri: initialWhiteLabel.brandLogoDataUri,
  brandAccent: initialWhiteLabel.brandAccent,
  defaultLandingPage: initialWhiteLabel.defaultLandingPage,
  notificationDefaults: initialWhiteLabel.notificationDefaults,
  preferencesModalOpen: false,
  notificationRules: {
    problem: true,
    assignment: true,
    mention: true,
    system: true,
  },
};

export const uiShellSlice = createSlice({
  name: 'uiShell',
  initialState,
  reducers: {
    setRoute(state, action: PayloadAction<MfeRoute>) {
      state.route = action.payload;
    },
    setThemeMode(state, action: PayloadAction<ThemeMode>) {
      state.themeMode = action.payload;
      persistStorageItem(THEME_STORAGE_KEY, action.payload);
    },
    setSystemTheme(state, action: PayloadAction<ResolvedTheme>) {
      state.systemTheme = action.payload;
    },
    setSelectedHostId(state, action: PayloadAction<string>) {
      state.selectedHostId = action.payload;
    },
    navigateToHost(state, action: PayloadAction<{ hostId: string; route: MfeRoute }>) {
      state.selectedHostId = action.payload.hostId;
      state.route = action.payload.route;
    },
    toggleRailCollapsed(state) {
      state.railCollapsed = !state.railCollapsed;
      persistStorageItem(RAIL_STORAGE_KEY, String(state.railCollapsed));
    },
    setRailCollapsed(state, action: PayloadAction<boolean>) {
      state.railCollapsed = action.payload;
      persistStorageItem(RAIL_STORAGE_KEY, String(action.payload));
    },
    setActiveTenantId(state, action: PayloadAction<string>) {
      const nextId = action.payload.trim();
      if (!nextId) {
        return;
      }
      if (!state.tenants.some((tenant) => tenant.id === nextId)) {
        state.tenants.push({ id: nextId, name: nextId, tier: 'SSO' });
      }
      state.activeTenantId = nextId;
      state.welcomeDismissed = loadTenantFlag(WELCOME_DISMISSED_PREFIX, nextId);
      state.checklistDismissed = loadTenantFlag(CHECKLIST_DISMISSED_PREFIX, nextId);
      state.homeSections = loadStoredHomeSections(nextId);
      state.hostsDensity = loadStoredHostsDensity(nextId);
      state.hostsSavedViews = loadStoredHostsSavedViews(nextId);
      if (DEFAULT_TENANTS.some((tenant) => tenant.id === nextId)) {
        persistStorageItem(TENANT_STORAGE_KEY, nextId);
      }
    },
    setDataMode(state, action: PayloadAction<DataMode>) {
      if (action.payload !== 'live' && action.payload !== 'demo') {
        return;
      }
      state.dataMode = action.payload;
      persistStorageItem(DATA_MODE_STORAGE_KEY, action.payload);
      if (action.payload === 'live') {
        state.scenarioPlaying = false;
        state.presenterMode = false;
        state.evalWorkspaceActive = false;
      }
    },
    setScenarioPlaying(state, action: PayloadAction<boolean>) {
      state.scenarioPlaying = action.payload;
    },
    stepScenario(state, action: PayloadAction<number | undefined>) {
      const rawNext =
        typeof action.payload === 'number' && Number.isFinite(action.payload)
          ? Math.trunc(action.payload)
          : state.scenarioStep + 1;
      const clamped = Math.max(0, Math.min(5, rawNext)) as ScenarioStep;
      state.scenarioStep = clamped;
      state.scenarioElapsedSec = clamped * 120;
      if (clamped >= 5) {
        state.scenarioPlaying = false;
      }
    },
    resetDemoWorkspace(state) {
      state.scenarioPlaying = false;
      state.scenarioStep = 0;
      state.scenarioElapsedSec = 0;
    },
    enterEvaluationWorkspace(state) {
      state.dataMode = 'demo';
      persistStorageItem(DATA_MODE_STORAGE_KEY, 'demo');
      state.evalWorkspaceActive = true;
      state.scenarioStep = 0;
      state.scenarioElapsedSec = 0;
      state.scenarioPlaying = false;
    },
    setPresenterMode(state, action: PayloadAction<boolean>) {
      state.presenterMode = action.payload;
    },
    setPresenterAudience(state, action: PayloadAction<PresenterAudience>) {
      state.presenterAudience = action.payload;
    },
    setCommandPaletteOpen(state, action: PayloadAction<boolean>) {
      state.commandPaletteOpen = action.payload;
    },
    setWallboardActive(state, action: PayloadAction<boolean>) {
      state.wallboardActive = action.payload;
      if (!action.payload) {
        state.wallboardPaused = false;
      }
    },
    toggleWallboardActive(state) {
      state.wallboardActive = !state.wallboardActive;
      if (!state.wallboardActive) {
        state.wallboardPaused = false;
      }
    },
    setWallboardPaused(state, action: PayloadAction<boolean>) {
      state.wallboardPaused = action.payload;
    },
    setWallboardIntervalSec(state, action: PayloadAction<WallboardIntervalSec>) {
      state.wallboardIntervalSec = action.payload;
    },
    toggleWallboardRoute(state, action: PayloadAction<WallboardRoute>) {
      const target = action.payload;
      if (state.wallboardRoutes.includes(target)) {
        if (state.wallboardRoutes.length <= 1) {
          return;
        }
        state.wallboardRoutes = state.wallboardRoutes.filter((r) => r !== target);
      } else {
        const nextSet = new Set([...state.wallboardRoutes, target]);
        state.wallboardRoutes = WALLBOARD_ROUTE_OPTIONS.filter((r) => nextSet.has(r));
      }
      persistStorageItem(WALLBOARD_ROUTES_STORAGE_KEY, JSON.stringify(state.wallboardRoutes));
    },
    toggleHomeSection(state, action: PayloadAction<HomeSectionId>) {
      const section = action.payload;
      state.homeSections[section] = !state.homeSections[section];
      persistStorageItem(
        `${HOME_SECTIONS_PREFIX}.${state.activeTenantId}`,
        JSON.stringify(state.homeSections),
      );
    },
    resetHomeSections(state) {
      state.homeSections = { ...DEFAULT_HOME_SECTIONS };
      persistStorageItem(
        `${HOME_SECTIONS_PREFIX}.${state.activeTenantId}`,
        JSON.stringify(state.homeSections),
      );
    },
    addLdapServer(state, action: PayloadAction<Omit<LdapServerConfig, 'id'> & { id?: string }>) {
      const id =
        action.payload.id?.trim() ||
        `ldap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const entry: LdapServerConfig = {
        ...action.payload,
        id,
      };
      state.ldapServers.push(entry);
      persistStorageItem(LDAP_SERVERS_STORAGE_KEY, JSON.stringify(state.ldapServers));
    },
    toggleLdapServer(state, action: PayloadAction<string>) {
      const target = state.ldapServers.find((s) => s.id === action.payload);
      if (target) {
        target.enabled = !target.enabled;
        persistStorageItem(LDAP_SERVERS_STORAGE_KEY, JSON.stringify(state.ldapServers));
      }
    },
    removeLdapServer(state, action: PayloadAction<string>) {
      state.ldapServers = state.ldapServers.filter((s) => s.id !== action.payload);
      persistStorageItem(LDAP_SERVERS_STORAGE_KEY, JSON.stringify(state.ldapServers));
    },
    openHelpDrawer(state, action: PayloadAction<HelpTopicId>) {
      state.helpDrawerTopic = action.payload;
    },
    closeHelpDrawer(state) {
      state.helpDrawerTopic = null;
    },
    startTour(state) {
      state.tourOpen = true;
      state.tourStep = 0;
    },
    setTourStep(state, action: PayloadAction<number>) {
      const next = Math.max(0, Math.min(5, Math.trunc(action.payload)));
      state.tourStep = next;
    },
    stopTour(state) {
      state.tourOpen = false;
    },
    dismissWelcome(state) {
      state.welcomeDismissed = true;
      persistStorageItem(`${WELCOME_DISMISSED_PREFIX}.${state.activeTenantId}`, 'true');
    },
    reopenWelcome(state) {
      state.welcomeDismissed = false;
      persistStorageItem(`${WELCOME_DISMISSED_PREFIX}.${state.activeTenantId}`, 'false');
    },
    dismissChecklist(state) {
      state.checklistDismissed = true;
      persistStorageItem(`${CHECKLIST_DISMISSED_PREFIX}.${state.activeTenantId}`, 'true');
    },
    reopenChecklist(state) {
      state.checklistDismissed = false;
      persistStorageItem(`${CHECKLIST_DISMISSED_PREFIX}.${state.activeTenantId}`, 'false');
    },
    setLanguage(state, action: PayloadAction<string>) {
      const next = action.payload.trim();
      if (!next || !isSupportedLanguage(next)) {
        return;
      }
      state.language = next;
      persistStorageItem(LANGUAGE_STORAGE_KEY, next);
    },
    setTimezone(state, action: PayloadAction<string>) {
      const next = action.payload.trim();
      if (!next || !isValidTimezone(next)) {
        return;
      }
      state.timezone = next;
      persistStorageItem(TIMEZONE_STORAGE_KEY, next);
    },
    setHighContrast(state, action: PayloadAction<boolean>) {
      state.highContrast = action.payload;
      persistStorageItem(HIGH_CONTRAST_STORAGE_KEY, String(action.payload));
    },
    toggleHighContrast(state) {
      state.highContrast = !state.highContrast;
      persistStorageItem(HIGH_CONTRAST_STORAGE_KEY, String(state.highContrast));
    },
    setReducedMotion(state, action: PayloadAction<ReducedMotionPreference>) {
      const next: ReducedMotionPreference = action.payload === 'reduce' ? 'reduce' : 'system';
      state.reducedMotion = next;
      persistStorageItem(REDUCED_MOTION_STORAGE_KEY, next);
    },
    setColorBlindMode(state, action: PayloadAction<ColorBlindMode>) {
      const next: ColorBlindMode =
        action.payload === 'high-differentiation' ? 'high-differentiation' : 'standard';
      state.colorBlindMode = next;
      persistStorageItem(COLOR_BLIND_MODE_STORAGE_KEY, next);
    },
    setDirectionOverride(state, action: PayloadAction<DirectionOverride>) {
      const next: DirectionOverride =
        action.payload === 'ltr' || action.payload === 'rtl' ? action.payload : 'auto';
      state.directionOverride = next;
      persistStorageItem(DIRECTION_OVERRIDE_STORAGE_KEY, next);
    },
    setRememberDevice(state, action: PayloadAction<boolean>) {
      state.rememberDevice = action.payload;
      persistStorageItem(REMEMBER_DEVICE_STORAGE_KEY, String(action.payload));
      if (!action.payload) {
        state.rememberedEmail = '';
        removeStorageItem(REMEMBERED_EMAIL_STORAGE_KEY);
      }
    },
    setRememberedEmail(state, action: PayloadAction<string>) {
      const trimmed = action.payload.trim();
      if (!state.rememberDevice || !trimmed) {
        state.rememberedEmail = '';
        removeStorageItem(REMEMBERED_EMAIL_STORAGE_KEY);
        return;
      }
      state.rememberedEmail = trimmed;
      persistStorageItem(REMEMBERED_EMAIL_STORAGE_KEY, trimmed);
    },
    setUiDensity(state, action: PayloadAction<UiDensity>) {
      if (action.payload !== 'comfortable' && action.payload !== 'compact') {
        return;
      }
      state.uiDensity = action.payload;
      state.hostsDensity = action.payload;
      persistStorageItem(UI_DENSITY_STORAGE_KEY, action.payload);
      persistStorageItem(`${HOSTS_DENSITY_PREFIX}.${state.activeTenantId}`, action.payload);
    },
    setHostsDensity(state, action: PayloadAction<HostsDensity>) {
      if (action.payload !== 'comfortable' && action.payload !== 'compact') {
        return;
      }
      state.hostsDensity = action.payload;
      persistStorageItem(`${HOSTS_DENSITY_PREFIX}.${state.activeTenantId}`, action.payload);
    },
    saveHostsView(
      state,
      action: PayloadAction<Omit<HostsSavedView, 'id'> & { id?: string }>,
    ) {
      const name = action.payload.name.trim();
      if (!name) {
        return;
      }
      const id =
        action.payload.id?.trim() ||
        `view-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const entry: HostsSavedView = {
        id,
        name,
        filters: { ...action.payload.filters },
        columnVisibility: { ...action.payload.columnVisibility },
        groupBy: action.payload.groupBy,
      };
      const idx = state.hostsSavedViews.findIndex((v) => v.id === id);
      if (idx >= 0) {
        state.hostsSavedViews[idx] = entry;
      } else {
        state.hostsSavedViews.push(entry);
      }
      persistStorageItem(
        `${HOSTS_SAVED_VIEWS_PREFIX}.${state.activeTenantId}`,
        JSON.stringify(state.hostsSavedViews),
      );
    },
    deleteHostsView(state, action: PayloadAction<string>) {
      state.hostsSavedViews = state.hostsSavedViews.filter((v) => v.id !== action.payload);
      persistStorageItem(
        `${HOSTS_SAVED_VIEWS_PREFIX}.${state.activeTenantId}`,
        JSON.stringify(state.hostsSavedViews),
      );
    },
    setWhiteLabelSettings(state, action: PayloadAction<WhiteLabelSettingsPayload>) {
      const payload = action.payload;
      if (typeof payload.brandName === 'string' && payload.brandName.trim()) {
        state.brandName = payload.brandName.trim();
      }
      if (payload.brandLogoDataUri !== undefined) {
        state.brandLogoDataUri = sanitizeBrandLogoDataUri(payload.brandLogoDataUri);
      }
      if (
        typeof payload.brandAccent === 'string' &&
        /^#[0-9a-fA-F]{3,8}$/.test(payload.brandAccent.trim())
      ) {
        state.brandAccent = payload.brandAccent.trim();
      }
      if (
        typeof payload.defaultLandingPage === 'string' &&
        payload.defaultLandingPage.trim().startsWith('/')
      ) {
        state.defaultLandingPage = payload.defaultLandingPage.trim();
      }
      if (payload.notificationDefaults && typeof payload.notificationDefaults === 'object') {
        const nextNotifs: Record<string, boolean> = { ...state.notificationDefaults };
        for (const [key, val] of Object.entries(payload.notificationDefaults)) {
          if (typeof val === 'boolean') {
            nextNotifs[key] = val;
          }
        }
        state.notificationDefaults = nextNotifs;
      }
      if (typeof payload.language === 'string' && payload.language.trim()) {
        state.language = payload.language.trim();
        persistStorageItem(LANGUAGE_STORAGE_KEY, state.language);
      }
      if (typeof payload.timezone === 'string' && payload.timezone.trim()) {
        state.timezone = payload.timezone.trim();
        persistStorageItem(TIMEZONE_STORAGE_KEY, state.timezone);
      }
      persistStorageItem(
        WHITE_LABEL_STORAGE_KEY,
        JSON.stringify({
          brandName: state.brandName,
          brandLogoDataUri: state.brandLogoDataUri,
          brandAccent: state.brandAccent,
          defaultLandingPage: state.defaultLandingPage,
          notificationDefaults: state.notificationDefaults,
        }),
      );
    },
    setTenants(state, action: PayloadAction<TenantOption[]>) {
      const valid = action.payload.filter(
        (t) =>
          Boolean(t) &&
          typeof t.id === 'string' &&
          t.id.trim().length > 0 &&
          typeof t.name === 'string' &&
          t.name.trim().length > 0,
      );
      if (valid.length > 0) {
        state.tenants = valid.map((t) => ({
          id: t.id.trim(),
          name: t.name.trim(),
          tier: typeof t.tier === 'string' && t.tier.trim() ? t.tier.trim() : 'Enterprise',
        }));
      }
    },
    setPreferencesModalOpen(state, action: PayloadAction<boolean>) {
      state.preferencesModalOpen = action.payload;
    },
    setDefaultLandingPage(state, action: PayloadAction<string>) {
      if (typeof action.payload === 'string' && action.payload.trim().startsWith('/')) {
        state.defaultLandingPage = action.payload.trim();
        persistStorageItem(
          WHITE_LABEL_STORAGE_KEY,
          JSON.stringify({
            brandName: state.brandName,
            brandLogoDataUri: state.brandLogoDataUri,
            brandAccent: state.brandAccent,
            defaultLandingPage: state.defaultLandingPage,
            notificationDefaults: state.notificationDefaults,
          }),
        );
      }
    },
    setNotificationRules(
      state,
      action: PayloadAction<Partial<UiShellState['notificationRules']>>,
    ) {
      state.notificationRules = {
        ...state.notificationRules,
        ...action.payload,
      };
    },
    hydrateUserPreferences(
      state,
      action: PayloadAction<{
        defaultLandingPage?: string;
        themeMode?: ThemeMode;
        uiDensity?: UiDensity;
        timezone?: string;
        language?: string;
        highContrast?: boolean;
        reducedMotion?: ReducedMotionPreference;
        colorBlindMode?: ColorBlindMode;
        directionOverride?: DirectionOverride;
        notificationRules?: Partial<UiShellState['notificationRules']>;
      }>,
    ) {
      const p = action.payload;
      if (typeof p.defaultLandingPage === 'string' && p.defaultLandingPage.trim().startsWith('/')) {
        state.defaultLandingPage = p.defaultLandingPage.trim();
      }
      if (p.themeMode === 'light' || p.themeMode === 'dark' || p.themeMode === 'system') {
        state.themeMode = p.themeMode;
      }
      if (p.uiDensity === 'compact' || p.uiDensity === 'comfortable') {
        state.uiDensity = p.uiDensity;
      }
      if (typeof p.timezone === 'string' && p.timezone.trim()) {
        state.timezone = p.timezone.trim();
      }
      if (typeof p.language === 'string' && p.language.trim()) {
        state.language = p.language.trim();
      }
      if (typeof p.highContrast === 'boolean') {
        state.highContrast = p.highContrast;
      }
      if (p.reducedMotion === 'system' || p.reducedMotion === 'reduce' || p.reducedMotion === 'no-preference') {
        state.reducedMotion = p.reducedMotion;
      }
      if (p.colorBlindMode) {
        state.colorBlindMode = p.colorBlindMode;
      }
      if (p.directionOverride) {
        state.directionOverride = p.directionOverride;
      }
      if (p.notificationRules && typeof p.notificationRules === 'object') {
        state.notificationRules = {
          ...state.notificationRules,
          ...p.notificationRules,
        };
      }
    },
  },
});

export const {
  setRoute,
  setThemeMode,
  setSystemTheme,
  setSelectedHostId,
  navigateToHost,
  toggleRailCollapsed,
  setRailCollapsed,
  setActiveTenantId,
  setDataMode,
  setScenarioPlaying,
  stepScenario,
  resetDemoWorkspace,
  enterEvaluationWorkspace,
  setPresenterMode,
  setPresenterAudience,
  setCommandPaletteOpen,
  setWallboardActive,
  toggleWallboardActive,
  setWallboardPaused,
  setWallboardIntervalSec,
  toggleWallboardRoute,
  toggleHomeSection,
  resetHomeSections,
  addLdapServer,
  toggleLdapServer,
  removeLdapServer,
  openHelpDrawer,
  closeHelpDrawer,
  startTour,
  setTourStep,
  stopTour,
  dismissWelcome,
  reopenWelcome,
  dismissChecklist,
  reopenChecklist,
  setLanguage,
  setTimezone,
  setHighContrast,
  toggleHighContrast,
  setReducedMotion,
  setColorBlindMode,
  setDirectionOverride,
  setRememberDevice,
  setRememberedEmail,
  setUiDensity,
  setHostsDensity,
  saveHostsView,
  deleteHostsView,
  setWhiteLabelSettings,
  setTenants,
  setPreferencesModalOpen,
  setDefaultLandingPage,
  setNotificationRules,
  hydrateUserPreferences,
} = uiShellSlice.actions;

export const selectBrandConfig = createSelector(
  [
    (state: { uiShell: UiShellState }) => state.uiShell.brandName,
    (state: { uiShell: UiShellState }) => state.uiShell.brandLogoDataUri,
    (state: { uiShell: UiShellState }) => state.uiShell.brandAccent,
  ],
  (brandName, brandLogoDataUri, brandAccent): ResolvedBrandConfig =>
    resolveBrandConfig({
      brandName,
      brandLogoDataUri: sanitizeBrandLogoDataUri(brandLogoDataUri),
      brandAccent,
    }),
);
