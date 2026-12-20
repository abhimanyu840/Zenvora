import { useEffect, useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import * as stylex from '@stylexjs/stylex';
import { BrandLogo, Button, Icon, Input } from '@zenvora/design-system';
import {
  classifyAuthError,
  discoverSsoByEmail,
  type AuthErrorCode,
  type AuthErrorGuidance,
  type SsoDiscoveredProvider,
} from '../api/authApi';
import { ApiError } from '../api/client';
import { useI18n } from '../i18n';
import { DEFAULT_DEV_TOKEN, setAuthSession, setSignInModalOpen } from '../store/authSlice';
import { useAppDispatch, useAppSelector } from '../store/store';
import {
  enterEvaluationWorkspace,
  resolveTheme,
  selectBrandConfig,
  setActiveTenantId,
  setRememberDevice,
  setRememberedEmail,
  setThemeMode,
} from '../store/uiShellSlice';
import { styles } from './LoginPage.stylex';

type AdvancedMode = 'token' | 'saml';

export function LoginPage() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { t, dictionary } = useI18n();
  const baseId = useId();

  const currentToken = useAppSelector((s) => s.auth.token);
  const sessionExpiredReason = useAppSelector((s) => s.auth.sessionExpiredReason);
  const themeMode = useAppSelector((s) => s.uiShell.themeMode);
  const systemTheme = useAppSelector((s) => s.uiShell.systemTheme);
  const storedRememberDevice = useAppSelector((s) => s.uiShell.rememberDevice);
  const storedRememberedEmail = useAppSelector((s) => s.uiShell.rememberedEmail);
  const brand = useAppSelector(selectBrandConfig);
  const resolved = resolveTheme(themeMode, systemTheme);

  const [workEmail, setWorkEmail] = useState(() =>
    storedRememberDevice ? storedRememberedEmail : '',
  );
  const [rememberDevice, setRememberDeviceLocal] = useState(storedRememberDevice);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [advancedMode, setAdvancedMode] = useState<AdvancedMode>('token');
  const [tokenInput, setTokenInput] = useState('');
  const [samlPayload, setSamlPayload] = useState('');
  const [discoveredProviders, setDiscoveredProviders] = useState<SsoDiscoveredProvider[]>([]);
  const [ssoNotice, setSsoNotice] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<AuthErrorGuidance | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const errorId = `${baseId}-auth-error`;
  const emailInputId = `${baseId}-work-email`;
  const tokenInputId = `${baseId}-api-token`;
  const samlInputId = `${baseId}-saml-assertion`;
  const advancedPanelId = `${baseId}-advanced-panel`;
  const rememberId = `${baseId}-remember-device`;
  const rememberTooltipId = `${baseId}-remember-tooltip`;

  const buildLocalizedError = (
    code: AuthErrorCode,
    overrideMessage?: string,
  ): AuthErrorGuidance => {
    switch (code) {
      case 'wrong_credentials':
        return {
          code,
          title: t('login.errors.wrongCredentials.title'),
          message: overrideMessage ?? t('login.errors.wrongCredentials.message'),
          nextStep: t('login.errors.wrongCredentials.nextStep'),
        };
      case 'locked_account':
        return {
          code,
          title: t('login.errors.lockedAccount.title'),
          message: overrideMessage ?? t('login.errors.lockedAccount.message'),
          nextStep: t('login.errors.lockedAccount.nextStep'),
        };
      case 'sso_failed':
        return {
          code,
          title: t('login.errors.ssoFailed.title'),
          message: overrideMessage ?? t('login.errors.ssoFailed.message'),
          nextStep: t('login.errors.ssoFailed.nextStep'),
        };
      case 'expired_session':
        return {
          code,
          title: t('login.errors.expiredSession.title'),
          message: overrideMessage ?? t('login.errors.expiredSession.message'),
          nextStep: t('login.errors.expiredSession.nextStep'),
        };
      case 'no_permission':
        return {
          code,
          title: t('login.errors.noPermission.title'),
          message: overrideMessage ?? t('login.errors.noPermission.message'),
          nextStep: t('login.errors.noPermission.nextStep'),
        };
      default:
        return {
          code: 'unknown',
          title: 'Sign-in could not be completed',
          message: overrideMessage ?? 'An unexpected authentication error occurred.',
          nextStep: 'Try again or use another sign-in method under Advanced.',
        };
    }
  };

  useEffect(() => {
    if (sessionExpiredReason && !errorState) {
      setErrorState(buildLocalizedError('expired_session', sessionExpiredReason));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionExpiredReason]);

  const persistEmailPreference = (email: string, remember: boolean) => {
    dispatch(setRememberDevice(remember));
    if (remember && email.trim()) {
      dispatch(setRememberedEmail(email.trim()));
    }
  };

  const handleRememberToggle = (checked: boolean) => {
    setRememberDeviceLocal(checked);
    persistEmailPreference(workEmail, checked);
  };

  const completeSsoSignIn = (provider: SsoDiscoveredProvider, email: string, tenantId?: string) => {
    const cleanEmail = email.trim();
    persistEmailPreference(cleanEmail, rememberDevice);
    if (tenantId && tenantId.trim()) {
      dispatch(setActiveTenantId(tenantId.trim()));
    }
    dispatch(
      setAuthSession({
        token: currentToken || DEFAULT_DEV_TOKEN,
        authMethod: provider.protocol === 'saml' ? 'saml' : 'oidc',
        userLabel: cleanEmail || `${provider.name} User`,
        email: cleanEmail,
      }),
    );
    navigate('/metrics');
  };

  const runEmailSsoDiscovery = async (email: string) => {
    const trimmed = email.trim();
    if (!trimmed || !trimmed.includes('@')) {
      setErrorState(
        buildLocalizedError(
          'wrong_credentials',
          'Enter a valid work email address (for example, you@company.com).',
        ),
      );
      document.getElementById(emailInputId)?.focus();
      return;
    }

    setErrorState(null);
    setSsoNotice(null);
    setDiscovering(true);
    persistEmailPreference(trimmed, rememberDevice);

    try {
      const discovery = await discoverSsoByEmail(trimmed);
      if (discovery.sso_configured && discovery.providers.length > 0) {
        const domain = trimmed.split('@')[1] ?? '';
        setDiscoveredProviders(discovery.providers);
        setSsoNotice(t('login.ssoFound', { domain }));
        if (discovery.tenant_id) {
          dispatch(setActiveTenantId(discovery.tenant_id));
        }
      } else {
        setDiscoveredProviders([]);
        setSsoNotice(discovery.message?.trim() || t('login.ssoNotConfigured'));
      }
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.status === 423 || err.status === 429)) {
        const classified = classifyAuthError(err, { flow: 'sso' });
        setErrorState(buildLocalizedError(classified.code, classified.message));
      } else {
        setDiscoveredProviders([]);
        setSsoNotice(t('login.ssoNotConfigured'));
      }
    } finally {
      setDiscovering(false);
    }
  };

  const handleCompanySsoClick = async () => {
    setErrorState(null);
    if (discoveredProviders.length > 0) {
      completeSsoSignIn(discoveredProviders[0], workEmail);
      return;
    }
    if (workEmail.trim()) {
      await runEmailSsoDiscovery(workEmail);
      return;
    }
    setSsoNotice('Enter your work email below to locate your company SSO provider.');
    document.getElementById(emailInputId)?.focus();
  };

  const handleEmailSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await runEmailSsoDiscovery(workEmail);
  };

  const handleTokenSubmit = (e: FormEvent) => {
    e.preventDefault();
    setErrorState(null);
    const trimmed = tokenInput.trim();
    if (!trimmed) {
      setErrorState(
        buildLocalizedError(
          'wrong_credentials',
          'Enter an API bearer token to sign in.',
        ),
      );
      return;
    }
    persistEmailPreference(workEmail, rememberDevice);
    dispatch(
      setAuthSession({
        token: trimmed,
        authMethod: 'token',
        userLabel: 'API Token User',
        email: workEmail.trim(),
      }),
    );
    navigate('/metrics');
  };

  const handleSamlSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorState(null);
    const assertion = samlPayload.trim();
    if (!assertion) {
      setErrorState(
        buildLocalizedError(
          'sso_failed',
          'Paste a Base64-encoded SAML 2.0 assertion response.',
        ),
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/v1/enterprise/sso/saml/exchange', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ saml_response_b64: assertion }),
      });

      if (!res.ok) {
        let detail = `SAML authentication failed (HTTP ${res.status}).`;
        try {
          const errBody = (await res.json()) as { detail?: unknown };
          if (typeof errBody.detail === 'string' && errBody.detail.trim()) {
            detail = errBody.detail.trim();
          }
        } catch {
          // ignore non-JSON error body
        }
        const classified = classifyAuthError(
          new ApiError(res.status, detail, { detail }),
          { flow: 'sso' },
        );
        setErrorState(buildLocalizedError(classified.code, classified.message));
        return;
      }

      const data = (await res.json()) as {
        authenticated?: unknown;
        tenant_id?: unknown;
        role?: unknown;
        auth_method?: unknown;
      };

      if (data.authenticated !== true) {
        setErrorState(buildLocalizedError('sso_failed'));
        return;
      }

      const role = typeof data.role === 'string' && data.role ? data.role : 'operator';
      const methodLabel =
        typeof data.auth_method === 'string' && data.auth_method ? data.auth_method : 'saml';

      persistEmailPreference(workEmail, rememberDevice);
      dispatch(
        setAuthSession({
          token: currentToken || DEFAULT_DEV_TOKEN,
          authMethod: 'saml',
          userLabel: `${role} (${methodLabel})`,
          role,
          email: workEmail.trim(),
        }),
      );
      if (typeof data.tenant_id === 'string' && data.tenant_id.trim()) {
        dispatch(setActiveTenantId(data.tenant_id));
      }
      navigate('/metrics');
    } catch (err) {
      const classified = classifyAuthError(err, { flow: 'sso' });
      setErrorState(buildLocalizedError(classified.code, classified.message));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div data-testid="login-page" {...stylex.props(styles.page)}>
      <section aria-label={`${brand.name} platform highlights`} {...stylex.props(styles.hero)}>
        <div {...stylex.props(styles.heroBrand)}>
          <BrandLogo name={brand.name} logoDataUri={brand.logoDataUri} size={36} />
          <span {...stylex.props(styles.heroWordmark)}>{brand.name}</span>
        </div>

        <div {...stylex.props(styles.heroCopy)}>
          <h1 {...stylex.props(styles.heroTitle)}>
            Clarity across your entire{' '}
            <span {...stylex.props(styles.heroHighlight)}>infrastructure.</span>
          </h1>
          <p {...stylex.props(styles.heroSubtitle)}>{brand.tagline}</p>

          <ul {...stylex.props(styles.promisesList)}>
            {dictionary.login.promises.map((promise, idx) => (
              <li key={promise.title} {...stylex.props(styles.promiseItem)}>
                <span {...stylex.props(styles.promiseIcon)} aria-hidden="true">
                  <Icon
                    name={idx === 0 ? 'hosts' : idx === 1 ? 'metrics' : 'shield'}
                    size={16}
                  />
                </span>
                <div>
                  <div {...stylex.props(styles.promiseTitle)}>{promise.title}</div>
                  <div {...stylex.props(styles.promiseDesc)}>{promise.description}</div>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <div {...stylex.props(styles.previewBox)}>
          <svg
            viewBox="0 0 480 184"
            width="100%"
            height="184"
            role="img"
            aria-label={`Offline preview of ${brand.name} workspace showing fleet health, active problems, and service map`}
          >
            <rect x="0" y="0" width="480" height="184" rx="8" fill="#0B0E14" />
            <rect x="0" y="0" width="480" height="28" rx="8" fill="#121722" />
            <text x="14" y="18" fill="#F3F5F7" fontSize="10" fontWeight="700" fontFamily="sans-serif">
              {`${brand.name} · Home`}
            </text>
            <rect x="424" y="7" width="42" height="14" rx="7" fill="rgba(16, 185, 129, 0.18)" />
            <text x="445" y="17" fill="#34D399" fontSize="8" textAnchor="middle" fontFamily="sans-serif">
              Live
            </text>

            <rect x="12" y="38" width="144" height="44" rx="6" fill="#131924" stroke="#242E3F" />
            <text x="22" y="53" fill="#94A3B8" fontSize="8" fontFamily="sans-serif">
              Servers &amp; Devices
            </text>
            <rect x="22" y="62" width="64" height="8" rx="4" fill="#14B8A6" />

            <rect x="168" y="38" width="144" height="44" rx="6" fill="#131924" stroke="#242E3F" />
            <text x="178" y="53" fill="#94A3B8" fontSize="8" fontFamily="sans-serif">
              Problems
            </text>
            <rect x="178" y="62" width="44" height="8" rx="4" fill="#F59E0B" />

            <rect x="324" y="38" width="144" height="44" rx="6" fill="#131924" stroke="#242E3F" />
            <text x="334" y="53" fill="#94A3B8" fontSize="8" fontFamily="sans-serif">
              Your data stays here
            </text>
            <rect x="334" y="62" width="76" height="8" rx="4" fill="#3B82F6" />

            <rect x="12" y="92" width="224" height="80" rx="6" fill="#131924" stroke="#242E3F" />
            <text x="22" y="108" fill="#E2E8F0" fontSize="9" fontWeight="600" fontFamily="sans-serif">
              Likely cause &amp; evidence
            </text>
            <rect x="22" y="118" width="198" height="18" rx="4" fill="#0F141D" />
            <circle cx="32" cy="127" r="3" fill="#F59E0B" />
            <text x="41" y="130" fill="#CBD5E1" fontSize="8" fontFamily="sans-serif">
              Elevated latency · How we know
            </text>
            <rect x="22" y="142" width="198" height="18" rx="4" fill="#0F141D" />
            <circle cx="32" cy="151" r="3" fill="#10B981" />
            <text x="41" y="154" fill="#CBD5E1" fontSize="8" fontFamily="sans-serif">
              Local storage healthy
            </text>

            <rect x="246" y="92" width="222" height="80" rx="6" fill="#131924" stroke="#242E3F" />
            <text x="256" y="108" fill="#E2E8F0" fontSize="9" fontWeight="600" fontFamily="sans-serif">
              Service Map
            </text>
            <rect x="258" y="124" width="54" height="22" rx="4" fill="#0F141D" stroke="#14B8A6" />
            <text x="285" y="138" fill="#F3F5F7" fontSize="8" textAnchor="middle" fontFamily="sans-serif">
              web-edge
            </text>
            <line x1="312" y1="135" x2="332" y2="135" stroke="#475569" strokeWidth="1.2" />
            <rect x="332" y="124" width="54" height="22" rx="4" fill="#0F141D" stroke="#3B82F6" />
            <text x="359" y="138" fill="#F3F5F7" fontSize="8" textAnchor="middle" fontFamily="sans-serif">
              app-api
            </text>
            <line x1="386" y1="135" x2="404" y2="135" stroke="#475569" strokeWidth="1.2" />
            <rect x="404" y="124" width="52" height="22" rx="4" fill="#0F141D" stroke="#10B981" />
            <text x="430" y="138" fill="#F3F5F7" fontSize="8" textAnchor="middle" fontFamily="sans-serif">
              primary-db
            </text>
          </svg>
          <p {...stylex.props(styles.previewCaption)}>
            Local workspace preview — runs entirely inside your network with no external calls.
          </p>
        </div>
      </section>

      <section aria-label="Workspace sign in" {...stylex.props(styles.authPanel)}>
        <div {...stylex.props(styles.authTopRow)}>
          <button
            type="button"
            aria-label={`Switch to ${resolved === 'dark' ? 'light' : 'dark'} theme`}
            onClick={() => dispatch(setThemeMode(resolved === 'dark' ? 'light' : 'dark'))}
            {...stylex.props(styles.themeToggleBtn)}
          >
            <Icon name={resolved === 'dark' ? 'sun' : 'moon'} size={16} />
          </button>
          <span>Enterprise access</span>
        </div>

        <div {...stylex.props(styles.authCenter)}>
          <div {...stylex.props(styles.authCard)}>
            <div>
              <h2 {...stylex.props(styles.authTitle)}>{t('login.title')}</h2>
              <p {...stylex.props(styles.authSubtitle)}>{t('login.subtitle')}</p>
            </div>

            {errorState ? (
              <div
                id={errorId}
                role="alert"
                aria-live="assertive"
                {...stylex.props(styles.errorBanner)}
              >
                <div {...stylex.props(styles.errorTitle)}>{errorState.title}</div>
                <div>{errorState.message}</div>
                <div {...stylex.props(styles.errorNextStep)}>{errorState.nextStep}</div>
              </div>
            ) : null}

            <button
              type="button"
              onClick={() => void handleCompanySsoClick()}
              disabled={discovering}
              {...stylex.props(styles.primaryCta)}
            >
              <Icon name="shield" size={16} />
              <span>{t('login.ssoCta')}</span>
            </button>

            <div {...stylex.props(styles.orRow)}>
              <span {...stylex.props(styles.orLine)} />
              <span>OR</span>
              <span {...stylex.props(styles.orLine)} />
            </div>

            <form onSubmit={handleEmailSubmit} {...stylex.props(styles.form)} noValidate>
              <div {...stylex.props(styles.fieldWrap)}>
                <label htmlFor={emailInputId} {...stylex.props(styles.fieldLabel)}>
                  {t('login.emailLabel')}
                </label>
                <Input
                  id={emailInputId}
                  type="email"
                  autoComplete="email"
                  value={workEmail}
                  onChange={(e) => {
                    setWorkEmail(e.target.value);
                    if (rememberDevice) {
                      dispatch(setRememberedEmail(e.target.value));
                    }
                  }}
                  placeholder={t('login.emailPlaceholder')}
                  aria-describedby={errorState ? errorId : undefined}
                />
              </div>

              <Button type="submit" variant="secondary" disabled={discovering}>
                {discovering ? 'Checking company SSO...' : t('login.emailCta')}
              </Button>
            </form>

            {ssoNotice ? (
              <div
                role="status"
                aria-live="polite"
                {...stylex.props(
                  discoveredProviders.length > 0 ? styles.infoBanner : styles.warnBanner,
                )}
              >
                <div>{ssoNotice}</div>
                {discoveredProviders.length > 0 ? (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '8px' }}>
                    {discoveredProviders.map((provider) => (
                      <Button
                        key={provider.id}
                        type="button"
                        variant="primary"
                        onClick={() => completeSsoSignIn(provider, workEmail)}
                      >
                        {provider.name} ({provider.protocol.toUpperCase()})
                      </Button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            <Button
              type="button"
              variant="secondary"
              data-testid="try-sample-data-btn"
              onClick={() => {
                dispatch(enterEvaluationWorkspace());
                navigate('/');
              }}
            >
              {t('onboarding.demoBanner.evalWorkspaceCta')}
            </Button>

            <div {...stylex.props(styles.disclosureSection)}>
              <button
                type="button"
                aria-expanded={advancedOpen}
                aria-controls={advancedPanelId}
                onClick={() => setAdvancedOpen((prev) => !prev)}
                {...stylex.props(styles.disclosureBtn)}
              >
                <span>{t('login.advancedLabel')}</span>
                <Icon name={advancedOpen ? 'chevronDown' : 'chevronRight'} size={14} />
              </button>

              {advancedOpen ? (
                <div id={advancedPanelId} {...stylex.props(styles.disclosureBody)}>
                  <div {...stylex.props(styles.modeSwitchRow)} role="group" aria-label="Advanced sign-in options">
                    <button
                      type="button"
                      aria-pressed={advancedMode === 'token'}
                      onClick={() => {
                        setAdvancedMode('token');
                        setErrorState(null);
                      }}
                      {...stylex.props(
                        styles.modeBtn,
                        advancedMode === 'token' && styles.modeBtnActive,
                      )}
                    >
                      <Icon name="key" size={14} />
                      <span>{t('login.apiTokenCta')}</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={advancedMode === 'saml'}
                      onClick={() => {
                        setAdvancedMode('saml');
                        setErrorState(null);
                      }}
                      {...stylex.props(
                        styles.modeBtn,
                        advancedMode === 'saml' && styles.modeBtnActive,
                      )}
                    >
                      <Icon name="user" size={14} />
                      <span>{t('login.samlCta')}</span>
                    </button>
                  </div>

                  {advancedMode === 'token' ? (
                    <form onSubmit={handleTokenSubmit} {...stylex.props(styles.form)}>
                      <div {...stylex.props(styles.fieldWrap)}>
                        <label htmlFor={tokenInputId} {...stylex.props(styles.fieldLabel)}>
                          API Bearer Token
                        </label>
                        <Input
                          id={tokenInputId}
                          aria-label="Bearer Token"
                          type="password"
                          autoComplete="off"
                          value={tokenInput}
                          onChange={(e) => setTokenInput(e.target.value)}
                          placeholder="hb_..."
                          aria-describedby={errorState ? errorId : undefined}
                        />
                      </div>
                      <button type="submit" {...stylex.props(styles.primaryCta)}>
                        {t('login.apiTokenCta')}
                      </button>
                    </form>
                  ) : (
                    <form onSubmit={handleSamlSubmit} {...stylex.props(styles.form)}>
                      <div {...stylex.props(styles.fieldWrap)}>
                        <label htmlFor={samlInputId} {...stylex.props(styles.fieldLabel)}>
                          SAML 2.0 assertion (Base64)
                        </label>
                        <textarea
                          id={samlInputId}
                          aria-label="SAML Response Base64"
                          value={samlPayload}
                          onChange={(e) => setSamlPayload(e.target.value)}
                          placeholder="PHNhbWxwOlJlc3BvbnNlIC4uLg=="
                          aria-describedby={errorState ? errorId : undefined}
                          {...stylex.props(styles.textarea)}
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={submitting}
                        {...stylex.props(styles.primaryCta)}
                      >
                        {submitting ? 'Authenticating...' : t('login.samlCta')}
                      </button>
                    </form>
                  )}
                </div>
              ) : null}
            </div>

            <div {...stylex.props(styles.rememberRow)}>
              <label htmlFor={rememberId} {...stylex.props(styles.checkboxRow)}>
                <input
                  id={rememberId}
                  type="checkbox"
                  checked={rememberDevice}
                  onChange={(e) => handleRememberToggle(e.target.checked)}
                  aria-describedby={rememberTooltipId}
                />
                <span>{t('login.rememberDeviceLabel')}</span>
              </label>

              <button
                type="button"
                onClick={() => dispatch(setSignInModalOpen(true))}
                {...stylex.props(styles.linkAction)}
              >
                Need help signing in?
              </button>
            </div>

            <p id={rememberTooltipId} role="note" {...stylex.props(styles.rememberHint)}>
              {t('login.rememberDeviceTooltip')}
            </p>
          </div>
        </div>

        <footer {...stylex.props(styles.authFooter)}>
          <span>Privacy</span>
          <span>Security</span>
          <span>Your data stays within your environment</span>
        </footer>
      </section>
    </div>
  );
}
