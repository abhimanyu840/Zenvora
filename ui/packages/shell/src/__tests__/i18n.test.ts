import { describe, expect, it, vi } from 'vitest';
import { BRAND_CONFIG } from '../config/brand';
import {
  enDictionary,
  esDictionary,
  getActiveLocale,
  getLocaleDirection,
  setActiveLocale,
  t,
  tp,
  useI18n,
} from '../i18n';
import {
  formatDate,
  formatDateTime,
  formatNumber,
  formatRelativeTime,
  formatTime,
} from '../i18n/format';
import { ApiError } from '../api/client';
import { acceptInvite, classifyAuthError, discoverSsoByEmail } from '../api/authApi';
import {
  authSlice,
  DEFAULT_DEV_TOKEN,
  expireSession,
  setAuthSession,
  setReauthRequired,
  signOut,
  touchSessionActivity,
} from '../store/authSlice';
import {
  setLanguage,
  setRememberDevice,
  setRememberedEmail,
  setTimezone,
  uiShellSlice,
} from '../store/uiShellSlice';

describe('@zenvora/shell i18n, brand config, and authSlice role', () => {
  it('t() resolves dot paths, interpolates {{vars}}, and falls back to the key for unknown paths', () => {
    expect(t('nav.home')).toBe('Home');
    expect(t('title.format', { page: 'Home', product: BRAND_CONFIG.name })).toBe(
      'Home · Zenvora',
    );
    expect(t('nonexistent.key.path')).toBe('nonexistent.key.path');

    const hook = useI18n();
    expect(hook.t('common.workspace')).toBe('Workspace');
    expect(hook.dictionary).toBe(enDictionary);
  });

  it('en.json includes navigation labels, Section 3.2 strings, glossary terms, and scope statements', () => {
    expect(enDictionary.nav.servers).toBe('Servers & Devices');
    expect(enDictionary.nav.serviceMap).toBe('Service Map');
    expect(enDictionary.nav.problems).toBe('Problems');
    expect(enDictionary.nav.integrations).toBe('Add Data / Integrations');

    expect(enDictionary.common.live).toBe('Live');
    expect(enDictionary.common.history).toBe('History');
    expect(enDictionary.common.likelyCause).toBe('Likely cause');
    expect(enDictionary.common.howWeKnow).toBe('How we know');
    expect(enDictionary.common.possibleDuplicateServers).toBe('Possible duplicate servers');
    expect(enDictionary.common.inventoryCheck).toBe('Inventory check');
    expect(enDictionary.common.remoteMonitoring).toBe(
      'Remote monitoring (no software on the server)',
    );

    expect(enDictionary.scope.promises).toHaveLength(3);
    expect(enDictionary.scope.nonGoals).toHaveLength(4);

    const termNames = enDictionary.glossary.terms.map((item) => item.term);
    for (const requiredTerm of [
      'Agent',
      'Remote monitoring',
      'Workspace',
      'Likely cause',
      'Inventory check',
      'Possible duplicate servers',
      'Live vs History',
      'PromQL',
      'SLO',
      'mTLS',
    ]) {
      expect(termNames).toContain(requiredTerm);
    }
  });

  it('BRAND_CONFIG provides product name, tagline, and offline SVG favicon', () => {
    expect(BRAND_CONFIG.name).toBe('Zenvora');
    expect(BRAND_CONFIG.tagline.length).toBeGreaterThan(10);
    expect(BRAND_CONFIG.faviconDataUri).toMatch(/^data:image\/svg\+xml,/);
    expect(BRAND_CONFIG.faviconDataUri).toContain('viewBox');
  });

  it('authSlice defaults to admin for DEFAULT_DEV_TOKEN and resets to viewer on signOut', () => {
    const initial = authSlice.getInitialState();
    expect(initial.token).toBe(DEFAULT_DEV_TOKEN);
    expect(initial.userLabel).toBe('Local Admin');
    expect(initial.role).toBe('admin');

    const signedOut = authSlice.reducer(initial, signOut());
    expect(signedOut.token).toBe('');
    expect(signedOut.role).toBe('viewer');
  });

  it('authSlice tracks sessionExpiredReason, lastActivityAt, and reauthRequired', () => {
    const initial = authSlice.getInitialState();
    expect(initial.sessionExpiredReason).toBeNull();
    expect(initial.reauthRequired).toBe(false);

    const reauthState = authSlice.reducer(initial, setReauthRequired(true));
    expect(reauthState.reauthRequired).toBe(true);

    const expired = authSlice.reducer(reauthState, expireSession('Idle timeout'));
    expect(expired.token).toBe('');
    expect(expired.userLabel).toBe('Signed out');
    expect(expired.sessionExpiredReason).toBe('Idle timeout');
    expect(expired.reauthRequired).toBe(false);

    const restored = authSlice.reducer(
      expired,
      setAuthSession({
        token: 'hb_test_token',
        authMethod: 'oidc',
        userLabel: 'Ada Lovelace',
        role: 'operator',
        email: 'ada@example.com',
      }),
    );
    expect(restored.token).toBe('hb_test_token');
    expect(restored.sessionExpiredReason).toBeNull();
    expect(restored.reauthRequired).toBe(false);

    const touched = authSlice.reducer(
      { ...restored, lastActivityAt: 1000 },
      touchSessionActivity(),
    );
    expect(touched.lastActivityAt).toBeGreaterThan(1000);
  });

  it('uiShellSlice persists non-secret preferences and never stores bearer tokens', () => {
    window.localStorage.clear();
    const initial = uiShellSlice.getInitialState();

    const withLang = uiShellSlice.reducer(initial, setLanguage('en-GB'));
    expect(withLang.language).toBe('en-GB');
    expect(window.localStorage.getItem('zenvora.language')).toBe('en-GB');

    const withTz = uiShellSlice.reducer(withLang, setTimezone('America/New_York'));
    expect(withTz.timezone).toBe('America/New_York');
    expect(window.localStorage.getItem('zenvora.timezone')).toBe('America/New_York');

    const remembered = uiShellSlice.reducer(withTz, setRememberDevice(true));
    const withEmail = uiShellSlice.reducer(remembered, setRememberedEmail('ops@example.com'));
    expect(withEmail.rememberDevice).toBe(true);
    expect(withEmail.rememberedEmail).toBe('ops@example.com');
    expect(window.localStorage.getItem('zenvora.rememberDevice')).toBe('true');
    expect(window.localStorage.getItem('zenvora.rememberedEmail')).toBe('ops@example.com');

    const forgotten = uiShellSlice.reducer(withEmail, setRememberDevice(false));
    expect(forgotten.rememberDevice).toBe(false);
    expect(forgotten.rememberedEmail).toBe('');
    expect(window.localStorage.getItem('zenvora.rememberedEmail')).toBeNull();
    expect(window.localStorage.getItem('zenvora.token')).toBeNull();
  });

  it('authApi classifies auth errors and calls SSO discover / invite accept endpoints', async () => {
    expect(classifyAuthError(new ApiError(401, 'Unauthorized')).code).toBe('wrong_credentials');
    expect(classifyAuthError(new ApiError(423, 'Locked')).code).toBe('locked_account');
    expect(classifyAuthError(new ApiError(403, 'Forbidden')).code).toBe('no_permission');
    expect(classifyAuthError(new ApiError(410, 'Gone'), { flow: 'invite' }).code).toBe(
      'invite_invalid',
    );
    expect(classifyAuthError(new ApiError(502, 'Bad gateway'), { flow: 'sso' }).code).toBe(
      'sso_failed',
    );
    expect(classifyAuthError(new ApiError(401, 'Expired'), { flow: 'session' }).code).toBe(
      'expired_session',
    );

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/auth/sso/discover') {
        return new Response(
          JSON.stringify({
            sso_configured: true,
            providers: [{ id: 'okta', name: 'Okta', protocol: 'oidc' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          token: 'hb_invite_tok',
          role: 'operator',
          email: 'new@example.com',
          tenant_id: 'default',
          display_name: 'New User',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const ssoRes = await discoverSsoByEmail('user@example.com');
    expect(ssoRes.sso_configured).toBe(true);
    expect(ssoRes.providers[0]?.id).toBe('okta');

    const inviteRes = await acceptInvite({ token: 'inv-123', display_name: 'New User' });
    expect(inviteRes.role).toBe('operator');
    expect(inviteRes.token).toBe('hb_invite_tok');
    vi.unstubAllGlobals();
  });

  it('en.json includes Phase U3 login, session, invite, and profile copy', () => {
    expect(enDictionary.login.promises).toHaveLength(3);
    expect(enDictionary.login.ssoCta).toBe('Continue with company SSO');
    expect(enDictionary.login.rememberDeviceTooltip).toContain('never saved');
    expect(enDictionary.login.errors.wrongCredentials.title).toBeTruthy();
    expect(enDictionary.login.errors.lockedAccount.title).toBeTruthy();
    expect(enDictionary.login.errors.ssoFailed.title).toBeTruthy();
    expect(enDictionary.login.errors.expiredSession.title).toBeTruthy();
    expect(enDictionary.login.errors.noPermission.title).toBeTruthy();
    expect(enDictionary.session.staySignedIn).toBe('Stay signed in');
    expect(enDictionary.invite.acceptCta).toBe('Accept invitation & sign in');
    expect(enDictionary.profile.personalApiTokens).toBe('Personal API tokens');
  });

  it('es.json has 100% recursive leaf-key parity and {{var}} placeholder parity with en.json', () => {
    const collectLeaves = (obj: unknown, prefix = ''): Record<string, string> => {
      if (typeof obj === 'string') {
        return { [prefix]: obj };
      }
      if (Array.isArray(obj)) {
        return obj.reduce<Record<string, string>>((acc, item, idx) => {
          return { ...acc, ...collectLeaves(item, `${prefix}[${idx}]`) };
        }, {});
      }
      if (obj && typeof obj === 'object') {
        return Object.entries(obj as Record<string, unknown>).reduce<Record<string, string>>(
          (acc, [k, v]) => {
            const nextKey = prefix ? `${prefix}.${k}` : k;
            return { ...acc, ...collectLeaves(v, nextKey) };
          },
          {},
        );
      }
      return {};
    };

    const extractPlaceholders = (text: string): string[] => {
      const matches = text.match(/\{\{(\w+)\}\}/g) ?? [];
      return [...new Set(matches)].sort();
    };

    const enLeaves = collectLeaves(enDictionary);
    const esLeaves = collectLeaves(esDictionary);

    const enKeys = Object.keys(enLeaves).sort();
    const esKeys = Object.keys(esLeaves).sort();
    expect(esKeys).toEqual(enKeys);

    for (const key of enKeys) {
      expect(extractPlaceholders(esLeaves[key])).toEqual(extractPlaceholders(enLeaves[key]));
    }
  });

  it('supports locale switching to es, English fallback, tp() pluralization, and RTL direction', () => {
    try {
      setActiveLocale('es');
      expect(getActiveLocale()).toBe('es');
      expect(t('nav.home')).toBe('Inicio');
      expect(t('nav.servers')).toBe('Servidores y Dispositivos');
      expect(t('nonexistent.key')).toBe('nonexistent.key');

      expect(tp('common.items', 1)).toBe('1 elemento');
      expect(tp('common.items', 0)).toBe('0 elementos');
      expect(tp('common.items', 5)).toBe('5 elementos');

      expect(tp('common.items', 1, undefined, 'en')).toBe('1 item');
      expect(tp('common.items', 0, undefined, 'en')).toBe('0 items');
      expect(tp('common.items', 5, undefined, 'en')).toBe('5 items');

      expect(getLocaleDirection('ar')).toBe('rtl');
      expect(getLocaleDirection('he-IL')).toBe('rtl');
      expect(getLocaleDirection('en')).toBe('ltr');
      expect(getLocaleDirection('es')).toBe('ltr');
    } finally {
      setActiveLocale('en');
    }
  });

  it('formats dates, times, numbers, and relative times with Intl and timezone awareness', () => {
    const sampleIso = '2026-06-15T15:30:00Z';
    const utcTime = formatTime(sampleIso, 'en', 'UTC');
    const nyTime = formatTime(sampleIso, 'en', 'America/New_York');
    expect(utcTime).not.toBe(nyTime);
    expect(formatDateTime(null)).toBe('—');
    expect(formatDate('invalid-date')).toBe('—');
    expect(formatDateTime(sampleIso, 'en', 'Invalid/Zone')).not.toBe('—');

    expect(formatNumber(1234.5, 'en')).toBe('1,234.5');
    expect(formatNumber(Number.NaN, 'en')).toBe('—');

    const nowMs = Date.UTC(2026, 5, 15, 12, 0, 0);
    const fiveMinAgo = nowMs - 5 * 60 * 1000;
    expect(formatRelativeTime(fiveMinAgo, 'en', nowMs)).toContain('5 minutes ago');
  });
});
