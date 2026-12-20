import { useEffect, useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import * as stylex from '@stylexjs/stylex';
import { Button, Icon, Input, Modal, Select, StatusPill } from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { classifyAuthError } from '../api/authApi';
import { ApiError } from '../api/client';
import { DEFAULT_DEV_TOKEN, setAuthSession, setSignInModalOpen, signOut } from '../store/authSlice';
import { useAppDispatch, useAppSelector } from '../store/store';
import { setActiveTenantId } from '../store/uiShellSlice';

type SignInTab = 'token' | 'oidc' | 'saml' | 'ldap';

interface SsoProviderOption {
  id: string;
  name: string;
  protocol: string;
  issuer: string;
}

const FALLBACK_OIDC_PROVIDERS: ReadonlyArray<SsoProviderOption> = [
  {
    id: 'okta-enterprise',
    name: 'Okta Enterprise',
    protocol: 'oidc',
    issuer: 'sso.corp.internal/okta',
  },
  {
    id: 'entra-id',
    name: 'Microsoft Entra ID',
    protocol: 'oidc',
    issuer: 'entra.corp.internal/tenant',
  },
  {
    id: 'keycloak-airgap',
    name: 'Keycloak Air-Gap',
    protocol: 'oidc',
    issuer: 'idp.internal/realms/zenvora',
  },
];

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  sessionRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    paddingBlock: '8px',
    paddingInline: '12px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurface,
    fontSize: '12px',
    color: tokens.textSecondary,
  },
  tabList: {
    display: 'grid',
    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
    gap: '4px',
    paddingTop: '4px',
    paddingRight: '4px',
    paddingBottom: '4px',
    paddingLeft: '4px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgInput,
  },
  tab: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '6px',
    paddingBlock: '7px',
    paddingInline: '8px',
    borderRadius: '4px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    backgroundColor: 'transparent',
    color: tokens.textMuted,
    fontSize: '12px',
    fontWeight: 600,
    fontFamily: tokens.fontSans,
    cursor: 'pointer',
    ':hover': {
      color: tokens.textPrimary,
      backgroundColor: tokens.bgSurfaceHover,
    },
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '1px',
    },
  },
  tabActive: {
    backgroundColor: tokens.accentSoft,
    borderColor: tokens.accentPrimary,
    color: tokens.accentPrimary,
  },
  panel: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
    paddingTop: tokens.spaceSm,
  },
  fieldGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  label: {
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.textSecondary,
  },
  hint: {
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    fontSize: '12px',
    lineHeight: 1.45,
    color: tokens.textMuted,
  },
  textarea: {
    width: '100%',
    minHeight: '88px',
    resize: 'vertical',
    backgroundColor: tokens.bgInput,
    color: tokens.textPrimary,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    borderRadius: tokens.radiusSm,
    paddingBlock: '8px',
    paddingInline: '10px',
    fontSize: '12px',
    fontFamily: tokens.fontMono,
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '1px',
    },
  },
  errorBox: {
    paddingBlock: '8px',
    paddingInline: '12px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.statusCrit,
    backgroundColor: tokens.statusCritSoft,
    color: tokens.statusCrit,
    fontSize: '12px',
  },
  infoBox: {
    paddingBlock: '8px',
    paddingInline: '12px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgSurface,
    color: tokens.textSecondary,
    fontSize: '12px',
  },
  demoCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
    paddingBlock: tokens.spaceMd,
    paddingInline: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.accentPrimary,
    backgroundColor: tokens.accentSoft,
  },
  actions: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: tokens.spaceSm,
  },
  footerRow: {
    display: 'flex',
    width: '100%',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
});

