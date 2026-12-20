import { describe, expect, it } from 'vitest';
import { createAppStore } from '@zenvora/shell';
import {
  bumpRequestEpoch,
  connectionsSlice,
  resetConnectionsState,
  setSources,
} from './connectionsSlice';
import {
  createDemoConnectionsDataset,
  getSamplePayloadForProfile,
  SAMPLE_PAYLOADS_BY_PROFILE,
} from './demoFixtures';
import {
  detectSecretRefMode,
  previewMappingRulesLocally,
  validateEndpointUrl,
  validateSecretRef,
} from './validation';

describe('validateSecretRef', () => {
  it('accepts empty string, Vault KV v2 relative keys, and env:ZENVORA_* pointers', () => {
    expect(validateSecretRef('')).toBeNull();
    expect(validateSecretRef('   ')).toBeNull();
    expect(validateSecretRef('prod/clickhouse')).toBeNull();
    expect(validateSecretRef('env:ZENVORA_CH_PW')).toBeNull();
    expect(detectSecretRefMode('')).toBe('none');
    expect(detectSecretRefMode('prod/clickhouse')).toBe('vault');
    expect(detectSecretRefMode('env:ZENVORA_CH_PW')).toBe('env');
  });

  it('rejects traversal, leading/trailing slashes, inline secrets, JWTs, URLs, and @', () => {
    const invalidInputs = [
      '../etc/passwd',
      '/leading',
      'trailing/',
      'Bearer tok',
      '-----BEGIN RSA PRIVATE KEY-----',
      'password=123',
      'eyJaaa.bbb.ccc',
      'https://a/b',
      'user@host',
    ];
    for (const input of invalidInputs) {
      expect(validateSecretRef(input), `Expected rejection for "${input}"`).not.toBeNull();
    }
  });
});

describe('validateEndpointUrl', () => {
  it('enforces per-kind schemes for postgres, valkey, and default http/https', () => {
    expect(
      validateEndpointUrl('postgres://pg.internal:5432/hb', {
        allowedSchemes: ['postgres', 'postgresql', 'http', 'https'],
      }),
    ).toBeNull();
    expect(
      validateEndpointUrl('postgresql://pg.internal:5432/hb', {
        allowedSchemes: ['postgres', 'postgresql', 'http', 'https'],
      }),
    ).toBeNull();
    expect(
      validateEndpointUrl('rediss://valkey.internal:6379', {
        allowedSchemes: ['redis', 'rediss', 'http', 'https'],
      }),
    ).toBeNull();
    expect(
      validateEndpointUrl('ftp://files.internal/data', {
        allowedSchemes: ['http', 'https'],
      }),
    ).not.toBeNull();
  });

  it('rejects embedded userinfo and cloud metadata / link-local / 0.0.0.0 addresses', () => {
    expect(validateEndpointUrl('https://user:pass@db.internal:8443', {})).not.toBeNull();
    expect(validateEndpointUrl('http://169.254.169.254/latest/meta-data', {})).not.toBeNull();
    expect(validateEndpointUrl('http://[fd00:ec2::254]/latest/meta-data', {})).not.toBeNull();
    expect(validateEndpointUrl('http://[fe80::1]/status', {})).not.toBeNull();
    expect(validateEndpointUrl('http://0.0.0.0:8080/health', {})).not.toBeNull();
    expect(validateEndpointUrl('https://clickhouse.internal:8443', {})).toBeNull();
  });
});

describe('previewMappingRulesLocally & demoFixtures', () => {
  it('creates complete Pitch Demo dataset and extracts samples for all 5 presets plus custom_json', () => {
    const dataset = createDemoConnectionsDataset();
    expect(dataset.sources.length).toBeGreaterThanOrEqual(4);
    expect(dataset.connectors.length).toBeGreaterThanOrEqual(4);
    expect(dataset.profiles.length).toBe(5);
    expect(dataset.pollTargets.length).toBeGreaterThanOrEqual(1);
    expect(dataset.jsonEndpoints.length).toBeGreaterThanOrEqual(1);
    expect(dataset.enrolledAgents.length).toBeGreaterThanOrEqual(1);
    expect(dataset.enrollmentTokens.length).toBeGreaterThanOrEqual(1);
    expect(dataset.aiEngine.provider).toBeTruthy();

    const presetNames = [
      'dmtf-redfish-volume-metrics',
      'hitachi-ops-center-analyzer',
      'netapp-ontap-rest',
      'switch-cisco-nxapi-arista-eapi',
      'brocade-fos-rest',
    ];
    for (const name of presetNames) {
      const profile = dataset.profiles.find((p) => p.name === name);
      expect(profile, `Missing preset ${name}`).toBeDefined();
      const payload = getSamplePayloadForProfile(profile!);
      const preview = previewMappingRulesLocally(
        profile!.mapping_rules,
        profile!.label_budget,
        payload,
      );
      expect(preview.samples.length, `Expected samples for ${name}`).toBeGreaterThan(0);
    }

    const customPayload = SAMPLE_PAYLOADS_BY_PROFILE['custom_json'];
    expect(customPayload).toBeDefined();
    const customPreview = previewMappingRulesLocally(
      [
        {
          array_path: 'metrics',
          metric_name: 'custom.app.queue_depth',
          unit: 'items',
          kind: 'gauge',
          value_expr: 'depth',
          timestamp_path: 'ts',
          labels: { queue: 'name' },
        },
      ],
      { max_labels: 16, max_value_bytes: 128 },
      customPayload,
    );
    expect(customPreview.samples.length).toBeGreaterThan(0);
    expect(customPreview.samples[0].labels.queue).toBeTruthy();
  });

  it('enforces <= 16 labels and <= 128B label value truncation warnings', () => {
    const tooManyLabels: Record<string, string> = {};
    for (let i = 0; i < 18; i += 1) {
      tooManyLabels[`k${i}`] = `v${i}`;
    }
    const longValue = 'x'.repeat(200);
    const payload = {
      items: [
        {
          val: 42,
          longField: longValue,
          ...Object.fromEntries(Array.from({ length: 18 }, (_, i) => [`v${i}`, `val${i}`])),
        },
      ],
    };

    const result = previewMappingRulesLocally(
      [
        {
          array_path: 'items',
          metric_name: 'test.budget',
          unit: 'count',
          kind: 'gauge',
          value_expr: 'val',
          timestamp_path: '',
          labels: { long_lbl: 'longField', ...tooManyLabels },
        },
      ],
      { max_labels: 16, max_value_bytes: 128 },
      payload,
    );

    expect(result.samples).toHaveLength(1);
    expect(Object.keys(result.samples[0].labels)).toHaveLength(16);
    expect(result.samples[0].labels.long_lbl.length).toBeLessThanOrEqual(128);
    expect(result.warnings.some((w) => w.includes('max_labels=16'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('128'))).toBe(true);
  });
});

describe('connectionsSlice', () => {
  it('resets demo state cleanly and bumps requestEpoch to guard against stale async responses', () => {
    const store = createAppStore();
    expect(connectionsSlice.name).toBe('connections');

    const dataset = createDemoConnectionsDataset();
    store.dispatch(setSources(dataset.sources));
    expect(store.getState().connections?.sources.length).toBe(dataset.sources.length);

    const epochBefore = store.getState().connections?.requestEpoch ?? 0;
    store.dispatch(bumpRequestEpoch());
    expect(store.getState().connections?.requestEpoch).toBe(epochBefore + 1);

    store.dispatch(resetConnectionsState());
    expect(store.getState().connections?.sources).toEqual([]);
    expect(store.getState().connections?.requestEpoch).toBe(epochBefore + 2);
  });
});
