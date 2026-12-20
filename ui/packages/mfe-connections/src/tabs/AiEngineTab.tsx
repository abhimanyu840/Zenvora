import { useEffect, useState, type FormEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import {
  Button,
  Card,
  Input,
  Select,
  StatusPill,
  type ToastItem,
} from '@zenvora/design-system';
import { useAppDispatch, useAppSelector } from '@zenvora/shell';
import { upsertAiEngine, type AiProvider } from '../connectionsApi';
import { setAiEngine } from '../connectionsSlice';
import { connectionsStyles } from '../connections.stylex';
import { validateEndpointUrl, validateSecretRef } from '../validation';
import { AllowPrivateField } from '../components/AllowPrivateField';
import { SecretRefField } from '../components/SecretRefField';

export interface AiEngineTabProps {
  onNotify: (toast: Omit<ToastItem, 'id'>) => void;
}

export function AiEngineTab({ onNotify }: AiEngineTabProps) {
  const dispatch = useAppDispatch();
  const token = useAppSelector((s) => s.auth.token);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const aiEngine = useAppSelector((s) => s.connections?.aiEngine ?? null);

  const [provider, setProvider] = useState<AiProvider>(aiEngine?.provider ?? 'template');
  const [endpointUrl, setEndpointUrl] = useState(aiEngine?.endpoint_url ?? '');
  const [modelName, setModelName] = useState(aiEngine?.model_name ?? '');
  const [secretRef, setSecretRef] = useState(aiEngine?.secret_ref ?? '');
  const [allowPrivate, setAllowPrivate] = useState(false);
  const [piiMaskingEnabled, setPiiMaskingEnabled] = useState(
    aiEngine?.pii_masking_enabled ?? true,
  );
  const [ragEnabled, setRagEnabled] = useState(aiEngine?.rag_enabled ?? true);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!aiEngine) {
      return;
    }
    setProvider(aiEngine.provider);
    setEndpointUrl(aiEngine.endpoint_url ?? '');
    setModelName(aiEngine.model_name ?? '');
    setSecretRef(aiEngine.secret_ref ?? '');
    setAllowPrivate(false);
    setPiiMaskingEnabled(aiEngine.pii_masking_enabled ?? true);
    setRagEnabled(aiEngine.rag_enabled ?? true);
  }, [aiEngine]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const urlErr = validateEndpointUrl(endpointUrl, {
      allowedSchemes: ['http', 'https'],
      allowEmpty: provider === 'template',
    });
    if (urlErr) {
      setFormError(urlErr);
      return;
    }

    const secErr = validateSecretRef(secretRef);
    if (secErr) {
      setFormError(secErr);
      return;
    }

    const payload = {
      provider,
      endpoint_url: endpointUrl.trim(),
      model_name: modelName.trim(),
      secret_ref: secretRef.trim(),
      allow_private: allowPrivate,
      pii_masking_enabled: piiMaskingEnabled,
      rag_enabled: ragEnabled,
    };

    if (dataMode === 'demo') {
      dispatch(
        setAiEngine({
          ...payload,
          has_secret: payload.secret_ref !== '',
          updated_at: new Date().toISOString(),
        }),
      );
      onNotify({
        title: 'AI Engine configuration saved (Demo)',
        description: `Provider: ${payload.provider}`,
        tone: 'ok',
      });
      return;
    }

    setSaving(true);
    try {
      const updated = await upsertAiEngine(payload, token);
      dispatch(setAiEngine(updated));
      onNotify({
        title: 'AI Engine configuration saved',
        description: `Provider: ${updated.provider}`,
        tone: 'ok',
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save AI Engine configuration');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div role="tabpanel" aria-label="AI & LLM Engine" {...stylex.props(connectionsStyles.stack)}>
      <Card>
        <div {...stylex.props(connectionsStyles.toolbar)}>
          <div>
            <h3 {...stylex.props(connectionsStyles.sectionTitle)}>
              Air-Gapped AI &amp; LLM Engine
            </h3>
            <p {...stylex.props(connectionsStyles.itemMeta)}>
              Updated: {aiEngine?.updated_at ?? 'Not configured'}
            </p>
          </div>
          <StatusPill
            tone={aiEngine?.has_secret ? 'ok' : 'neutral'}
            label={aiEngine?.has_secret ? 'Secret Ref Set' : 'No Secret'}
          />
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} {...stylex.props(connectionsStyles.formStack)}>
          {formError ? (
            <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
              {formError}
            </div>
          ) : null}

          <div {...stylex.props(connectionsStyles.formGrid)}>
            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Provider</span>
              <Select
                aria-label="AI Provider"
                value={provider}
                disabled={saving}
                onChange={(e) => setProvider(e.target.value as AiProvider)}
              >
                <option value="vllm">vLLM (Air-Gapped GPU)</option>
                <option value="ollama">Ollama (Local Node)</option>
                <option value="template">Deterministic Template Fallback</option>
              </Select>
            </label>

            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Endpoint URL</span>
              <Input
                aria-label="AI Endpoint URL"
                value={endpointUrl}
                disabled={saving}
                onChange={(e) => setEndpointUrl(e.target.value)}
                placeholder="https://vllm-airgap.corp.internal:8000/v1"
              />
            </label>

            <label {...stylex.props(connectionsStyles.fieldLabel)}>
              <span>Model Name</span>
              <Input
                aria-label="Model Name"
                value={modelName}
                disabled={saving}
                onChange={(e) => setModelName(e.target.value)}
                placeholder="Qwen2.5-7B-Instruct"
              />
            </label>
          </div>

          <SecretRefField value={secretRef} onChange={setSecretRef} disabled={saving} />

          <AllowPrivateField checked={allowPrivate} onChange={setAllowPrivate} disabled={saving} />

          <label {...stylex.props(connectionsStyles.checkboxRow)}>
            <input
              type="checkbox"
              aria-label="Enable PII masking before LLM prompts"
              checked={piiMaskingEnabled}
              disabled={saving}
              onChange={(e) => setPiiMaskingEnabled(e.target.checked)}
            />
            <span>Enable PII masking before LLM prompts</span>
          </label>

          <label {...stylex.props(connectionsStyles.checkboxRow)}>
            <input
              type="checkbox"
              aria-label="Enable pgvector RAG context retrieval"
              checked={ragEnabled}
              disabled={saving}
              onChange={(e) => setRagEnabled(e.target.checked)}
            />
            <span>Enable pgvector RAG context retrieval</span>
          </label>

          <div {...stylex.props(connectionsStyles.actions)}>
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? 'Saving...' : 'Save AI Engine Config'}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