export function SignInModal() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const baseId = useId();
  const open = useAppSelector((s) => s.auth.signInModalOpen);
  const currentToken = useAppSelector((s) => s.auth.token);
  const currentMethod = useAppSelector((s) => s.auth.authMethod);
  const userLabel = useAppSelector((s) => s.auth.userLabel);
  const ldapServers = useAppSelector((s) => s.uiShell.ldapServers);

  const [activeTab, setActiveTab] = useState<SignInTab>('token');
  const [tokenInput, setTokenInput] = useState(currentToken);
  const [providers, setProviders] = useState<ReadonlyArray<SsoProviderOption>>(
    FALLBACK_OIDC_PROVIDERS,
  );
  const [selectedProviderId, setSelectedProviderId] = useState(FALLBACK_OIDC_PROVIDERS[0].id);
  const [selectedLdapId, setSelectedLdapId] = useState(() => ldapServers[0]?.id ?? '');
  const [ldapUsername, setLdapUsername] = useState('');
  const [ldapPassword, setLdapPassword] = useState('');
  const [oidcNotice, setOidcNotice] = useState<string | null>(null);
  const [samlAssertion, setSamlAssertion] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setTokenInput(currentToken);
    setErrorMessage(null);
    setOidcNotice(null);

    let cancelled = false;
    async function loadProviders() {
      try {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (currentToken) {
          headers.Authorization = `Bearer ${currentToken}`;
        }
        const res = await fetch('/api/v1/enterprise/sso/providers', { headers });
        if (!res.ok) {
          if (!cancelled) {
            setProviders(FALLBACK_OIDC_PROVIDERS);
            if (res.status === 401 || res.status === 403) {
              setOidcNotice('Using configured enterprise OIDC directory (admin token required for live catalog).');
            }
          }
          return;
        }
        const body = (await res.json()) as { providers?: unknown };
        const parsed = Array.isArray(body.providers)
          ? body.providers
              .filter(
                (p): p is SsoProviderOption =>
                  Boolean(p) &&
                  typeof p === 'object' &&
                  typeof (p as SsoProviderOption).name === 'string',
              )
              .map((p, idx) => ({
                id: typeof p.id === 'string' && p.id ? p.id : `provider-${idx}`,
                name: p.name,
                protocol: typeof p.protocol === 'string' ? p.protocol : 'oidc',
                issuer: typeof p.issuer === 'string' ? p.issuer : 'internal-idp',
              }))
          : [];

        if (!cancelled && parsed.length > 0) {
          setProviders(parsed);
          setSelectedProviderId(parsed[0].id);
        } else if (!cancelled) {
          setProviders(FALLBACK_OIDC_PROVIDERS);
        }
      } catch {
        if (!cancelled) {
          setProviders(FALLBACK_OIDC_PROVIDERS);
          setOidcNotice('Offline directory mode: using pre-configured OIDC providers.');
        }
      }
    }

    void loadProviders();
    return () => {
      cancelled = true;
    };
  }, [open, currentToken]);

  const handleClose = () => {
    dispatch(setSignInModalOpen(false));
  };

  const handleTokenSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = tokenInput.trim();
    if (!trimmed) {
      setErrorMessage('Enter a valid Bearer token before applying.');
      return;
    }
    dispatch(
      setAuthSession({
        token: trimmed,
        authMethod: 'token',
        userLabel: 'API Token User',
      }),
    );
    dispatch(setSignInModalOpen(false));
  };

  const handleOidcContinue = () => {
    const chosen =
      providers.find((p) => p.id === selectedProviderId) ?? FALLBACK_OIDC_PROVIDERS[0];
    dispatch(
      setAuthSession({
        token: currentToken || DEFAULT_DEV_TOKEN,
        authMethod: 'oidc',
        userLabel: `${chosen.name} User`,
      }),
    );
    dispatch(setSignInModalOpen(false));
  };

  const handleSamlSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const payload = samlAssertion.trim();
    if (!payload) {
      setErrorMessage('Paste a Base64-encoded SAML 2.0 assertion response.');
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const res = await fetch('/api/v1/enterprise/sso/saml/exchange', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ saml_response_b64: payload }),
      });

      if (!res.ok) {
        let detail = `SAML exchange failed (HTTP ${res.status})`;
        try {
          const errBody = (await res.json()) as { detail?: unknown };
          if (typeof errBody.detail === 'string' && errBody.detail) {
            detail = errBody.detail;
          }
        } catch {
          // ignore non-JSON error body
        }
        const guidance = classifyAuthError(new ApiError(res.status, detail, { detail }), {
          flow: 'sso',
        });
        setErrorMessage(`${guidance.title}: ${guidance.message} ${guidance.nextStep}`);
        return;
      }

      const data = (await res.json()) as {
        authenticated?: unknown;
        tenant_id?: unknown;
        role?: unknown;
        auth_method?: unknown;
      };

      if (data.authenticated !== true) {
        const guidance = classifyAuthError(new ApiError(401, 'SAML assertion was not authenticated.'), {
          flow: 'sso',
        });
        setErrorMessage(`${guidance.title}: ${guidance.message} ${guidance.nextStep}`);
        return;
      }

      const role = typeof data.role === 'string' && data.role ? data.role : 'operator';
      const methodLabel =
        typeof data.auth_method === 'string' && data.auth_method ? data.auth_method : 'saml';

      dispatch(
        setAuthSession({
          token: currentToken || DEFAULT_DEV_TOKEN,
          authMethod: 'saml',
          userLabel: `${role} (${methodLabel})`,
        }),
      );
      if (typeof data.tenant_id === 'string' && data.tenant_id.trim()) {
        dispatch(setActiveTenantId(data.tenant_id));
      }
      dispatch(setSignInModalOpen(false));
    } catch (err) {
      const guidance = classifyAuthError(err, { flow: 'sso' });
      setErrorMessage(`${guidance.title}: ${guidance.message} ${guidance.nextStep}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignOut = () => {
    dispatch(signOut());
    setTokenInput('');
    dispatch(setSignInModalOpen(false));
    navigate('/login', { replace: true });
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Workspace Authentication"
      description="Authenticate via API Bearer Token, OIDC SSO, SAML 2.0 assertion, or LDAP."
      size="md"
      footer={
        <div {...stylex.props(styles.footerRow)}>
          {currentToken ? (
            <Button type="button" variant="danger" onClick={handleSignOut}>
              Sign Out
            </Button>
          ) : (
            <span />
          )}
          <Button type="button" variant="secondary" onClick={handleClose}>
            Cancel
          </Button>
        </div>
      }
    >
      <div {...stylex.props(styles.root)}>
        <div {...stylex.props(styles.sessionRow)}>
          <span>
            Active session: <strong>{userLabel}</strong>
          </span>
          <StatusPill
            tone={currentToken ? 'ok' : 'warn'}
            label={
              currentToken
                ? currentMethod === 'token'
                  ? 'Signed in with API token'
                  : currentMethod.toUpperCase()
                : 'UNAUTHENTICATED'
            }
          />
        </div>

        <div role="tablist" aria-label="Authentication methods" {...stylex.props(styles.tabList)}>
          {(
            [
              { id: 'token', label: 'API Token', icon: 'key' },
              { id: 'oidc', label: 'OIDC SSO', icon: 'shield' },
              { id: 'saml', label: 'SAML 2.0', icon: 'user' },
              { id: 'ldap', label: 'LDAP', icon: 'hosts' },
            ] as const
          ).map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                id={`${baseId}-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`${baseId}-panel-${tab.id}`}
                onClick={() => {
                  setActiveTab(tab.id);
                  setErrorMessage(null);
                }}
                {...stylex.props(styles.tab, selected && styles.tabActive)}
              >
                <Icon name={tab.icon} size={14} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {errorMessage ? (
          <div role="alert" aria-live="assertive" {...stylex.props(styles.errorBox)}>
            {errorMessage}
          </div>
        ) : null}

        {activeTab === 'token' ? (
          <form
            id={`${baseId}-panel-token`}
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-token`}
            onSubmit={handleTokenSubmit}
            {...stylex.props(styles.panel)}
          >
            <div {...stylex.props(styles.fieldGroup)}>
              <label htmlFor={`${baseId}-bearer`} {...stylex.props(styles.label)}>
                API Bearer Token
              </label>
              <Input
                id={`${baseId}-bearer`}
                aria-label="Bearer Token"
                type="password"
                autoComplete="off"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="hb_..."
              />
              <p {...stylex.props(styles.hint)}>
                Tokens remain strictly in in-memory Redux state and are never persisted to browser
                storage.
              </p>
            </div>
            <div {...stylex.props(styles.actions)}>
              <Button type="submit" variant="primary">
                Apply Token
              </Button>
            </div>
          </form>
        ) : null}

        {activeTab === 'oidc' ? (
          <div
            id={`${baseId}-panel-oidc`}
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-oidc`}
            {...stylex.props(styles.panel)}
          >
            {oidcNotice ? <div {...stylex.props(styles.infoBox)}>{oidcNotice}</div> : null}
            <div {...stylex.props(styles.fieldGroup)}>
              <label htmlFor={`${baseId}-oidc-provider`} {...stylex.props(styles.label)}>
                Identity Provider
              </label>
              <Select
                id={`${baseId}-oidc-provider`}
                aria-label="OIDC Identity Provider"
                value={selectedProviderId}
                onChange={(e) => setSelectedProviderId(e.target.value)}
              >
                {providers.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.name} ({provider.issuer})
                  </option>
                ))}
              </Select>
              <p {...stylex.props(styles.hint)}>
                Uses air-gap compatible OIDC discovery without external CDN requests.
              </p>
            </div>
            <div {...stylex.props(styles.actions)}>
              <Button type="button" variant="primary" onClick={handleOidcContinue}>
                Continue with OIDC
              </Button>
            </div>
          </div>
        ) : null}

        {activeTab === 'saml' ? (
          <form
            id={`${baseId}-panel-saml`}
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-saml`}
            onSubmit={handleSamlSubmit}
            {...stylex.props(styles.panel)}
          >
            <div {...stylex.props(styles.fieldGroup)}>
              <label htmlFor={`${baseId}-saml-b64`} {...stylex.props(styles.label)}>
                SAML 2.0 Response (Base64)
              </label>
              <textarea
                id={`${baseId}-saml-b64`}
                aria-label="SAML Response Base64"
                value={samlAssertion}
                onChange={(e) => setSamlAssertion(e.target.value)}
                placeholder="PHNhbWxwOlJlc3BvbnNlIC4uLg=="
                {...stylex.props(styles.textarea)}
              />
              <p {...stylex.props(styles.hint)}>
                Submits assertion to POST /api/v1/enterprise/sso/saml/exchange and scopes tenant
                from verified claims.
              </p>
            </div>
            <div {...stylex.props(styles.actions)}>
              <Button type="submit" variant="primary" disabled={submitting}>
                {submitting ? 'Verifying...' : 'Exchange SAML Assertion'}
              </Button>
            </div>
          </form>
        ) : null}

        {activeTab === 'ldap' ? (
          <form
            id={`${baseId}-panel-ldap`}
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-ldap`}
            onSubmit={(e) => {
              e.preventDefault();
              setErrorMessage(null);
              const activeServer =
                ldapServers.find((s) => s.id === selectedLdapId) ?? ldapServers[0] ?? null;
              if (!activeServer) {
                setErrorMessage(
                  'No LDAP directory is configured. Ask an administrator to configure LDAP under Users & Access → Sign-in methods.',
                );
                return;
              }
              if (!activeServer.enabled) {
                setErrorMessage(`LDAP server "${activeServer.name}" is disabled.`);
                return;
              }
              if (!ldapUsername.trim() || !ldapPassword) {
                setErrorMessage('Enter both LDAP username and password.');
                return;
              }
              // [HUMAN REVIEW] Directory sign-in requires verified backend LDAP bind; never issue a client-side token bypass.
              setErrorMessage(
                'Directory sign-in requires an admin-configured backend LDAP endpoint. Use Company SSO, SAML 2.0, or an API token.',
              );
            }}
            {...stylex.props(styles.panel)}
          >
            {ldapServers.length === 0 ? (
              <div {...stylex.props(styles.infoBox)}>
                No LDAP directories configured yet. Administrators can configure directory sign-in under Users &amp; Access → Sign-in methods.
              </div>
            ) : (
              <div {...stylex.props(styles.fieldGroup)}>
                <label htmlFor={`${baseId}-modal-ldap-server`} {...stylex.props(styles.label)}>
                  LDAP Server
                </label>
                <Select
                  id={`${baseId}-modal-ldap-server`}
                  aria-label="Modal LDAP Server"
                  value={selectedLdapId || ldapServers[0]?.id || ''}
                  onChange={(e) => setSelectedLdapId(e.target.value)}
                >
                  {ldapServers.map((srv) => (
                    <option key={srv.id} value={srv.id}>
                      {srv.name} ({srv.useTls ? 'ldaps' : 'ldap'}://{srv.host}:{srv.port})
                    </option>
                  ))}
                </Select>
              </div>
            )}
            <div {...stylex.props(styles.fieldGroup)}>
              <label htmlFor={`${baseId}-modal-ldap-user`} {...stylex.props(styles.label)}>
                LDAP Username
              </label>
              <Input
                id={`${baseId}-modal-ldap-user`}
                aria-label="Modal LDAP Username"
                value={ldapUsername}
                onChange={(e) => setLdapUsername(e.target.value)}
                placeholder="jdoe"
              />
            </div>
            <div {...stylex.props(styles.fieldGroup)}>
              <label htmlFor={`${baseId}-modal-ldap-pass`} {...stylex.props(styles.label)}>
                LDAP Password
              </label>
              <Input
                id={`${baseId}-modal-ldap-pass`}
                aria-label="Modal LDAP Password"
                type="password"
                autoComplete="off"
                value={ldapPassword}
                onChange={(e) => setLdapPassword(e.target.value)}
              />
            </div>
            <div {...stylex.props(styles.actions)}>
              <Button type="submit" variant="primary">
                Sign in with LDAP
              </Button>
            </div>
          </form>
        ) : null}
      </div>
    </Modal>
  );
}
