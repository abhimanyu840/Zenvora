import { useContext, useEffect, useState } from 'react';
import { ReactReduxContext } from 'react-redux';
import * as stylex from '@stylexjs/stylex';
import { Button, Input, Select, TechnicalDetails } from '@zenvora/design-system';
import { useI18n } from '@zenvora/shell';
import { rotateSecretRef, type SecretRotateInput } from '../connectionsApi';
import { connectionsStyles } from '../connections.stylex';
import { detectSecretRefMode, validateSecretRef } from '../validation';

export type SecretRefMode = 'none' | 'vault' | 'env';

export interface SecretRefFieldProps {
  value: string;
  onChange: (nextValue: string) => void;
  disabled?: boolean;
  label?: string;
  availableRefs?: string[];
  resourceType?: SecretRotateInput['resource_type'];
  resourceId?: string;
  onRotated?: (nextRef: string) => void;
}

interface StoreSliceSnapshot {
  connections?: { secretRefs?: string[] };
  auth?: { token?: string };
}

export function SecretRefField({
  value,
  onChange,
  disabled = false,
  label = 'Credential Reference',
  availableRefs,
  resourceType,
  resourceId,
  onRotated,
}: SecretRefFieldProps) {
  const { t } = useI18n();
  const reduxCtx = useContext(ReactReduxContext);
  const [storeRefs, setStoreRefs] = useState<string[]>(() => {
    const state = reduxCtx?.store?.getState() as StoreSliceSnapshot | undefined;
    return state?.connections?.secretRefs ?? [];
  });
  const [mode, setMode] = useState<SecretRefMode>(() => detectSecretRefMode(value));
  const [rotateOpen, setRotateOpen] = useState(false);
  const [rotateValue, setRotateValue] = useState('');
  const [rotateError, setRotateError] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [rotateSuccess, setRotateSuccess] = useState(false);

  useEffect(() => {
    if (!reduxCtx?.store) {
      return;
    }
    const syncStore = () => {
      const state = reduxCtx.store.getState() as StoreSliceSnapshot | undefined;
      setStoreRefs(state?.connections?.secretRefs ?? []);
    };
    syncStore();
    return reduxCtx.store.subscribe(syncStore);
  }, [reduxCtx]);

  useEffect(() => {
    if (value.trim() !== '') {
      setMode(detectSecretRefMode(value));
    }
  }, [value]);

  const error = mode === 'none' ? null : validateSecretRef(value);
  const rawRefs = availableRefs ?? storeRefs;
  const mergedRefs = Array.from(
    new Set(rawRefs.map((ref) => ref.trim()).filter((ref) => ref.length > 0)),
  );
  const canRotate = Boolean(resourceType && resourceId && value.trim() !== '');

  const handleModeChange = (nextMode: SecretRefMode) => {
    setMode(nextMode);
    if (nextMode === 'none') {
      onChange('');
    } else if (nextMode === 'env') {
      if (!value.trim().startsWith('env:')) {
        onChange('env:ZENVORA_');
      }
    } else if (value.trim().startsWith('env:')) {
      onChange('');
    }
  };

  const handlePickExisting = (selectedRef: string) => {
    if (!selectedRef) {
      return;
    }
    setMode(detectSecretRefMode(selectedRef));
    setRotateSuccess(false);
    onChange(selectedRef);
  };

  // [HUMAN REVIEW] Pointer-only secret_ref rotation; validates pointer format client-side and never handles raw secrets
  const handleRotateSubmit = async () => {
    if (!resourceType || !resourceId) {
      return;
    }
    const trimmed = rotateValue.trim();
    if (!trimmed) {
      setRotateError('Enter a new Vault or env:ZENVORA_* reference pointer');
      return;
    }
    const validationError = validateSecretRef(trimmed);
    if (validationError) {
      setRotateError(validationError);
      return;
    }

    const state = reduxCtx?.store?.getState() as StoreSliceSnapshot | undefined;
    const token = state?.auth?.token ?? '';

    setRotating(true);
    setRotateError(null);
    try {
      await rotateSecretRef(
        {
          resource_type: resourceType,
          resource_id: resourceId,
          new_secret_ref: trimmed,
        },
        token,
      );
      setMode(detectSecretRefMode(trimmed));
      onChange(trimmed);
      onRotated?.(trimmed);
      setRotateOpen(false);
      setRotateValue('');
      setRotateSuccess(true);
    } catch (err) {
      setRotateError(
        err instanceof Error ? err.message : 'Failed to rotate secret reference',
      );
    } finally {
      setRotating(false);
    }
  };

  return (
    <div {...stylex.props(connectionsStyles.formStack)}>
      {mergedRefs.length > 0 ? (
        <label {...stylex.props(connectionsStyles.fieldLabel)}>
          <span>Pick existing secret reference</span>
          <Select
            aria-label="Pick existing secret reference"
            value={mergedRefs.includes(value.trim()) ? value.trim() : ''}
            disabled={disabled}
            onChange={(e) => handlePickExisting(e.target.value)}
          >
            <option value="">Select an existing secret_ref…</option>
            {mergedRefs.map((ref) => (
              <option key={ref} value={ref}>
                {ref}
              </option>
            ))}
          </Select>
        </label>
      ) : null}

      <label {...stylex.props(connectionsStyles.fieldLabel)}>
        <span>{label}</span>
        <Select
          aria-label="Secret Pointer Type"
          value={mode}
          disabled={disabled}
          onChange={(e) => handleModeChange(e.target.value as SecretRefMode)}
        >
          <option value="none">None (No credential reference)</option>
          <option value="vault">Secret Store Key</option>
          <option value="env">Environment Variable</option>
        </Select>
      </label>

      {mode !== 'none' ? (
        <label {...stylex.props(connectionsStyles.fieldLabel)}>
          <span>{mode === 'vault' ? 'Secret Path' : 'Environment Variable Name'}</span>
          <Input
            aria-label="Secret Ref"
            value={value}
            disabled={disabled}
            onChange={(e) => {
              setRotateSuccess(false);
              onChange(e.target.value);
            }}
            placeholder={
              mode === 'vault' ? 'prod/metrics-token' : 'env:ZENVORA_API_TOKEN'
            }
          />
          {error ? (
            <p role="alert" {...stylex.props(connectionsStyles.fieldError)}>
              {error}
            </p>
          ) : (
            <p {...stylex.props(connectionsStyles.fieldHint)}>
              Reference pointer only. Never paste raw passwords, tokens, or private keys.
            </p>
          )}
        </label>
      ) : (
        <p {...stylex.props(connectionsStyles.fieldHint)}>
          No credential reference attached. Select a secret store key or environment variable if required.
        </p>
      )}

      {canRotate ? (
        <div {...stylex.props(connectionsStyles.formStack)}>
          <div {...stylex.props(connectionsStyles.actions)}>
            <Button
              type="button"
              variant="secondary"
              disabled={disabled || rotating}
              onClick={() => {
                setRotateOpen((prev) => !prev);
                setRotateError(null);
                setRotateSuccess(false);
              }}
            >
              Rotate reference
            </Button>
            {rotateSuccess ? (
              <span {...stylex.props(connectionsStyles.fieldHint)}>
                Secret reference rotated.
              </span>
            ) : null}
          </div>

          {rotateOpen ? (
            <div {...stylex.props(connectionsStyles.rotatePanel)}>
              <label {...stylex.props(connectionsStyles.fieldLabel)}>
                <span>New Secret Reference Pointer</span>
                <Input
                  aria-label="New Secret Ref"
                  value={rotateValue}
                  disabled={disabled || rotating}
                  onChange={(e) => setRotateValue(e.target.value)}
                  placeholder="prod/rotated-token or env:ZENVORA_ROTATED_TOKEN"
                />
              </label>
              {rotateError ? (
                <p role="alert" {...stylex.props(connectionsStyles.fieldError)}>
                  {rotateError}
                </p>
              ) : null}
              <div {...stylex.props(connectionsStyles.actions)}>
                <Button
                  type="button"
                  variant="primary"
                  disabled={disabled || rotating}
                  onClick={() => {
                    void handleRotateSubmit();
                  }}
                >
                  {rotating ? 'Rotating…' : 'Confirm rotation'}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={rotating}
                  onClick={() => {
                    setRotateOpen(false);
                    setRotateValue('');
                    setRotateError(null);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <div {...stylex.props(connectionsStyles.infoBox)}>
        <strong>Where secrets live:</strong> Credentials are stored in HashiCorp Vault KV v2 or
        host environment variables (<code>env:ZENVORA_*</code>) and are never displayed or
        persisted in Postgres.
      </div>

      <TechnicalDetails
        summary={t('common.showTechnicalDetails')}
        hideSummary={t('common.hideTechnicalDetails')}
      >
        <div>
          Supported secret_ref formats: Vault KV v2 path (e.g. prod/clickhouse-token) or
          env:ZENVORA_* pointer (e.g. env:ZENVORA_API_TOKEN).
        </div>
      </TechnicalDetails>
    </div>
  );
}
