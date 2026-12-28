import { useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ReactReduxContext } from 'react-redux';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  ErrorPanel,
  Input,
  PageHeader,
  Select,
  StatusPill,
  type ErrorPanelErrorLike,
  type StatusPillTone,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { BRAND_CONFIG, resolveBrandConfig } from '../config/brand';
import {
  APP_VERSION,
  CHANGELOG_RELEASES,
  getHelpFaqItems,
  getHelpGuideSections,
  type HelpGuideSectionId,
} from '../data/helpDocs';
import { useI18n } from '../i18n';
import type { RootState } from '../store/store';
import {
  reopenChecklist,
  reopenWelcome,
  setDataMode,
  startTour,
} from '../store/uiShellSlice';

export type HelpSection = 'glossary' | 'scope' | 'guides' | 'changelog' | 'support' | 'status';

export interface HelpPageProps {
  initialSection?: HelpSection;
}

type FeedbackCategory = 'Bug' | 'UX' | 'Feature' | 'Docs';

interface FeedbackEntry {
  id: string;
  category: FeedbackCategory;
  message: string;
  route: string;
  tenantId: string;
  appVersion: string;
  createdAt: string;
}

interface WorkspaceStatusComponent {
  id: string;
  name: string;
  status: 'healthy' | 'degraded' | 'unavailable';
  detail: string;
}

interface WorkspaceStatusResponse {
  overall_status: 'healthy' | 'degraded' | 'unavailable';
  checked_at: string;
  version: string;
  components: WorkspaceStatusComponent[];
}

const FEEDBACK_STORAGE_PREFIX = 'zenvora.feedback';
const MAX_FEEDBACK_ENTRIES = 50;

const styles = stylex.create({
  page: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceLg,
  },
  headerControls: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  tabs: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: tokens.spaceSm,
  },
  searchRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceMd,
    marginBottom: tokens.spaceMd,
  },
  searchInput: {
    flex: '1 1 280px',
    maxWidth: '420px',
  },
  termGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
    gap: tokens.spaceMd,
  },
  termHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    marginBottom: tokens.spaceXs,
  },
  termTitle: {
    margin: 0,
    fontSize: '15px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  termDef: {
    margin: 0,
    fontSize: '13px',
    lineHeight: 1.5,
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
  },
  termNote: {
    marginTop: tokens.spaceSm,
    marginBottom: 0,
    fontSize: '12px',
    lineHeight: 1.45,
    color: tokens.textMuted,
    fontFamily: tokens.fontMono,
  },
  scopeGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
    gap: tokens.spaceLg,
  },
  sectionHeading: {
    marginTop: 0,
    marginBottom: tokens.spaceMd,
    fontSize: '16px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  list: {
    margin: 0,
    paddingLeft: '18px',
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  compactList: {
    margin: 0,
    paddingLeft: '18px',
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceXs,
    fontSize: '13px',
    lineHeight: 1.45,
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
  },
  listItemTitle: {
    fontSize: '14px',
    fontWeight: 600,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  listItemDesc: {
    marginTop: '4px',
    marginBottom: 0,
    fontSize: '13px',
    lineHeight: 1.45,
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
  },
  tagline: {
    margin: 0,
    fontSize: '14px',
    lineHeight: 1.5,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  guideLink: {
    display: 'inline-flex',
    alignItems: 'center',
    marginTop: tokens.spaceSm,
    fontSize: '13px',
    fontWeight: 600,
    color: tokens.accentPrimary,
    textDecoration: 'none',
    fontFamily: tokens.fontSans,
    ':hover': {
      textDecoration: 'underline',
    },
  },
  emptyState: {
    margin: 0,
    fontSize: '13px',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  quickActionsCard: {
    marginBottom: tokens.spaceLg,
  },
  quickActionsRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: tokens.spaceSm,
    marginTop: tokens.spaceSm,
  },
  focusedBanner: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    marginBottom: tokens.spaceMd,
    padding: tokens.spaceSm,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.accentPrimary,
    backgroundColor: tokens.accentSoft,
  },
  focusedCard: {
    borderWidth: '2px',
    borderStyle: 'solid',
    borderColor: tokens.accentPrimary,
    borderRadius: tokens.radiusLg,
  },
  topicPills: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: tokens.spaceXs,
    marginBottom: tokens.spaceMd,
  },
  faqStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
    marginTop: tokens.spaceLg,
  },
  changelogStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  categoryLabel: {
    marginTop: tokens.spaceMd,
    marginBottom: tokens.spaceXs,
    fontSize: '13px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  supportGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
    gap: tokens.spaceLg,
  },
  formStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  fieldLabel: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceXs,
    fontSize: '13px',
    fontWeight: 600,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  textarea: {
    minHeight: '96px',
    resize: 'vertical',
    backgroundColor: tokens.bgInput,
    color: tokens.textPrimary,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    borderRadius: tokens.radiusSm,
    padding: tokens.spaceSm,
    fontSize: '13px',
    fontFamily: tokens.fontSans,
  },
  metaList: {
    display: 'grid',
    gridTemplateColumns: 'auto 1fr',
    gap: `${tokens.spaceXs} ${tokens.spaceMd}`,
    margin: 0,
    fontSize: '13px',
    fontFamily: tokens.fontSans,
  },
  metaTerm: {
    fontWeight: 600,
    color: tokens.textSecondary,
  },
  metaValue: {
    margin: 0,
    color: tokens.textPrimary,
    fontFamily: tokens.fontMono,
  },
  statusHeader: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  archFlowGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
    gap: tokens.spaceMd,
    alignItems: 'stretch',
  },
  archStageCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceXs,
    padding: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurfaceElevated,
    cursor: 'pointer',
    textAlign: 'left',
  },
  archStageCardSelected: {
    borderColor: tokens.accentPrimary,
    backgroundColor: tokens.bgSurfaceHover,
  },
  archStageHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceXs,
    flexWrap: 'nowrap',
  },
  archStageStep: {
    fontSize: '11px',
    fontWeight: 700,
    color: tokens.accentPrimary,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontFamily: tokens.fontMono,
    textTransform: 'uppercase',
  },
  archStageTitle: {
    margin: 0,
    fontSize: '14px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  archStageDesc: {
    margin: 0,
    fontSize: '12px',
    lineHeight: 1.45,
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
  },
  archDetailBox: {
    marginTop: tokens.spaceMd,
    padding: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgInput,
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceXs,
  },
});

