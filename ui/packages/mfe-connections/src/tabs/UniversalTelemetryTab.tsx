import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  DataTable,
  Drawer,
  EmptyState,
  Input,
  paginateArray,
  Select,
  StatusPill,
  TechnicalDetails,
  type ColumnDef,
  type ToastItem,
} from '@zenvora/design-system';
import { ApiError, openHelpDrawer, useAppDispatch, useAppSelector } from '@zenvora/shell';
import {
  deletePollTarget,
  deleteProfile,
  fetchProfiles,
  seedPresetProfiles,
  testProfileMapping,
  upsertJsonEndpoint,
  upsertPollTarget,
  upsertProfile,
  type AuthConfig,
  type JsonIngestEndpoint,
  type LabelBudget,
  type MappingProfile,
  type MappingRule,
  type PaginationConfig,
  type PollTarget,
  type ProfileTestResult,
  type VendorFamily,
} from '../connectionsApi';
import {
  setJsonEndpoints,
  setPollTargets,
  setProfiles,
  setSelectedProfileId,
} from '../connectionsSlice';
import { connectionsStyles } from '../connections.stylex';
import {
  createDemoConnectionsDataset,
  getSamplePayloadForProfile,
} from '../demoFixtures';
import {
  previewMappingRulesLocally,
  validateEndpointUrl,
  validateSecretRef,
} from '../validation';
import { AllowPrivateField } from '../components/AllowPrivateField';
import { SecretRefField } from '../components/SecretRefField';

const EMPTY_PROFILES: MappingProfile[] = [];
const EMPTY_TARGETS: PollTarget[] = [];
const EMPTY_ENDPOINTS: JsonIngestEndpoint[] = [];

const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/;

const DEFAULT_RULE: MappingRule = {
  array_path: 'metrics',
  metric_name: 'custom.queue.depth',
  unit: 'count',
  kind: 'gauge',
  value_expr: 'depth',
  timestamp_path: 'ts',
  labels: { queue: 'name' },
};

const DEFAULT_BUDGET: LabelBudget = {
  max_labels: 16,
  max_value_bytes: 128,
};

export interface UniversalTelemetryTabProps {
  onNotify: (toast: Omit<ToastItem, 'id'>) => void;
}

function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

type SamplePickerSlot = 'array_path' | 'value_expr' | 'timestamp_path' | 'label';

interface ExtractedJsonPaths {
  arrayPaths: string[];
  leafPaths: Array<{ path: string; preview: string }>;
  parseError: string | null;
}

const MAX_EXTRACTED_PATHS = 100;

function extractPathFromRoot(obj: unknown, dotPath: string): unknown {
  if (!dotPath.trim()) return obj;
  let cur: unknown = obj;
  for (const part of dotPath.split('.')) {
    if (cur !== null && typeof cur === 'object' && !Array.isArray(cur)) {
      cur = (cur as Record<string, unknown>)[part];
    } else if (Array.isArray(cur) && /^\d+$/.test(part)) {
      cur = cur[Number.parseInt(part, 10)];
    } else {
      return undefined;
    }
  }
  return cur;
}

function extractSampleJsonPaths(rawJson: string, activeArrayPath: string): ExtractedJsonPaths {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      arrayPaths: [],
      leafPaths: [],
      parseError: 'Sample JSON has a syntax error — check for missing quotes or commas.',
    };
  }

  const arrayPaths: string[] = [];
  const collectArrays = (node: unknown, prefix: string, depth: number) => {
    if (arrayPaths.length >= MAX_EXTRACTED_PATHS || depth > 6 || node === null || typeof node !== 'object') {
      return;
    }
    if (Array.isArray(node)) {
      if (prefix) {
        arrayPaths.push(prefix);
      }
      if (node.length > 0) {
        collectArrays(node[0], prefix, depth + 1);
      }
      return;
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (arrayPaths.length >= MAX_EXTRACTED_PATHS) break;
      const next = prefix ? `${prefix}.${k}` : k;
      collectArrays(v, next, depth + 1);
    }
  };
  collectArrays(parsed, '', 0);

  const leafPaths: Array<{ path: string; preview: string }> = [];
  const arrayTarget = activeArrayPath.trim()
    ? extractPathFromRoot(parsed, activeArrayPath.trim())
    : undefined;
  const leafRoot =
    Array.isArray(arrayTarget) && arrayTarget.length > 0 ? arrayTarget[0] : parsed;

  const collectLeaves = (node: unknown, prefix: string, depth: number) => {
    if (arrayPaths.length + leafPaths.length >= MAX_EXTRACTED_PATHS || depth > 6) {
      return;
    }
    if (node === null || typeof node !== 'object') {
      if (prefix) {
        leafPaths.push({
          path: prefix,
          preview: String(node).slice(0, 32),
        });
      }
      return;
    }
    if (Array.isArray(node)) {
      if (node.length > 0 && typeof node[0] === 'object' && node[0] !== null) {
        collectLeaves(node[0], prefix, depth + 1);
      }
      return;
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (arrayPaths.length + leafPaths.length >= MAX_EXTRACTED_PATHS) break;
      const next = prefix ? `${prefix}.${k}` : k;
      collectLeaves(v, next, depth + 1);
    }
  };
  collectLeaves(leafRoot, '', 0);

  return { arrayPaths, leafPaths, parseError: null };
}