interface ArchitectureStageSpec {
  id: 'collection' | 'gateway' | 'storage' | 'rca';
  step: string;
  title: string;
  summary: string;
  detail: string;
  componentIds: readonly string[];
}

const ARCHITECTURE_STAGES: readonly ArchitectureStageSpec[] = [
  {
    id: 'collection',
    step: '1. Collection',
    title: 'Collection',
    summary: 'Rust Host Agent (<= 10 MB RSS) + Go Agentless Collectors (SNMP/WinRM/SSH/K8s)',
    detail:
      'Static Rust binary (< 10 MB RSS) streams host telemetry over mTLS alongside sharded Go agentless collectors and CMDB/monitoring connectors.',
    componentIds: ['ingestion', 'collectors', 'agent'],
  },
  {
    id: 'gateway',
    step: '2. Ingestion Gateway',
    title: 'Ingestion Gateway',
    summary: 'mTLS :9443, OTLP :4317/:4318, Universal JSON Mapper',
    detail:
      'Go ingestion gateway authenticates agents via SPIFFE SAN mTLS (:9443) or API tokens, normalizes OTLP/PromRW/JSON payloads with sandboxed CEL, and enforces tenant_id.',
    componentIds: ['ingestion', 'gateway'],
  },
  {
    id: 'storage',
    step: '3. Storage & Stream',
    title: 'Storage & Stream',
    summary: 'Kafka KRaft -> ClickHouse + PostgreSQL (pgvector) + Valkey',
    detail:
      'Kafka KRaft buffers bursts into ClickHouse (Gorilla+ZSTD metrics & logs), PostgreSQL 19 + pgvector (topology, incidents, FORCE ROW LEVEL SECURITY), and Valkey alert state.',
    componentIds: ['clickhouse', 'postgres', 'valkey', 'kafka'],
  },
  {
    id: 'rca',
    step: '4. Deterministic RCA & AI',
    title: 'Deterministic RCA & Air-Gapped AI',
    summary: 'Topology BFS/z-score RCA -> PII-masked local vLLM/Ollama',
    detail:
      'Deterministic 2-hop topology BFS and z-score/EWMA anomaly scoring identify root causes first; local vLLM/Ollama summarizes only PII-masked, citation-verified evidence.',
    componentIds: ['ai', 'rca', 'postgres'],
  },
];

function resolveStageStatus(
  components: readonly WorkspaceStatusComponent[],
  candidateIds: readonly string[],
): { status: WorkspaceStatusComponent['status'] | null; matched: WorkspaceStatusComponent[] } {
  const matched = components.filter((c) => candidateIds.includes(c.id));
  if (matched.length === 0) {
    return { status: null, matched: [] };
  }
  if (matched.some((c) => c.status === 'unavailable')) {
    return { status: 'unavailable', matched };
  }
  if (matched.some((c) => c.status === 'degraded')) {
    return { status: 'degraded', matched };
  }
  return { status: 'healthy', matched };
}

function sectionFromPathname(pathname: string): HelpSection | null {
  if (pathname.endsWith('/help/scope')) return 'scope';
  if (pathname.endsWith('/help/guides')) return 'guides';
  if (pathname.endsWith('/help/glossary')) return 'glossary';
  if (pathname.endsWith('/help/changelog')) return 'changelog';
  if (pathname.endsWith('/help/support')) return 'support';
  if (
    pathname.endsWith('/help/status') ||
    pathname === '/status' ||
    pathname.endsWith('/how-it-works')
  ) {
    return 'status';
  }
  return null;
}

function feedbackStorageKey(tenantId: string): string {
  return `${FEEDBACK_STORAGE_PREFIX}.${tenantId || 'default'}`;
}