export function UniversalTelemetryTab({ onNotify }: UniversalTelemetryTabProps) {
  const dispatch = useAppDispatch();
  const token = useAppSelector((s) => s.auth.token);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const activeTenantId = useAppSelector((s) => s.uiShell.activeTenantId);
  const profiles = useAppSelector((s) => s.connections?.profiles ?? EMPTY_PROFILES);
  const selectedProfileId = useAppSelector(
    (s) => s.connections?.selectedProfileId ?? null,
  );
  const pollTargets = useAppSelector((s) => s.connections?.pollTargets ?? EMPTY_TARGETS);
  const jsonEndpoints = useAppSelector(
    (s) => s.connections?.jsonEndpoints ?? EMPTY_ENDPOINTS,
  );
  const requestEpoch = useAppSelector((s) => s.connections?.requestEpoch ?? 0);

  const epochRef = useRef(requestEpoch);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    epochRef.current = requestEpoch;
  }, [requestEpoch]);
  useEffect(() => {
    epochRef.current += 1;
    abortRef.current?.abort();
    return () => {
      abortRef.current?.abort();
    };
  }, [dataMode, activeTenantId]);

  const [isNewDraft, setIsNewDraft] = useState(false);
  const [name, setName] = useState('');
  const [vendorFamily, setVendorFamily] = useState<VendorFamily>('custom_json');
  const [description, setDescription] = useState('');
  const [authConfig, setAuthConfig] = useState<AuthConfig>({ type: 'none' });
  const [paginationConfig, setPaginationConfig] = useState<PaginationConfig>({
    type: 'none',
    max_pages: 10,
  });
  const [mappingRules, setMappingRules] = useState<MappingRule[]>([DEFAULT_RULE]);
  const [labelBudget, setLabelBudget] = useState<LabelBudget>(DEFAULT_BUDGET);

  const [rulesMode, setRulesMode] = useState<'builder' | 'raw'>('builder');
  const [rawRulesText, setRawRulesText] = useState(() => formatJson([DEFAULT_RULE]));
  const [rawRulesError, setRawRulesError] = useState<string | null>(null);

  const [sampleJsonText, setSampleJsonText] = useState(() =>
    formatJson(getSamplePayloadForProfile({ name: 'custom_json', vendor_family: 'custom_json' })),
  );
  const [pickerSlot, setPickerSlot] = useState<SamplePickerSlot>('value_expr');
  const [pickerRuleIdx, setPickerRuleIdx] = useState(0);
  const [testResult, setTestResult] = useState<ProfileTestResult | null>(null);
  const [studioError, setStudioError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Poll target drawer state
  const [showAllTargets, setShowAllTargets] = useState(false);
  const [targetDrawerOpen, setTargetDrawerOpen] = useState(false);
  const [targetSiteId, setTargetSiteId] = useState('default');
  const [targetIdInput, setTargetIdInput] = useState('');
  const [targetProfileId, setTargetProfileId] = useState('');
  const [targetBaseUrl, setTargetBaseUrl] = useState('');
  const [targetEndpointPath, setTargetEndpointPath] = useState('/');
  const [targetIntervalSec, setTargetIntervalSec] = useState('30');
  const [targetSecretRef, setTargetSecretRef] = useState('');
  const [targetAllowPrivate, setTargetAllowPrivate] = useState(false);
  const [targetEnabled, setTargetEnabled] = useState(true);
  const [targetFormError, setTargetFormError] = useState<string | null>(null);

  // JSON push endpoint quick-create state
  const [endpointSlug, setEndpointSlug] = useState('');
  const [endpointProfileId, setEndpointProfileId] = useState('');
  const [endpointError, setEndpointError] = useState<string | null>(null);

  const selectedProfile = useMemo(
    () => profiles.find((p) => p.id === selectedProfileId) ?? null,
    [profiles, selectedProfileId],
  );

  const loadProfileIntoEditor = (prof: MappingProfile) => {
    setIsNewDraft(false);
    setName(prof.name);
    setVendorFamily(prof.vendor_family);
    setDescription(prof.description ?? '');
    setAuthConfig(prof.auth_config ?? { type: 'none' });
    setPaginationConfig(prof.pagination_config ?? { type: 'none', max_pages: 10 });
    const rules =
      Array.isArray(prof.mapping_rules) && prof.mapping_rules.length > 0
        ? prof.mapping_rules
        : [DEFAULT_RULE];
    setMappingRules(rules);
    setRawRulesText(formatJson(rules));
    setRawRulesError(null);
    setLabelBudget(prof.label_budget ?? DEFAULT_BUDGET);
    setSampleJsonText(formatJson(getSamplePayloadForProfile(prof)));
    setTestResult(null);
    setStudioError(null);
  };

  useEffect(() => {
    if (isNewDraft) {
      return;
    }
    if (selectedProfile) {
      loadProfileIntoEditor(selectedProfile);
    } else if (profiles.length > 0) {
      dispatch(setSelectedProfileId(profiles[0].id));
    }
  }, [selectedProfile, profiles, isNewDraft, dispatch]);

  useEffect(() => {
    if (!endpointProfileId && selectedProfileId) {
      setEndpointProfileId(selectedProfileId);
    }
  }, [selectedProfileId, endpointProfileId]);

  const currentMaxLabels = useMemo(
    () =>
      mappingRules.reduce(
        (max, rule) => Math.max(max, Object.keys(rule.labels ?? {}).length),
        0,
      ),
    [mappingRules],
  );
  const budgetMaxLabels = Math.min(Math.max(labelBudget.max_labels || 16, 1), 16);
  const budgetMaxBytes = Math.min(Math.max(labelBudget.max_value_bytes || 128, 16), 128);
  const budgetRatioPct = Math.min(100, Math.round((currentMaxLabels / budgetMaxLabels) * 100));

  const safePickerRuleIdx = Math.min(pickerRuleIdx, Math.max(mappingRules.length - 1, 0));
  const activePickerRule = mappingRules[safePickerRuleIdx] ?? DEFAULT_RULE;
  const extractedSample = useMemo(
    () => extractSampleJsonPaths(sampleJsonText, activePickerRule.array_path ?? ''),
    [sampleJsonText, activePickerRule.array_path],
  );

  const handlePickSamplePath = (path: string) => {
    const idx = safePickerRuleIdx;
    if (pickerSlot === 'array_path') {
      updateRule(idx, { array_path: path });
    } else if (pickerSlot === 'value_expr') {
      updateRule(idx, { value_expr: path });
    } else if (pickerSlot === 'timestamp_path') {
      updateRule(idx, { timestamp_path: path });
    } else {
      const existingLabels = activePickerRule.labels ?? {};
      if (Object.keys(existingLabels).length >= budgetMaxLabels) {
        setStudioError(`Cannot add label "${path}": label budget is capped at ${budgetMaxLabels} labels.`);
        return;
      }
      const rawKey = path.split('.').pop() ?? 'label';
      const labelKey = rawKey.toLowerCase().replace(/[^a-z0-9_]/g, '_') || 'label';
      updateRule(idx, {
        labels: { ...existingLabels, [labelKey]: path },
      });
    }
    setStudioError(null);
  };

  const visibleTargets = useMemo(() => {
    if (showAllTargets || !selectedProfileId) {
      return pollTargets;
    }
    return pollTargets.filter((t) => t.profile_id === selectedProfileId);
  }, [pollTargets, selectedProfileId, showAllTargets]);

  const handleSelectProfile = (nextId: string) => {
    if (!nextId) {
      handleNewDraft();
      return;
    }
    setIsNewDraft(false);
    dispatch(setSelectedProfileId(nextId));
    const found = profiles.find((p) => p.id === nextId);
    if (found) {
      loadProfileIntoEditor(found);
    }
  };

  const handleNewDraft = () => {
    setIsNewDraft(true);
    dispatch(setSelectedProfileId(null));
    setName('');
    setVendorFamily('custom_json');
    setDescription('');
    setAuthConfig({ type: 'none' });
    setPaginationConfig({ type: 'none', max_pages: 10 });
    setMappingRules([{ ...DEFAULT_RULE, labels: { ...DEFAULT_RULE.labels } }]);
    setRawRulesText(formatJson([DEFAULT_RULE]));
    setRawRulesError(null);
    setLabelBudget({ ...DEFAULT_BUDGET });
    setSampleJsonText(
      formatJson(getSamplePayloadForProfile({ name: 'custom_json', vendor_family: 'custom_json' })),
    );
    setTestResult(null);
    setStudioError(null);
  };

  const handleRulesModeToggle = (nextMode: 'builder' | 'raw') => {
    if (nextMode === 'raw') {
      setRawRulesText(formatJson(mappingRules));
      setRawRulesError(null);
      setRulesMode('raw');
      return;
    }
    if (rawRulesError) {
      return;
    }
    setRulesMode('builder');
  };

  const handleRawRulesChange = (text: string) => {
    setRawRulesText(text);
    try {
      const parsed: unknown = JSON.parse(text);
      if (!Array.isArray(parsed) || parsed.length === 0) {
        setRawRulesError('Raw JSON rules must be a non-empty JSON array of MappingRule objects');
        return;
      }
      setMappingRules(parsed as MappingRule[]);
      setRawRulesError(null);
    } catch (err) {
      setRawRulesError(err instanceof Error ? err.message : 'Invalid JSON syntax');
    }
  };

  const updateRule = (idx: number, patch: Partial<MappingRule>) => {
    setMappingRules((prev) =>
      prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)),
    );
  };

  const handleSaveProfile = async () => {
    setStudioError(null);
    if (!name.trim()) {
      setStudioError('Profile name is required');
      return;
    }
    if (rawRulesError || mappingRules.length === 0) {
      setStudioError(rawRulesError ?? 'At least one mapping rule is required');
      return;
    }

    const input = {
      name: name.trim(),
      vendor_family: vendorFamily,
      description: description.trim(),
      auth_config: authConfig,
      pagination_config: paginationConfig,
      mapping_rules: mappingRules,
      label_budget: {
        max_labels: budgetMaxLabels,
        max_value_bytes: budgetMaxBytes,
      },
    };

    if (dataMode === 'demo') {
      const existing = profiles.find((p) => p.name === input.name || p.id === selectedProfileId);
      const saved: MappingProfile = existing
        ? { ...existing, ...input, version: (existing.version ?? 1) + 1 }
        : { id: `demo-prof-${Date.now()}`, ...input, version: 1, is_builtin: false };
      const next = existing
        ? profiles.map((p) => (p.id === existing.id ? saved : p))
        : [...profiles, saved];
      setIsNewDraft(false);
      dispatch(setProfiles(next));
      dispatch(setSelectedProfileId(saved.id));
      onNotify({ title: 'Demo profile saved', description: saved.name, tone: 'ok' });
      return;
    }

    const capturedEpoch = epochRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusyAction('save');
    try {
      const saved = await upsertProfile(input, token, controller.signal);
      const fullProfiles = await fetchProfiles(token, controller.signal);
      if (controller.signal.aborted || epochRef.current !== capturedEpoch) {
        return;
      }
      setIsNewDraft(false);
      dispatch(setProfiles(fullProfiles));
      const matched = fullProfiles.find((p) => p.id === saved.id || p.name === saved.name);
      dispatch(setSelectedProfileId(matched?.id ?? saved.id));
      onNotify({ title: 'Mapping profile saved', description: input.name, tone: 'ok' });
    } catch (err) {
      if (controller.signal.aborted || epochRef.current !== capturedEpoch) {
        return;
      }
      setStudioError(err instanceof Error ? err.message : 'Failed to save mapping profile');
    } finally {
      if (epochRef.current === capturedEpoch) {
        setBusyAction(null);
      }
    }
  };

  const handleSeedPresets = async () => {
    setStudioError(null);
    if (dataMode === 'demo') {
      const demoProfiles = createDemoConnectionsDataset().profiles;
      setIsNewDraft(false);
      dispatch(setProfiles(demoProfiles));
      if (demoProfiles[0]) {
        dispatch(setSelectedProfileId(demoProfiles[0].id));
        loadProfileIntoEditor(demoProfiles[0]);
      }
      onNotify({ title: '5 vendor presets loaded', tone: 'ok' });
      return;
    }

    const capturedEpoch = epochRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusyAction('seed');
    try {
      await seedPresetProfiles(token, controller.signal);
      // seed-presets returns summary rows without mapping_rules/label_budget — re-fetch full list
      const fullProfiles = await fetchProfiles(token, controller.signal);
      if (controller.signal.aborted || epochRef.current !== capturedEpoch) {
        return;
      }
      setIsNewDraft(false);
      dispatch(setProfiles(fullProfiles));
      if (fullProfiles[0]) {
        dispatch(setSelectedProfileId(fullProfiles[0].id));
        loadProfileIntoEditor(fullProfiles[0]);
      }
      onNotify({
        title: '5 Built-In Presets seeded',
        description: fullProfiles[0]?.name,
        tone: 'ok',
      });
    } catch (err) {
      if (controller.signal.aborted || epochRef.current !== capturedEpoch) {
        return;
      }
      setStudioError(err instanceof Error ? err.message : 'Failed to seed preset profiles');
    } finally {
      if (epochRef.current === capturedEpoch) {
        setBusyAction(null);
      }
    }
  };

  const handleDeleteProfile = async () => {
    if (!selectedProfileId) return;
    setStudioError(null);

    if (dataMode === 'demo') {
      const next = profiles.filter((p) => p.id !== selectedProfileId);
      dispatch(setProfiles(next));
      dispatch(setSelectedProfileId(next[0]?.id ?? null));
      onNotify({ title: 'Demo profile deleted', tone: 'ok' });
      return;
    }

    const capturedEpoch = epochRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusyAction('delete');
    try {
      await deleteProfile(selectedProfileId, token, controller.signal);
      if (controller.signal.aborted || epochRef.current !== capturedEpoch) {
        return;
      }
      const next = profiles.filter((p) => p.id !== selectedProfileId);
      dispatch(setProfiles(next));
      dispatch(setSelectedProfileId(next[0]?.id ?? null));
      onNotify({ title: 'Mapping profile deleted', tone: 'ok' });
    } catch (err) {
      if (controller.signal.aborted || epochRef.current !== capturedEpoch) {
        return;
      }
      setStudioError(err instanceof Error ? err.message : 'Failed to delete profile');
    } finally {
      if (epochRef.current === capturedEpoch) {
        setBusyAction(null);
      }
    }
  };

  const handleDryRunTest = async () => {
    setStudioError(null);
    if (rawRulesError || mappingRules.length === 0) {
      setStudioError(rawRulesError ?? 'At least one mapping rule is required');
      return;
    }
    let parsedSample: unknown;
    try {
      parsedSample = JSON.parse(sampleJsonText);
    } catch (err) {
      setStudioError(
        `Invalid Sample JSON: ${err instanceof Error ? err.message : 'parse error'}`,
      );
      return;
    }

    if (dataMode === 'demo') {
      const localResult = previewMappingRulesLocally(
        mappingRules,
        { max_labels: budgetMaxLabels, max_value_bytes: budgetMaxBytes },
        parsedSample,
      );
      setTestResult(localResult);
      return;
    }

    const capturedEpoch = epochRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusyAction('test');
    try {
      const res = await testProfileMapping(
        {
          mapping_rules: mappingRules,
          label_budget: { max_labels: budgetMaxLabels, max_value_bytes: budgetMaxBytes },
          sample_payload: parsedSample,
        },
        token,
        controller.signal,
      );
      if (controller.signal.aborted || epochRef.current !== capturedEpoch) {
        return;
      }
      setTestResult(res);
    } catch (err) {
      if (controller.signal.aborted || epochRef.current !== capturedEpoch) {
        return;
      }
      setStudioError(err instanceof Error ? err.message : 'Dry-run test failed');
    } finally {
      if (epochRef.current === capturedEpoch) {
        setBusyAction(null);
      }
    }
  };

  const openAddTargetDrawer = () => {
    setTargetSiteId('default');
    setTargetIdInput('');
    setTargetProfileId(selectedProfileId ?? profiles[0]?.id ?? '');
    setTargetBaseUrl('');
    setTargetEndpointPath('/');
    setTargetIntervalSec('30');
    setTargetSecretRef('');
    setTargetAllowPrivate(false);
    setTargetEnabled(true);
    setTargetFormError(null);
    setTargetDrawerOpen(true);
  };

  const handleSaveTarget = async (e: FormEvent) => {
    e.preventDefault();
    setTargetFormError(null);
    if (!targetIdInput.trim()) {
      setTargetFormError('Target ID is required');
      return;
    }
    if (!targetProfileId) {
      setTargetFormError('Select a Mapping Profile for this Poll Target');
      return;
    }
    const urlErr = validateEndpointUrl(targetBaseUrl, { allowedSchemes: ['http', 'https'] });
    if (urlErr) {
      setTargetFormError(urlErr);
      return;
    }
    const secErr = validateSecretRef(targetSecretRef);
    if (secErr) {
      setTargetFormError(secErr);
      return;
    }
    const parsedInterval = Number.parseInt(targetIntervalSec, 10);
    if (!Number.isFinite(parsedInterval) || parsedInterval < 5 || parsedInterval > 86400) {
      setTargetFormError('Interval must be between 5 and 86400 seconds');
      return;
    }

    const payload = {
      site_id: targetSiteId.trim() || 'default',
      target_id: targetIdInput.trim(),
      profile_id: targetProfileId,
      base_url: targetBaseUrl.trim(),
      endpoint_path: targetEndpointPath.trim() || '/',
      secret_ref: targetSecretRef.trim(),
      allow_private: targetAllowPrivate,
      interval_sec: parsedInterval,
      enabled: targetEnabled,
    };

    if (dataMode === 'demo') {
      const created: PollTarget = { id: `demo-target-${Date.now()}`, ...payload };
      dispatch(setPollTargets([...pollTargets, created]));
      setTargetDrawerOpen(false);
      onNotify({ title: 'Demo poll target added', description: created.target_id, tone: 'ok' });
      return;
    }

    const capturedEpoch = epochRef.current;
    setBusyAction('target');
    try {
      const created = await upsertPollTarget(payload, token);
      if (epochRef.current !== capturedEpoch) return;
      dispatch(setPollTargets([...pollTargets.filter((t) => t.id !== created.id), created]));
      setTargetDrawerOpen(false);
      onNotify({ title: 'Poll target saved', description: created.target_id, tone: 'ok' });
    } catch (err) {
      if (epochRef.current !== capturedEpoch) return;
      setTargetFormError(
        err instanceof ApiError || err instanceof Error ? err.message : 'Failed to save poll target',
      );
    } finally {
      if (epochRef.current === capturedEpoch) {
        setBusyAction(null);
      }
    }
  };

  const handleDeleteTarget = async (target: PollTarget) => {
    if (dataMode === 'demo') {
      dispatch(setPollTargets(pollTargets.filter((t) => t.id !== target.id)));
      onNotify({ title: 'Demo poll target removed', description: target.target_id, tone: 'ok' });
      return;
    }
    const capturedEpoch = epochRef.current;
    setBusyAction(`del-target-${target.id}`);
    try {
      await deletePollTarget(target.id, token);
      if (epochRef.current !== capturedEpoch) return;
      dispatch(setPollTargets(pollTargets.filter((t) => t.id !== target.id)));
      onNotify({ title: 'Poll target deleted', description: target.target_id, tone: 'ok' });
    } catch (err) {
      if (epochRef.current !== capturedEpoch) return;
      setStudioError(err instanceof Error ? err.message : 'Failed to delete poll target');
    } finally {
      if (epochRef.current === capturedEpoch) {
        setBusyAction(null);
      }
    }
  };

  const handleCreateJsonEndpoint = async (e: FormEvent) => {
    e.preventDefault();
    setEndpointError(null);
    const trimmedSlug = endpointSlug.trim();
    if (!SLUG_RE.test(trimmedSlug)) {
      setEndpointError('Slug must match ^[a-z0-9][a-z0-9_-]*$');
      return;
    }
    const payload = {
      slug: trimmedSlug,
      profile_id: endpointProfileId || selectedProfileId || null,
      enabled: true,
    };

    if (dataMode === 'demo') {
      const created: JsonIngestEndpoint = { id: `demo-json-${Date.now()}`, ...payload };
      dispatch(
        setJsonEndpoints([
          ...jsonEndpoints.filter((ep) => ep.slug !== created.slug),
          created,
        ]),
      );
      setEndpointSlug('');
      onNotify({ title: 'JSON push endpoint created', description: created.slug, tone: 'ok' });
      return;
    }

    const capturedEpoch = epochRef.current;
    setBusyAction('endpoint');
    try {
      const created = await upsertJsonEndpoint(payload, token);
      if (epochRef.current !== capturedEpoch) return;
      dispatch(
        setJsonEndpoints([
          ...jsonEndpoints.filter((ep) => ep.id !== created.id && ep.slug !== created.slug),
          created,
        ]),
      );
      setEndpointSlug('');
      onNotify({ title: 'JSON push endpoint saved', description: created.slug, tone: 'ok' });
    } catch (err) {
      if (epochRef.current !== capturedEpoch) return;
      setEndpointError(err instanceof Error ? err.message : 'Failed to create JSON endpoint');
    } finally {
      if (epochRef.current === capturedEpoch) {
        setBusyAction(null);
      }
    }
  };

  const handleCopyIngestUrl = async (slug: string) => {
    const path = `/api/v1/ingest/json/${slug}`;
    if (!navigator.clipboard?.writeText) {
      onNotify({ title: 'Clipboard API unavailable', description: path, tone: 'warn' });
      return;
    }
    try {
      await navigator.clipboard.writeText(path);
      onNotify({ title: 'Ingest URL copied', description: path, tone: 'ok' });
    } catch {
      onNotify({ title: 'Failed to copy URL', description: path, tone: 'warn' });
    }
  };

  return (
    <div {...stylex.props(connectionsStyles.stack)}>
      <Card>
        <div {...stylex.props(connectionsStyles.toolbar)}>
          <div>
            <h2 {...stylex.props(connectionsStyles.title)}>Custom data sources</h2>
            <p {...stylex.props(connectionsStyles.fieldHint)}>
              Ingest custom JSON payloads, OTLP streams, and Prometheus metrics with click-to-map rules.
            </p>
          </div>
          <Badge tone="neutral">Custom JSON · OTLP · Prometheus</Badge>
        </div>
      </Card>

      <Card>
        <div {...stylex.props(connectionsStyles.toolbar)}>
          <div {...stylex.props(connectionsStyles.actions)}>
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Mapping Profile</span>
              <Select
                aria-label="Mapping Profile"
                value={isNewDraft ? '' : selectedProfileId ?? ''}
                onChange={(e) => handleSelectProfile(e.target.value)}
                disabled={busyAction !== null}
              >
                <option value="">-- New Custom Profile --</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.vendor_family})
                  </option>
                ))}
              </Select>
            </label>
          </div>
          <div {...stylex.props(connectionsStyles.actions)}>
            <Button
              type="button"
              variant="secondary"
              disabled={busyAction !== null}
              onClick={handleNewDraft}
            >
              New Profile
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={busyAction !== null}
              onClick={() => void handleSeedPresets()}
            >
              Seed 5 Built-In Presets
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={busyAction !== null}
              onClick={() => void handleSaveProfile()}
            >
              Save Profile
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={busyAction !== null || !selectedProfileId}
              onClick={() => void handleDeleteProfile()}
            >
              Delete Profile
            </Button>
          </div>
        </div>
        {studioError ? (
          <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
            {studioError}
          </div>
        ) : null}
      </Card>

      <div {...stylex.props(connectionsStyles.splitStudio)}>
        <Card>
          <div {...stylex.props(connectionsStyles.formStack)}>
            <div {...stylex.props(connectionsStyles.toolbar)}>
              <h3 {...stylex.props(connectionsStyles.sectionTitle)}>Profile &amp; Mapping Rules</h3>
              <div {...stylex.props(connectionsStyles.actions)}>
                <Button
                  type="button"
                  variant={rulesMode === 'builder' ? 'primary' : 'secondary'}
                  onClick={() => handleRulesModeToggle('builder')}
                >
                  Rule Builder
                </Button>
                <Button
                  type="button"
                  variant={rulesMode === 'raw' ? 'primary' : 'secondary'}
                  onClick={() => handleRulesModeToggle('raw')}
                >
                  Raw JSON Rules
                </Button>
              </div>
            </div>

            <div {...stylex.props(connectionsStyles.formGrid)}>
              <label {...stylex.props(connectionsStyles.fieldLabel)}>
                <span>Profile Name</span>
                <Input
                  aria-label="Profile Name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="dmtf-redfish-volume-metrics"
                />
              </label>
              <label {...stylex.props(connectionsStyles.fieldLabel)}>
                <span>Vendor Family</span>
                <Select
                  aria-label="Vendor Family"
                  value={vendorFamily}
                  onChange={(e) => setVendorFamily(e.target.value as VendorFamily)}
                >
                  <option value="redfish">redfish</option>
                  <option value="hitachi_ops_center">hitachi_ops_center</option>
                  <option value="netapp_ontap">netapp_ontap</option>
                  <option value="switch_rest">switch_rest</option>
                  <option value="custom_json">custom_json</option>
                </Select>
              </label>
            </div>

            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Description</span>
              <Input
                aria-label="Profile Description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Vendor telemetry extraction profile"
              />
            </label>

            <div {...stylex.props(connectionsStyles.formGrid)}>
              <label {...stylex.props(connectionsStyles.fieldLabel)}>
                <span>Auth Type</span>
                <Select
                  aria-label="Auth Type"
                  value={authConfig.type}
                  onChange={(e) =>
                    setAuthConfig({ ...authConfig, type: e.target.value as AuthConfig['type'] })
                  }
                >
                  <option value="none">none</option>
                  <option value="basic">basic</option>
                  <option value="bearer_static">bearer_static</option>
                  <option value="oauth2_client_credentials">oauth2_client_credentials</option>
                  <option value="session_login">session_login</option>
                </Select>
              </label>
              <label {...stylex.props(connectionsStyles.fieldLabel)}>
                <span>Pagination Type</span>
                <Select
                  aria-label="Pagination Type"
                  value={paginationConfig.type}
                  onChange={(e) =>
                    setPaginationConfig({
                      ...paginationConfig,
                      type: e.target.value as PaginationConfig['type'],
                    })
                  }
                >
                  <option value="none">none</option>
                  <option value="offset">offset</option>
                  <option value="cursor">cursor</option>
                  <option value="next_link">next_link</option>
                </Select>
              </label>
              <label {...stylex.props(connectionsStyles.fieldLabel)}>
                <span>Max Pages (1..100)</span>
                <Input
                  aria-label="Max Pages"
                  type="number"
                  min={1}
                  max={100}
                  value={String(paginationConfig.max_pages ?? 10)}
                  onChange={(e) => {
                    const n = Math.min(100, Math.max(1, Number.parseInt(e.target.value, 10) || 1));
                    setPaginationConfig({ ...paginationConfig, max_pages: n });
                  }}
                />
              </label>
            </div>

            {authConfig.type === 'session_login' ? (
              <div {...stylex.props(connectionsStyles.formGrid)}>
                <label {...stylex.props(connectionsStyles.fieldLabel)}>
                  <span>Login Path</span>
                  <Input
                    aria-label="Login Path"
                    value={authConfig.login_path ?? ''}
                    onChange={(e) => setAuthConfig({ ...authConfig, login_path: e.target.value })}
                    placeholder="/rest/login"
                  />
                </label>
                <label {...stylex.props(connectionsStyles.fieldLabel)}>
                  <span>Token JSON Path</span>
                  <Input
                    aria-label="Token JSON Path"
                    value={authConfig.token_gjson_path ?? ''}
                    onChange={(e) =>
                      setAuthConfig({ ...authConfig, token_gjson_path: e.target.value })
                    }
                    placeholder="token"
                  />
                </label>
              </div>
            ) : null}

            {rulesMode === 'raw' ? (
              <div {...stylex.props(connectionsStyles.formStack)}>
                <label {...stylex.props(connectionsStyles.fieldLabel)}>
                  <span>Raw JSON Rules</span>
                  <textarea
                    aria-label="Raw JSON Rules"
                    value={rawRulesText}
                    onChange={(e) => handleRawRulesChange(e.target.value)}
                    {...stylex.props(connectionsStyles.textarea)}
                  />
                </label>
                {rawRulesError ? (
                  <p role="alert" {...stylex.props(connectionsStyles.fieldError)}>
                    {rawRulesError}
                  </p>
                ) : null}
              </div>
            ) : (
              <div {...stylex.props(connectionsStyles.formStack)}>
                {mappingRules.map((rule, idx) => (
                  <Card key={`rule-${idx}`}>
                    <div {...stylex.props(connectionsStyles.formStack)}>
                      <div {...stylex.props(connectionsStyles.toolbar)}>
                        <Badge tone="neutral">Rule #{idx + 1}</Badge>
                        {mappingRules.length > 1 ? (
                          <Button
                            type="button"
                            variant="danger"
                            onClick={() =>
                              setMappingRules((prev) => prev.filter((_, i) => i !== idx))
                            }
                          >
                            Remove Rule
                          </Button>
                        ) : null}
                      </div>
                      <div {...stylex.props(connectionsStyles.formGrid)}>
                        <label {...stylex.props(connectionsStyles.fieldLabel)}>
                          <span>Metric Name</span>
                          <Input
                            aria-label={`Rule ${idx + 1} Metric Name`}
                            value={rule.metric_name}
                            onChange={(e) => updateRule(idx, { metric_name: e.target.value })}
                          />
                        </label>
                        <label {...stylex.props(connectionsStyles.fieldLabel)}>
                          <span>Kind</span>
                          <Select
                            aria-label={`Rule ${idx + 1} Kind`}
                            value={rule.kind}
                            onChange={(e) =>
                              updateRule(idx, { kind: e.target.value as 'gauge' | 'counter' })
                            }
                          >
                            <option value="gauge">gauge</option>
                            <option value="counter">counter</option>
                          </Select>
                        </label>
                        <label {...stylex.props(connectionsStyles.fieldLabel)}>
                          <span>Unit</span>
                          <Input
                            aria-label={`Rule ${idx + 1} Unit`}
                            value={rule.unit}
                            onChange={(e) => updateRule(idx, { unit: e.target.value })}
                          />
                        </label>
                        <label {...stylex.props(connectionsStyles.fieldLabel)}>
                          <span>Array Path</span>
                          <Input
                            aria-label={`Rule ${idx + 1} Array Path`}
                            value={rule.array_path}
                            onChange={(e) => updateRule(idx, { array_path: e.target.value })}
                          />
                        </label>
                        <label {...stylex.props(connectionsStyles.fieldLabel)}>
                          <span>Timestamp Path</span>
                          <Input
                            aria-label={`Rule ${idx + 1} Timestamp Path`}
                            value={rule.timestamp_path}
                            onChange={(e) => updateRule(idx, { timestamp_path: e.target.value })}
                          />
                        </label>
                      </div>
                      {/* [HUMAN REVIEW] T-32-12: value_expr is evaluated server-side inside cel-go sandbox (cost limit 10,000, <=16 labels, <=128B/value) */}
                      <TechnicalDetails
                        summary="Advanced (CEL expression)"
                        hideSummary="Hide Advanced"
                      >
                        <div {...stylex.props(connectionsStyles.formStack)}>
                          <label {...stylex.props(connectionsStyles.fieldLabel)}>
                            <span>Value Expr (CEL)</span>
                            <Input
                              aria-label={`Rule ${idx + 1} Value Expr`}
                              value={rule.value_expr}
                              onChange={(e) => updateRule(idx, { value_expr: e.target.value })}
                            />
                          </label>
                          <p {...stylex.props(connectionsStyles.fieldHint)}>
                            Click-to-map sets a field path automatically. Custom CEL expressions are bounded server-side (cost cap 10,000; max {budgetMaxLabels} labels, {budgetMaxBytes}B/value).
                          </p>
                        </div>
                      </TechnicalDetails>
                      <div {...stylex.props(connectionsStyles.formStack)}>
                        <div {...stylex.props(connectionsStyles.toolbar)}>
                          <span {...stylex.props(connectionsStyles.fieldHint)}>
                            Labels ({Object.keys(rule.labels ?? {}).length} / {budgetMaxLabels})
                          </span>
                          <Button
                            type="button"
                            variant="secondary"
                            onClick={() => {
                              const nextKey = `label_${Object.keys(rule.labels ?? {}).length + 1}`;
                              updateRule(idx, {
                                labels: { ...(rule.labels ?? {}), [nextKey]: 'name' },
                              });
                            }}
                          >
                            Add Label
                          </Button>
                        </div>
                        {Object.entries(rule.labels ?? {}).map(([lk, lv], lIdx) => (
                          <div key={`lbl-${idx}-${lIdx}`} {...stylex.props(connectionsStyles.actions)}>
                            <Input
                              aria-label={`Rule ${idx + 1} Label Key ${lIdx + 1}`}
                              value={lk}
                              onChange={(e) => {
                                const entries = Object.entries(rule.labels ?? {});
                                entries[lIdx] = [e.target.value, lv];
                                updateRule(idx, { labels: Object.fromEntries(entries) });
                              }}
                            />
                            <Input
                              aria-label={`Rule ${idx + 1} Label Path ${lIdx + 1}`}
                              value={lv}
                              onChange={(e) => {
                                const entries = Object.entries(rule.labels ?? {});
                                entries[lIdx] = [lk, e.target.value];
                                updateRule(idx, { labels: Object.fromEntries(entries) });
                              }}
                            />
                            <Button
                              type="button"
                              variant="secondary"
                              onClick={() => {
                                const entries = Object.entries(rule.labels ?? {}).filter(
                                  (_, i) => i !== lIdx,
                                );
                                updateRule(idx, { labels: Object.fromEntries(entries) });
                              }}
                            >
                              Remove
                            </Button>
                          </div>
                        ))}
                      </div>
                    </div>
                  </Card>
                ))}
                <div>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() =>
                      setMappingRules((prev) => [
                        ...prev,
                        { ...DEFAULT_RULE, labels: { ...DEFAULT_RULE.labels } },
                      ])
                    }
                  >
                    Add Rule
                  </Button>
                </div>
              </div>
            )}
          </div>
        </Card>

        <Card>
          <div {...stylex.props(connectionsStyles.formStack)}>
            <div {...stylex.props(connectionsStyles.toolbar)}>
              <h3 {...stylex.props(connectionsStyles.sectionTitle)}>Dry-Run Sandbox &amp; Budget</h3>
              <div {...stylex.props(connectionsStyles.actions)}>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    setSampleJsonText(
                      formatJson(
                        getSamplePayloadForProfile(
                          selectedProfile ?? { name, vendor_family: vendorFamily },
                        ),
                      ),
                    )
                  }
                >
                  Load Preset Sample
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  disabled={busyAction !== null}
                  onClick={() => void handleDryRunTest()}
                >
                  Run Dry-Run Test
                </Button>
              </div>
            </div>

            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Sample JSON Payload</span>
              <textarea
                aria-label="Sample JSON Payload"
                value={sampleJsonText}
                onChange={(e) => setSampleJsonText(e.target.value)}
                {...stylex.props(connectionsStyles.textarea)}
              />
            </label>

            <div {...stylex.props(connectionsStyles.formStack)}>
              <div {...stylex.props(connectionsStyles.toolbar)}>
                <strong {...stylex.props(connectionsStyles.sectionTitle)}>Sample Field Picker</strong>
                <div {...stylex.props(connectionsStyles.actions)}>
                  {mappingRules.length > 1 ? (
                    <Select
                      aria-label="Target Rule for Field Picker"
                      value={String(safePickerRuleIdx)}
                      onChange={(e) => setPickerRuleIdx(Number.parseInt(e.target.value, 10) || 0)}
                    >
                      {mappingRules.map((_, rIdx) => (
                        <option key={`pick-rule-${rIdx}`} value={String(rIdx)}>
                          Rule #{rIdx + 1}
                        </option>
                      ))}
                    </Select>
                  ) : null}
                  <Select
                    aria-label="Target Mapping Slot"
                    value={pickerSlot}
                    onChange={(e) => setPickerSlot(e.target.value as SamplePickerSlot)}
                  >
                    <option value="array_path">Array Path</option>
                    <option value="value_expr">Value Field</option>
                    <option value="timestamp_path">Timestamp Field</option>
                    <option value="label">Add Label</option>
                  </Select>
                </div>
              </div>

              {extractedSample.parseError ? (
                <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
                  {extractedSample.parseError}
                </div>
              ) : (
                <div {...stylex.props(connectionsStyles.jsonTreeContainer)}>
                  {pickerSlot === 'array_path' ? (
                    extractedSample.arrayPaths.length > 0 ? (
                      <div {...stylex.props(connectionsStyles.actions)}>
                        {extractedSample.arrayPaths.map((p) => (
                          <button
                            key={`arr-${p}`}
                            type="button"
                            onClick={() => handlePickSamplePath(p)}
                            {...stylex.props(connectionsStyles.jsonFieldButton)}
                          >
                            {p}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <span {...stylex.props(connectionsStyles.fieldHint)}>
                        No array paths detected in sample JSON. Leave Array Path blank for top-level objects.
                      </span>
                    )
                  ) : extractedSample.leafPaths.length > 0 ? (
                    <div {...stylex.props(connectionsStyles.actions)}>
                      {extractedSample.leafPaths.map((item) => (
                        <button
                          key={`leaf-${item.path}`}
                          type="button"
                          onClick={() => handlePickSamplePath(item.path)}
                          {...stylex.props(connectionsStyles.jsonFieldButton)}
                        >
                          <span>{item.path}</span>
                          <span {...stylex.props(connectionsStyles.fieldHint)}>({item.preview})</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <span {...stylex.props(connectionsStyles.fieldHint)}>
                      No leaf fields found. Check Array Path or paste a valid JSON object/array.
                    </span>
                  )}
                </div>
              )}
            </div>

            <div {...stylex.props(connectionsStyles.formStack)}>
              <div {...stylex.props(connectionsStyles.toolbar)}>
                <span {...stylex.props(connectionsStyles.itemMeta)}>
                  Label Budget: {currentMaxLabels} / {budgetMaxLabels} labels · &lt;= {budgetMaxBytes}B per value
                </span>
                <Badge tone={currentMaxLabels > budgetMaxLabels ? 'warn' : 'ok'}>
                  {currentMaxLabels > budgetMaxLabels ? 'Over Budget' : 'Within Cap'}
                </Badge>
              </div>
              <div
                role="progressbar"
                aria-label="Label budget usage"
                aria-valuenow={currentMaxLabels}
                aria-valuemin={0}
                aria-valuemax={budgetMaxLabels}
                {...stylex.props(connectionsStyles.budgetBar)}
              >
                <div
                  style={{
                    width: `${budgetRatioPct}%`,
                    height: '100%',
                    backgroundColor: currentMaxLabels > budgetMaxLabels ? '#f59e0b' : '#22c55e',
                  }}
                />
              </div>
            </div>

            {testResult ? (
              <div {...stylex.props(connectionsStyles.formStack)}>
                {testResult.warnings.length > 0 ? (
                  <div {...stylex.props(connectionsStyles.warningNote)}>
                    {testResult.warnings.map((w, idx) => (
                      <div key={`warn-${idx}`}>{w}</div>
                    ))}
                  </div>
                ) : null}
                <DataTable
                  label="Dry-Run Extracted Samples"
                  columns={
                    [
                      {
                        accessorKey: 'metric_name',
                        header: 'Metric',
                        cell: ({ row }) => (
                          <span {...stylex.props(connectionsStyles.monoCell)}>
                            {row.original.metric_name}
                          </span>
                        ),
                      },
                      { accessorKey: 'kind', header: 'Kind' },
                      {
                        id: 'value',
                        header: 'Value',
                        accessorFn: (s) => `${s.value} ${s.unit}`,
                        cell: ({ row }) => (
                          <span {...stylex.props(connectionsStyles.monoCell)}>
                            {row.original.value} {row.original.unit}
                          </span>
                        ),
                      },
                      {
                        id: 'labels',
                        header: 'Labels',
                        accessorFn: (s) =>
                          Object.entries(s.labels)
                            .map(([k, v]) => `${k}=${v}`)
                            .join(', '),
                        cell: ({ row }) => (
                          <span {...stylex.props(connectionsStyles.monoCell)}>
                            {Object.entries(row.original.labels)
                              .map(([k, v]) => `${k}=${v}`)
                              .join(', ')}
                          </span>
                        ),
                      },
                    ] satisfies ColumnDef<(typeof testResult.samples)[number]>[]
                  }
                  queryKey={['ut-dryrun-samples', testResult.samples.length]}
                  fetchPage={(page) =>
                    Promise.resolve(paginateArray(testResult.samples, page, 25))
                  }
                  initialPage={paginateArray(testResult.samples, 0, 25)}
                  height={280}
                  initialSkeletonRows={8}
                  emptyMessage="Dry-Run produced 0 samples for this payload."
                />
              </div>
            ) : (
              <EmptyState
                icon="metrics"
                title="No dry-run preview yet"
                description="Click Run Dry-Run Test to preview extracted metrics and label budget before saving."
                secondaryAction={
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => dispatch(openHelpDrawer('connections'))}
                  >
                    Learn more
                  </Button>
                }
              />
            )}
          </div>
        </Card>
      </div>

      <Card>
        <div {...stylex.props(connectionsStyles.formStack)}>
          <div {...stylex.props(connectionsStyles.toolbar)}>
            <h3 {...stylex.props(connectionsStyles.sectionTitle)}>Poll Targets</h3>
            <div {...stylex.props(connectionsStyles.actions)}>
              <label {...stylex.props(connectionsStyles.checkboxRow)}>
                <input
                  type="checkbox"
                  aria-label="Show all targets"
                  checked={showAllTargets}
                  onChange={(e) => setShowAllTargets(e.target.checked)}
                />
                <span>Show all targets</span>
              </label>
              <Button type="button" variant="primary" onClick={openAddTargetDrawer}>
                Add Poll Target
              </Button>
            </div>
          </div>

          <DataTable
            label="Poll Targets"
            columns={
              [
                {
                  id: 'site_target',
                  header: 'Site / Target',
                  accessorFn: (t) => `${t.site_id} / ${t.target_id}`,
                  cell: ({ row }) => (
                    <span {...stylex.props(connectionsStyles.monoCell)}>
                      {row.original.site_id} / {row.original.target_id}
                    </span>
                  ),
                },
                {
                  id: 'endpoint',
                  header: 'Endpoint',
                  accessorFn: (t) => `${t.base_url}${t.endpoint_path}`,
                  cell: ({ row }) => (
                    <span {...stylex.props(connectionsStyles.monoCell)}>
                      {row.original.base_url}
                      {row.original.endpoint_path}
                    </span>
                  ),
                },
                {
                  accessorKey: 'interval_sec',
                  header: 'Interval',
                  cell: ({ row }) => (
                    <span {...stylex.props(connectionsStyles.monoCell)}>
                      {row.original.interval_sec}s
                    </span>
                  ),
                },
                {
                  id: 'network',
                  header: 'Network',
                  accessorFn: (t) => (t.allow_private ? 'Private Allowed' : 'Public Only'),
                  cell: ({ row }) => (
                    <StatusPill
                      tone={row.original.allow_private ? 'warn' : 'ok'}
                      label={row.original.allow_private ? 'Private Allowed' : 'Public Only'}
                    />
                  ),
                },
                {
                  id: 'state',
                  header: 'State',
                  accessorFn: (t) => (t.enabled ? 'Enabled' : 'Disabled'),
                  cell: ({ row }) => (
                    <StatusPill
                      tone={row.original.enabled ? 'ok' : 'neutral'}
                      label={row.original.enabled ? 'Enabled' : 'Disabled'}
                    />
                  ),
                },
                {
                  id: 'actions',
                  header: 'Actions',
                  enableSorting: false,
                  cell: ({ row }) => (
                    <Button
                      type="button"
                      variant="danger"
                      disabled={busyAction !== null}
                      onClick={() => void handleDeleteTarget(row.original)}
                    >
                      Delete
                    </Button>
                  ),
                },
              ] satisfies ColumnDef<(typeof visibleTargets)[number]>[]
            }
            queryKey={['ut-poll-targets', visibleTargets.length, busyAction ?? '']}
            fetchPage={(page) => Promise.resolve(paginateArray(visibleTargets, page, 25))}
            initialPage={paginateArray(visibleTargets, 0, 25)}
            height={320}
            initialSkeletonRows={8}
            getRowId={(t) => t.id}
            emptyMessage="No poll targets configured for the selected profile."
          />
        </div>
      </Card>

      <Card>
        <div {...stylex.props(connectionsStyles.formStack)}>
          <h3 {...stylex.props(connectionsStyles.sectionTitle)}>JSON Push Endpoints</h3>
          <form
            onSubmit={(e) => void handleCreateJsonEndpoint(e)}
            {...stylex.props(connectionsStyles.formGrid)}
          >
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Endpoint Slug</span>
              <Input
                aria-label="JSON Endpoint Slug"
                value={endpointSlug}
                onChange={(e) => setEndpointSlug(e.target.value)}
                placeholder="payments-queue-depth"
              />
            </label>
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Bound Profile</span>
              <Select
                aria-label="JSON Endpoint Profile"
                value={endpointProfileId}
                onChange={(e) => setEndpointProfileId(e.target.value)}
              >
                <option value="">(Unbound / Generic)</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </label>
            <div {...stylex.props(connectionsStyles.actions)}>
              <Button type="submit" variant="primary" disabled={busyAction !== null}>
                Create JSON Endpoint
              </Button>
            </div>
          </form>
          {endpointError ? (
            <p role="alert" {...stylex.props(connectionsStyles.fieldError)}>
              {endpointError}
            </p>
          ) : null}

          <DataTable
            label="JSON Push Endpoints"
            columns={
              [
                {
                  accessorKey: 'slug',
                  header: 'Slug',
                  cell: ({ row }) => (
                    <span {...stylex.props(connectionsStyles.monoCell)}>{row.original.slug}</span>
                  ),
                },
                {
                  id: 'bound_profile',
                  header: 'Bound Profile',
                  accessorFn: (ep) =>
                    profiles.find((p) => p.id === ep.profile_id)?.name ?? 'Generic',
                },
                {
                  id: 'ingest_path',
                  header: 'Gateway Ingest Path',
                  accessorFn: (ep) => `/api/v1/ingest/json/${ep.slug}`,
                  cell: ({ row }) => (
                    <span {...stylex.props(connectionsStyles.monoCell)}>
                      {`/api/v1/ingest/json/${row.original.slug}`}
                    </span>
                  ),
                },
                {
                  id: 'actions',
                  header: 'Actions',
                  enableSorting: false,
                  cell: ({ row }) => (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => void handleCopyIngestUrl(row.original.slug)}
                    >
                      Copy URL
                    </Button>
                  ),
                },
              ] satisfies ColumnDef<(typeof jsonEndpoints)[number]>[]
            }
            queryKey={['ut-json-endpoints', jsonEndpoints.length, profiles.length]}
            fetchPage={(page) => Promise.resolve(paginateArray(jsonEndpoints, page, 25))}
            initialPage={paginateArray(jsonEndpoints, 0, 25)}
            height={300}
            initialSkeletonRows={8}
            getRowId={(ep) => ep.id}
            emptyMessage="No JSON push endpoints registered."
          />
        </div>
      </Card>

      {targetDrawerOpen ? (
        <Drawer
          open={true}
          side="right"
          title="Add Poll Target"
          description="Register an HTTP/HTTPS JSON poll target bound to a mapping profile."
          onClose={() => {
            if (busyAction !== 'target') setTargetDrawerOpen(false);
          }}
          footer={
            <div {...stylex.props(connectionsStyles.actions)}>
              <Button
                type="button"
                variant="secondary"
                disabled={busyAction === 'target'}
                onClick={() => setTargetDrawerOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                form="poll-target-form"
                variant="primary"
                disabled={busyAction === 'target'}
              >
                Save Poll Target
              </Button>
            </div>
          }
        >
          <form
            id="poll-target-form"
            onSubmit={(e) => void handleSaveTarget(e)}
            {...stylex.props(connectionsStyles.formStack)}
          >
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Site ID</span>
              <Input
                aria-label="Poll Target Site ID"
                value={targetSiteId}
                onChange={(e) => setTargetSiteId(e.target.value)}
              />
            </label>
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Target ID</span>
              <Input
                aria-label="Poll Target ID"
                value={targetIdInput}
                onChange={(e) => setTargetIdInput(e.target.value)}
                placeholder="redfish-san-01"
              />
            </label>
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Mapping Profile</span>
              <Select
                aria-label="Poll Target Profile"
                value={targetProfileId}
                onChange={(e) => setTargetProfileId(e.target.value)}
              >
                <option value="">Select profile...</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </label>
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Base URL</span>
              <Input
                aria-label="Poll Target Base URL"
                value={targetBaseUrl}
                onChange={(e) => setTargetBaseUrl(e.target.value)}
                placeholder="https://redfish-san-01.corp.internal"
              />
            </label>
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Endpoint Path</span>
              <Input
                aria-label="Poll Target Endpoint Path"
                value={targetEndpointPath}
                onChange={(e) => setTargetEndpointPath(e.target.value)}
              />
            </label>
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Interval (seconds)</span>
              <Input
                aria-label="Poll Target Interval"
                type="number"
                min={5}
                max={86400}
                value={targetIntervalSec}
                onChange={(e) => setTargetIntervalSec(e.target.value)}
              />
            </label>
            <SecretRefField
              value={targetSecretRef}
              onChange={setTargetSecretRef}
              disabled={busyAction === 'target'}
            />
            <AllowPrivateField
              checked={targetAllowPrivate}
              onChange={setTargetAllowPrivate}
              disabled={busyAction === 'target'}
            />
            <label {...stylex.props(connectionsStyles.checkboxRow)}>
              <input
                type="checkbox"
                aria-label="Poll Target Enabled"
                checked={targetEnabled}
                onChange={(e) => setTargetEnabled(e.target.checked)}
              />
              <span>Enabled</span>
            </label>
            {targetFormError ? (
              <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
                {targetFormError}
              </div>
            ) : null}
          </form>
        </Drawer>
      ) : null}
    </div>
  );
}