function loadFeedbackEntries(tenantId: string): FeedbackEntry[] {
  try {
    const raw = window.localStorage.getItem(feedbackStorageKey(tenantId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as FeedbackEntry[]) : [];
  } catch {
    return [];
  }
}

function saveFeedbackEntries(tenantId: string, entries: FeedbackEntry[]): void {
  try {
    window.localStorage.setItem(
      feedbackStorageKey(tenantId),
      JSON.stringify(entries.slice(0, MAX_FEEDBACK_ENTRIES)),
    );
  } catch {
    // Ignore storage quota errors in restricted environments
  }
}

function triggerJsonDownload(filename: string, payload: unknown): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  if (typeof URL.createObjectURL !== 'function') {
    return;
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  if (typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}

function statusToPillTone(status: WorkspaceStatusComponent['status']): StatusPillTone {
  if (status === 'healthy') return 'ok';
  if (status === 'degraded') return 'warn';
  return 'crit';
}

export function HelpPage({ initialSection = 'glossary' }: HelpPageProps) {
  const { t, dictionary } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const reduxContext = useContext(ReactReduxContext);
  const store = reduxContext?.store;

  const dataMode = useSyncExternalStore(
    (onStoreChange) => (store ? store.subscribe(onStoreChange) : () => undefined),
    () => (store?.getState() as RootState | undefined)?.uiShell?.dataMode ?? 'live',
  );
  const activeTenantId = useSyncExternalStore(
    (onStoreChange) => (store ? store.subscribe(onStoreChange) : () => undefined),
    () => (store?.getState() as RootState | undefined)?.uiShell?.activeTenantId ?? 'default',
  );
  const role = useSyncExternalStore(
    (onStoreChange) => (store ? store.subscribe(onStoreChange) : () => undefined),
    () => (store?.getState() as RootState | undefined)?.auth?.role ?? 'viewer',
  );
  const token = useSyncExternalStore(
    (onStoreChange) => (store ? store.subscribe(onStoreChange) : () => undefined),
    () => (store?.getState() as RootState | undefined)?.auth?.token ?? '',
  );
  const brandName = useSyncExternalStore(
    (onStoreChange) => (store ? store.subscribe(onStoreChange) : () => undefined),
    () => (store?.getState() as RootState | undefined)?.uiShell?.brandName ?? BRAND_CONFIG.name,
  );
  const brand = useMemo(() => resolveBrandConfig({ brandName }), [brandName]);
  const guideSections = useMemo(() => getHelpGuideSections(brand.name), [brand.name]);
  const faqItems = useMemo(() => getHelpFaqItems(brand.name), [brand.name]);

  const routeSection = sectionFromPathname(location.pathname);
  const [activeSection, setActiveSection] = useState<HelpSection>(routeSection ?? initialSection);
  const [query, setQuery] = useState('');
  const [guideQuery, setGuideQuery] = useState('');

  // Feedback & Support state
  const [feedbackCategory, setFeedbackCategory] = useState<FeedbackCategory>('UX');
  const [feedbackMessage, setFeedbackMessage] = useState('');
  const [feedbackEntries, setFeedbackEntries] = useState<FeedbackEntry[]>(() =>
    loadFeedbackEntries(activeTenantId),
  );
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);
  const [bundleLoading, setBundleLoading] = useState(false);
  const [bundleError, setBundleError] = useState<ErrorPanelErrorLike | null>(null);
  const [bundleNotice, setBundleNotice] = useState<string | null>(null);

  // Workspace Status state
  const [statusData, setStatusData] = useState<WorkspaceStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<ErrorPanelErrorLike | null>(null);
  const [selectedArchStageId, setSelectedArchStageId] = useState<ArchitectureStageSpec['id']>('collection');

  const focusedSectionSlug = searchParams.get('section') as HelpGuideSectionId | null;

  useEffect(() => {
    if (routeSection && routeSection !== activeSection) {
      setActiveSection(routeSection);
    }
  }, [routeSection, activeSection]);

  useEffect(() => {
    setFeedbackEntries(loadFeedbackEntries(activeTenantId));
  }, [activeTenantId]);

  const fetchWorkspaceStatus = useCallback(async () => {
    if (!token || dataMode === 'demo') {
      setStatusData(null);
      setStatusError(null);
      return;
    }
    setStatusLoading(true);
    setStatusError(null);
    try {
      const response = await fetch('/api/v1/workspace-status', {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (!response.ok) {
        setStatusError({
          message: 'Unable to fetch workspace status.',
          status: response.status,
          causeClass: response.status === 401 || response.status === 403 ? 'permission' : 'server',
        });
        setStatusData(null);
        return;
      }
      const data = (await response.json()) as WorkspaceStatusResponse;
      setStatusData(data);
    } catch (err) {
      setStatusError({
        message: err instanceof Error ? err.message : 'Network error loading workspace status.',
        causeClass: 'network',
      });
      setStatusData(null);
    } finally {
      setStatusLoading(false);
    }
  }, [token, dataMode]);

  useEffect(() => {
    if (activeSection === 'status') {
      void fetchWorkspaceStatus();
    }
  }, [activeSection, fetchWorkspaceStatus]);

  const handleSelectSection = (section: HelpSection) => {
    setActiveSection(section);
    navigate(`/help/${section}`);
  };

  const handleJumpGuideTopic = (sectionId: HelpGuideSectionId) => {
    setGuideQuery('');
    setSearchParams({ section: sectionId });
  };

  const handleClearFocusedSection = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('section');
    setSearchParams(next);
  };

  const handleFeedbackSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = feedbackMessage.trim();
    if (!trimmed) return;
    const entry: FeedbackEntry = {
      id: `fb-${Date.now()}`,
      category: feedbackCategory,
      message: trimmed,
      route: `${location.pathname}${location.search}`,
      tenantId: activeTenantId,
      appVersion: APP_VERSION,
      createdAt: new Date().toISOString(),
    };
    const next = [entry, ...feedbackEntries].slice(0, MAX_FEEDBACK_ENTRIES);
    setFeedbackEntries(next);
    saveFeedbackEntries(activeTenantId, next);
    setFeedbackMessage('');
    setFeedbackNotice('Feedback saved locally in your browser. Export JSON anytime to share.');
  };

  const handleDownloadSupportBundle = async () => {
    if (role !== 'admin' || !token) return;
    setBundleLoading(true);
    setBundleError(null);
    setBundleNotice(null);
    try {
      const response = await fetch('/api/v1/admin/diagnostics/bundle', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });
      if (!response.ok) {
        setBundleError({
          message: 'Failed to generate redacted support bundle.',
          status: response.status,
          causeClass: response.status === 403 ? 'permission' : 'server',
        });
        return;
      }
      const bundle = (await response.json()) as unknown;
      triggerJsonDownload(`zenvora-support-bundle-${activeTenantId}.json`, bundle);
      setBundleNotice('Redacted support bundle downloaded.');
    } catch (err) {
      setBundleError({
        message: err instanceof Error ? err.message : 'Network error generating support bundle.',
        causeClass: 'network',
      });
    } finally {
      setBundleLoading(false);
    }
  };

  const filteredTerms = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return dictionary.glossary.terms;
    }
    return dictionary.glossary.terms.filter(
      (entry) =>
        entry.term.toLowerCase().includes(q) ||
        entry.plainName.toLowerCase().includes(q) ||
        entry.definition.toLowerCase().includes(q) ||
        entry.technicalNote.toLowerCase().includes(q),
    );
  }, [dictionary.glossary.terms, query]);

  const filteredGuides = useMemo(() => {
    const q = guideQuery.trim().toLowerCase();
    if (!q) {
      if (focusedSectionSlug) {
        const match = guideSections.find((s) => s.id === focusedSectionSlug);
        if (match) {
          return [match, ...guideSections.filter((s) => s.id !== focusedSectionSlug)];
        }
      }
      return guideSections;
    }
    return guideSections.filter(
      (section) =>
        section.title.toLowerCase().includes(q) ||
        section.summary.toLowerCase().includes(q) ||
        section.keywords.some((kw) => kw.toLowerCase().includes(q)) ||
        section.paragraphs.some((p) => p.toLowerCase().includes(q)) ||
        section.steps.some((step) => step.toLowerCase().includes(q)),
    );
  }, [guideQuery, focusedSectionSlug, guideSections]);

  const filteredFaqItems = useMemo(() => {
    const q = guideQuery.trim().toLowerCase();
    if (!q) return faqItems;
    return faqItems.filter(
      (item) =>
        item.question.toLowerCase().includes(q) ||
        item.answer.toLowerCase().includes(q) ||
        item.keywords.some((kw) => kw.toLowerCase().includes(q)),
    );
  }, [guideQuery, faqItems]);

  const focusedSectionObj = focusedSectionSlug
    ? guideSections.find((s) => s.id === focusedSectionSlug) ?? null
    : null;

  return (
    <div {...stylex.props(styles.page)}>
      <PageHeader
        title={t('pages.help.title')}
        description={t('pages.help.description')}
        secondaryControls={
          <div {...stylex.props(styles.headerControls)}>
            <Badge tone="neutral">{`v${APP_VERSION}`}</Badge>
            <div role="tablist" aria-label={t('pages.help.title')} {...stylex.props(styles.tabs)}>
              <Button
                type="button"
                role="tab"
                aria-selected={activeSection === 'glossary'}
                variant={activeSection === 'glossary' ? 'primary' : 'secondary'}
                onClick={() => handleSelectSection('glossary')}
              >
                {t('help.tabs.glossary')}
              </Button>
              <Button
                type="button"
                role="tab"
                aria-selected={activeSection === 'scope'}
                variant={activeSection === 'scope' ? 'primary' : 'secondary'}
                onClick={() => handleSelectSection('scope')}
              >
                {t('help.tabs.scope')}
              </Button>
              <Button
                type="button"
                role="tab"
                aria-selected={activeSection === 'guides'}
                variant={activeSection === 'guides' ? 'primary' : 'secondary'}
                onClick={() => handleSelectSection('guides')}
              >
                {t('help.tabs.guides')}
              </Button>
              <Button
                type="button"
                role="tab"
                aria-selected={activeSection === 'changelog'}
                variant={activeSection === 'changelog' ? 'primary' : 'secondary'}
                onClick={() => handleSelectSection('changelog')}
              >
                {t('help.tabs.changelog')}
              </Button>
              <Button
                type="button"
                role="tab"
                aria-selected={activeSection === 'support'}
                variant={activeSection === 'support' ? 'primary' : 'secondary'}
                onClick={() => handleSelectSection('support')}
              >
                {t('help.tabs.support')}
              </Button>
              <Button
                type="button"
                role="tab"
                aria-selected={activeSection === 'status'}
                variant={activeSection === 'status' ? 'primary' : 'secondary'}
                onClick={() => handleSelectSection('status')}
              >
                {t('help.tabs.status')}
              </Button>
            </div>
          </div>
        }
      />

      {activeSection === 'glossary' ? (
        <section aria-label={t('help.tabs.glossary')}>
          <div {...stylex.props(styles.searchRow)}>
            <Input
              type="search"
              aria-label={t('glossary.searchPlaceholder')}
              placeholder={t('glossary.searchPlaceholder')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              {...stylex.props(styles.searchInput)}
            />
            <Badge tone="neutral">
              {filteredTerms.length} / {dictionary.glossary.terms.length}
            </Badge>
          </div>

          {filteredTerms.length === 0 ? (
            <Card>
              <p {...stylex.props(styles.emptyState)}>{t('glossary.emptyState')}</p>
            </Card>
          ) : (
            <div {...stylex.props(styles.termGrid)}>
              {filteredTerms.map((entry) => (
                <Card key={entry.term}>
                  <div {...stylex.props(styles.termHeader)}>
                    <h3 {...stylex.props(styles.termTitle)}>{entry.term}</h3>
                    <Badge tone="neutral">{entry.plainName}</Badge>
                  </div>
                  <p {...stylex.props(styles.termDef)}>{entry.definition}</p>
                  <p {...stylex.props(styles.termNote)}>{entry.technicalNote}</p>
                </Card>
              ))}
            </div>
          )}
        </section>
      ) : null}

      {activeSection === 'scope' ? (
        <section aria-label={t('help.tabs.scope')} {...stylex.props(styles.page)}>
          <Card>
            <h3 {...stylex.props(styles.sectionHeading)}>
              {t('scope.title', { product: brand.name })}
            </h3>
            <p {...stylex.props(styles.tagline)}>{brand.tagline}</p>
          </Card>

          <div {...stylex.props(styles.scopeGrid)}>
            <Card>
              <h3 {...stylex.props(styles.sectionHeading)}>{t('scope.promisesTitle')}</h3>
              <ul {...stylex.props(styles.list)}>
                {dictionary.scope.promises.map((item) => (
                  <li key={item.title}>
                    <div {...stylex.props(styles.listItemTitle)}>{item.title}</div>
                    <p {...stylex.props(styles.listItemDesc)}>{item.description}</p>
                  </li>
                ))}
              </ul>
            </Card>

            <Card>
              <h3 {...stylex.props(styles.sectionHeading)}>{t('scope.nonGoalsTitle')}</h3>
              <ul {...stylex.props(styles.list)}>
                {dictionary.scope.nonGoals.map((item) => (
                  <li key={item.title}>
                    <div {...stylex.props(styles.listItemTitle)}>{item.title}</div>
                    <p {...stylex.props(styles.listItemDesc)}>{item.description}</p>
                  </li>
                ))}
              </ul>
            </Card>
          </div>
        </section>
      ) : null}

      {activeSection === 'guides' ? (
        <section aria-label={t('help.tabs.guides')}>
          {store ? (
            <div {...stylex.props(styles.quickActionsCard)}>
              <Card>
                <h3 {...stylex.props(styles.sectionHeading)}>Onboarding & Quick Actions</h3>
                <p {...stylex.props(styles.termDef)}>
                  Re-open the welcome screen, restart the 60-second product tour, show the setup
                  checklist on Home, or explore safely with sample data.
                </p>
                <div {...stylex.props(styles.quickActionsRow)}>
                  <Button
                    type="button"
                    variant="primary"
                    onClick={() => store.dispatch(startTour())}
                  >
                    {t('onboarding.welcome.tourCta')}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      store.dispatch(reopenWelcome());
                      navigate('/home');
                    }}
                  >
                    Re-open Welcome screen
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      store.dispatch(reopenChecklist());
                      navigate('/home');
                    }}
                  >
                    Show Setup checklist
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      store.dispatch(setDataMode(dataMode === 'demo' ? 'live' : 'demo'));
                    }}
                  >
                    {dataMode === 'demo' ? 'Exit sample data' : t('onboarding.welcome.sampleDataCta')}
                  </Button>
                </div>
              </Card>
            </div>
          ) : null}

          <div {...stylex.props(styles.searchRow)}>
            <Input
              type="search"
              aria-label="Search documentation..."
              placeholder="Search documentation..."
              value={guideQuery}
              onChange={(e) => setGuideQuery(e.target.value)}
              {...stylex.props(styles.searchInput)}
            />
            <Badge tone="neutral">
              {filteredGuides.length} / {guideSections.length} topics
            </Badge>
          </div>

          <div {...stylex.props(styles.topicPills)} aria-label="Help topics">
            {guideSections.map((section) => (
              <Button
                key={section.id}
                type="button"
                variant={focusedSectionSlug === section.id ? 'primary' : 'secondary'}
                onClick={() => handleJumpGuideTopic(section.id)}
              >
                {section.title}
              </Button>
            ))}
          </div>

          {focusedSectionObj && !guideQuery.trim() ? (
            <div {...stylex.props(styles.focusedBanner)}>
              <span {...stylex.props(styles.termDef)}>
                Showing guide section: <strong>{focusedSectionObj.title}</strong>
              </span>
              <Button type="button" variant="secondary" onClick={handleClearFocusedSection}>
                Clear focus
              </Button>
            </div>
          ) : null}

          {filteredGuides.length === 0 && filteredFaqItems.length === 0 ? (
            <Card>
              <p {...stylex.props(styles.emptyState)}>
                No offline documentation topics match your search.
              </p>
            </Card>
          ) : (
            <div {...stylex.props(styles.termGrid)}>
              {filteredGuides.map((guide) => {
                const isFocused = focusedSectionSlug === guide.id;
                return (
                  <div
                    key={guide.id}
                    id={`guide-${guide.id}`}
                    data-focused={isFocused ? 'true' : 'false'}
                    {...(isFocused ? stylex.props(styles.focusedCard) : {})}
                  >
                    <Card>
                      <div {...stylex.props(styles.termHeader)}>
                        <h3 {...stylex.props(styles.termTitle)}>{guide.title}</h3>
                        <Badge tone={isFocused ? 'ok' : 'neutral'}>{guide.id}</Badge>
                      </div>
                      <p {...stylex.props(styles.termDef)}>{guide.summary}</p>
                      {guide.paragraphs.map((paragraph) => (
                        <p key={paragraph} {...stylex.props(styles.listItemDesc)}>
                          {paragraph}
                        </p>
                      ))}
                      {guide.steps.length > 0 ? (
                        <ol {...stylex.props(styles.compactList)}>
                          {guide.steps.map((step) => (
                            <li key={step}>{step}</li>
                          ))}
                        </ol>
                      ) : null}
                      <a href={guide.relatedRoute} {...stylex.props(styles.guideLink)}>
                        {guide.relatedLabel}
                      </a>
                    </Card>
                  </div>
                );
              })}
            </div>
          )}

          {filteredFaqItems.length > 0 ? (
            <div {...stylex.props(styles.faqStack)}>
              <h3 {...stylex.props(styles.sectionHeading)}>Frequently Asked Questions</h3>
              <div {...stylex.props(styles.termGrid)}>
                {filteredFaqItems.map((faq) => (
                  <Card key={faq.id}>
                    <h4 {...stylex.props(styles.termTitle)}>{faq.question}</h4>
                    <p {...stylex.props(styles.listItemDesc)}>{faq.answer}</p>
                  </Card>
                ))}
              </div>
            </div>
          ) : null}

          <div {...stylex.props(styles.faqStack)}>
            <h3 {...stylex.props(styles.sectionHeading)}>{t('help.guides.title')}</h3>
            <div {...stylex.props(styles.termGrid)}>
              {dictionary.help.guides.items.map((guide) => (
                <Card key={guide.title}>
                  <h4 {...stylex.props(styles.termTitle)}>{guide.title}</h4>
                  <p {...stylex.props(styles.termDef)}>{guide.description}</p>
                  <a href={guide.href} {...stylex.props(styles.guideLink)}>
                    {guide.cta}
                  </a>
                </Card>
              ))}
            </div>
          </div>
        </section>
      ) : null}

      {activeSection === 'changelog' ? (
        <section aria-label={t('help.tabs.changelog')} {...stylex.props(styles.changelogStack)}>
          {CHANGELOG_RELEASES.map((release) => (
            <Card key={release.version}>
              <div {...stylex.props(styles.termHeader)}>
                <h3 {...stylex.props(styles.termTitle)}>
                  {release.version} — {release.codename}
                </h3>
                <Badge tone="neutral">{release.date}</Badge>
              </div>
              <p {...stylex.props(styles.termDef)}>{release.summary}</p>
              {release.categories.map((cat) => (
                <div key={cat.label}>
                  <div {...stylex.props(styles.categoryLabel)}>{cat.label}</div>
                  <ul {...stylex.props(styles.compactList)}>
                    {cat.items.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </Card>
          ))}
        </section>
      ) : null}

      {activeSection === 'support' ? (
        <section aria-label={t('help.tabs.support')} {...stylex.props(styles.supportGrid)}>
          <Card>
            <h3 {...stylex.props(styles.sectionHeading)}>Send Feedback (Local-First)</h3>
            <p {...stylex.props(styles.termDef)}>
              Feedback is saved locally in your browser per workspace with zero external network
              calls. Export JSON to share with your internal platform team.
            </p>
            <form onSubmit={handleFeedbackSubmit} {...stylex.props(styles.formStack)}>
              <label {...stylex.props(styles.fieldLabel)}>
                Category
                <Select
                  aria-label="Feedback category"
                  value={feedbackCategory}
                  onChange={(e) => setFeedbackCategory(e.target.value as FeedbackCategory)}
                >
                  <option value="Bug">Bug</option>
                  <option value="UX">UX</option>
                  <option value="Feature">Feature</option>
                  <option value="Docs">Docs</option>
                </Select>
              </label>
              <label {...stylex.props(styles.fieldLabel)}>
                Message
                <textarea
                  aria-label="Feedback message"
                  placeholder="Describe what worked, what felt unclear, or what broke..."
                  value={feedbackMessage}
                  onChange={(e) => setFeedbackMessage(e.target.value)}
                  {...stylex.props(styles.textarea)}
                />
              </label>
              <div {...stylex.props(styles.quickActionsRow)}>
                <Button type="submit" variant="primary" disabled={!feedbackMessage.trim()}>
                  Save feedback locally
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={feedbackEntries.length === 0}
                  onClick={() =>
                    triggerJsonDownload(
                      `zenvora-feedback-${activeTenantId}.json`,
                      feedbackEntries,
                    )
                  }
                >
                  Export feedback (JSON)
                </Button>
              </div>
              {feedbackNotice ? (
                <p role="status" {...stylex.props(styles.termDef)}>
                  {feedbackNotice}
                </p>
              ) : null}
            </form>

            {feedbackEntries.length > 0 ? (
              <div {...stylex.props(styles.faqStack)}>
                <h4 {...stylex.props(styles.termTitle)}>
                  Saved feedback ({feedbackEntries.length})
                </h4>
                <ul {...stylex.props(styles.compactList)}>
                  {feedbackEntries.map((item) => (
                    <li key={item.id}>
                      <strong>[{item.category}]</strong> {item.message} ({item.route})
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </Card>

          <div {...stylex.props(styles.page)}>
            <Card>
              <h3 {...stylex.props(styles.sectionHeading)}>Version & Workspace Context</h3>
              <dl {...stylex.props(styles.metaList)}>
                <dt {...stylex.props(styles.metaTerm)}>Product</dt>
                <dd {...stylex.props(styles.metaValue)}>{brand.name}</dd>
                <dt {...stylex.props(styles.metaTerm)}>App version</dt>
                <dd {...stylex.props(styles.metaValue)}>{APP_VERSION}</dd>
                <dt {...stylex.props(styles.metaTerm)}>Workspace</dt>
                <dd {...stylex.props(styles.metaValue)}>{activeTenantId}</dd>
                <dt {...stylex.props(styles.metaTerm)}>Role</dt>
                <dd {...stylex.props(styles.metaValue)}>{role}</dd>
                <dt {...stylex.props(styles.metaTerm)}>Current route</dt>
                <dd {...stylex.props(styles.metaValue)}>{location.pathname}</dd>
                <dt {...stylex.props(styles.metaTerm)}>Locale</dt>
                <dd {...stylex.props(styles.metaValue)}>
                  {typeof navigator !== 'undefined' ? navigator.language : 'en-US'}
                </dd>
              </dl>
            </Card>

            <Card>
              <h3 {...stylex.props(styles.sectionHeading)}>Support Bundle</h3>
              <p {...stylex.props(styles.termDef)}>
                Diagnostics bundles automatically redact tokens, passwords, and connection secrets
                before export.
              </p>
              {role === 'admin' && token ? (
                <div {...stylex.props(styles.quickActionsRow)}>
                  <Button
                    type="button"
                    variant="primary"
                    disabled={bundleLoading}
                    onClick={() => void handleDownloadSupportBundle()}
                  >
                    {bundleLoading ? 'Generating bundle...' : 'Download redacted support bundle'}
                  </Button>
                </div>
              ) : (
                <p {...stylex.props(styles.listItemDesc)}>
                  Only workspace administrators can generate a redacted support bundle. Ask an
                  admin to export one from{' '}
                  <a href="#/admin/settings" {...stylex.props(styles.guideLink)}>
                    Settings &amp; License
                  </a>
                  .
                </p>
              )}
              {bundleNotice ? (
                <p role="status" {...stylex.props(styles.listItemDesc)}>
                  {bundleNotice}
                </p>
              ) : null}
              {bundleError ? (
                <div {...stylex.props(styles.quickActionsRow)}>
                  <ErrorPanel error={bundleError} title="Support bundle failed" />
                </div>
              ) : null}
            </Card>
          </div>
        </section>
      ) : null}

      {activeSection === 'status' ? (
        <section aria-label={t('help.tabs.status')} {...stylex.props(styles.page)}>
          <Card>
            <div {...stylex.props(styles.statusHeader)}>
              <div>
                <h3 {...stylex.props(styles.sectionHeading)}>How it works</h3>
                <p {...stylex.props(styles.termDef)}>
                  Interactive end-to-end architecture bound to live workspace component health.
                </p>
              </div>
              {dataMode === 'demo' ? (
                <Badge tone="warn">Demo sample</Badge>
              ) : statusData ? (
                <StatusPill
                  tone={statusToPillTone(statusData.overall_status)}
                  label={`Pipeline: ${statusData.overall_status}`}
                />
              ) : null}
            </div>

            <div {...stylex.props(styles.archFlowGrid)} data-testid="how-it-works-diagram">
              {ARCHITECTURE_STAGES.map((stage) => {
                const resolved = statusData
                  ? resolveStageStatus(statusData.components, stage.componentIds)
                  : { status: null, matched: [] };
                const isSelected = selectedArchStageId === stage.id;
                return (
                  <button
                    key={stage.id}
                    type="button"
                    data-testid={`arch-stage-${stage.id}`}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedArchStageId(stage.id)}
                    {...stylex.props(
                      styles.archStageCard,
                      isSelected ? styles.archStageCardSelected : false,
                    )}
                  >
                    <div {...stylex.props(styles.archStageHeader)}>
                      <span {...stylex.props(styles.archStageStep)}>{stage.step}</span>
                      {dataMode === 'demo' ? (
                        <Badge tone="warn">Demo sample</Badge>
                      ) : resolved.status ? (
                        <StatusPill
                          tone={statusToPillTone(resolved.status)}
                          label={resolved.status}
                        />
                      ) : (
                        <Badge tone="neutral">Live check pending</Badge>
                      )}
                    </div>
                    <h4 {...stylex.props(styles.archStageTitle)}>{stage.title}</h4>
                    <p {...stylex.props(styles.archStageDesc)}>{stage.summary}</p>
                  </button>
                );
              })}
            </div>

            {(() => {
              const activeStage =
                ARCHITECTURE_STAGES.find((s) => s.id === selectedArchStageId) ??
                ARCHITECTURE_STAGES[0];
              const resolved = statusData
                ? resolveStageStatus(statusData.components, activeStage.componentIds)
                : { status: null, matched: [] };
              return (
                <div {...stylex.props(styles.archDetailBox)} data-testid="arch-stage-detail">
                  <div {...stylex.props(styles.archStageHeader)}>
                    <h4 {...stylex.props(styles.archStageTitle)}>
                      {activeStage.step}
                    </h4>
                    {dataMode === 'demo' ? (
                      <Badge tone="warn">Demo sample</Badge>
                    ) : resolved.status ? (
                      <StatusPill
                        tone={statusToPillTone(resolved.status)}
                        label={resolved.status}
                      />
                    ) : null}
                  </div>
                  <p {...stylex.props(styles.archStageDesc)}>{activeStage.detail}</p>
                  {resolved.matched.length > 0 ? (
                    <p {...stylex.props(styles.termNote)}>
                      Bound probes:{' '}
                      {resolved.matched.map((c) => `${c.name} (${c.status})`).join(' · ')}
                    </p>
                  ) : null}
                </div>
              );
            })()}
          </Card>

          <Card>
            <div {...stylex.props(styles.statusHeader)}>
              <div>
                <h3 {...stylex.props(styles.sectionHeading)}>Workspace System Status</h3>
                <p {...stylex.props(styles.termDef)}>
                  Live component reachability for PostgreSQL, ClickHouse, Valkey, and Ingestion.
                </p>
              </div>
              <div {...stylex.props(styles.headerControls)}>
                {statusData ? (
                  <StatusPill
                    tone={statusToPillTone(statusData.overall_status)}
                    label={`Overall: ${statusData.overall_status}`}
                  />
                ) : null}
                <Button
                  type="button"
                  variant="secondary"
                  disabled={statusLoading || !token || dataMode === 'demo'}
                  onClick={() => void fetchWorkspaceStatus()}
                >
                  {statusLoading ? 'Refreshing...' : 'Refresh status'}
                </Button>
              </div>
            </div>
          </Card>

          {!token || dataMode === 'demo' ? (
            <Card>
              <p {...stylex.props(styles.termDef)}>
                {dataMode === 'demo'
                  ? 'System Status requires Live mode. Exit sample data to check real workspace component reachability.'
                  : 'Sign in to check live workspace component status.'}
              </p>
            </Card>
          ) : null}

          {statusError ? (
            <ErrorPanel
              error={statusError}
              title="Workspace status unavailable"
              onRetry={() => void fetchWorkspaceStatus()}
            />
          ) : null}

          {statusData ? (
            <>
              <div {...stylex.props(styles.termGrid)}>
                {statusData.components.map((component) => (
                  <Card key={component.id}>
                    <div {...stylex.props(styles.termHeader)}>
                      <h4 {...stylex.props(styles.termTitle)}>{component.name}</h4>
                      <StatusPill
                        tone={statusToPillTone(component.status)}
                        label={component.status}
                      />
                    </div>
                    <p {...stylex.props(styles.termDef)}>{component.detail}</p>
                  </Card>
                ))}
              </div>
              <p {...stylex.props(styles.termNote)}>
                Last checked: {new Date(statusData.checked_at).toLocaleString()} · API version: {statusData.version}
              </p>
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
