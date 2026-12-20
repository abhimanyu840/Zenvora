import { useId, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import * as stylex from '@stylexjs/stylex';
import {
  Badge,
  Button,
  Card,
  ZenvoraLogo,
  Icon,
  Input,
} from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { acceptInvite, classifyAuthError } from '../api/authApi';
import { ApiError } from '../api/client';
import { BRAND_CONFIG } from '../config/brand';
import { useI18n } from '../i18n';
import { setAuthSession } from '../store/authSlice';
import { useAppDispatch } from '../store/store';
import { setActiveTenantId } from '../store/uiShellSlice';

const styles = stylex.create({
  page: {
    minHeight: '100vh',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    paddingBlock: tokens.spaceXl,
    paddingInline: tokens.spaceLg,
    backgroundColor: tokens.bgCanvas,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  container: {
    width: '100%',
    maxWidth: '460px',
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceLg,
  },
  brandRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '10px',
  },
  brandName: {
    fontSize: '18px',
    fontWeight: 700,
    letterSpacing: '-0.02em',
    color: tokens.textPrimary,
  },
  header: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    marginBottom: tokens.spaceMd,
  },
  title: {
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    fontSize: '20px',
    fontWeight: 700,
    color: tokens.textPrimary,
  },
  subtitle: {
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    fontSize: '13px',
    color: tokens.textSecondary,
    lineHeight: 1.5,
  },
  noticeBox: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    paddingBlock: '10px',
    paddingInline: '12px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: tokens.bgSurfaceElevated,
    fontSize: '12px',
    color: tokens.textSecondary,
    marginBottom: tokens.spaceMd,
  },
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  fieldGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  label: {
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.textPrimary,
  },
  alert: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    paddingBlock: '10px',
    paddingInline: '12px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.statusCrit,
    backgroundColor: tokens.statusCritSoft,
    color: tokens.statusCrit,
    fontSize: '12px',
    lineHeight: 1.45,
  },
  alertTitle: {
    fontWeight: 700,
  },
  footerLinks: {
    display: 'flex',
    justifyContent: 'center',
    marginTop: tokens.spaceMd,
  },
  backLink: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    fontSize: '13px',
    fontWeight: 500,
    color: tokens.accentPrimary,
    textDecoration: 'none',
    borderRadius: tokens.radiusSm,
    paddingBlock: '4px',
    paddingInline: '8px',
    ':hover': {
      textDecoration: 'underline',
    },
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
    },
  },
});

interface InviteErrorState {
  title: string;
  message: string;
}

export function InvitePage() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { t } = useI18n();
  const nameInputId = useId();

  const inviteToken = searchParams.get('token')?.trim() ?? '';
  const previewRole = searchParams.get('role')?.trim() || '';
  const previewWorkspace = searchParams.get('workspace')?.trim() || '';

  const [displayName, setDisplayName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorState, setErrorState] = useState<InviteErrorState | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!inviteToken) {
      setErrorState({
        title: t('invite.invalidTitle'),
        message: t('invite.invalidMessage'),
      });
      return;
    }
    if (!displayName.trim()) {
      setErrorState({
        title: t('invite.displayNameLabel'),
        message: 'Please enter your full name to complete your workspace profile.',
      });
      return;
    }

    setSubmitting(true);
    setErrorState(null);
    try {
      const response = await acceptInvite({
        token: inviteToken,
        display_name: displayName.trim(),
      });
      dispatch(
        setAuthSession({
          token: response.token,
          authMethod: 'token',
          userLabel: response.display_name || response.email,
          role: response.role,
          email: response.email,
        }),
      );
      if (response.tenant_id) {
        dispatch(setActiveTenantId(response.tenant_id));
      }
      setDisplayName('');
      navigate('/home', { replace: true });
    } catch (err) {
      const detail =
        err instanceof ApiError
          ? (err.detail ?? err.message).toLowerCase()
          : String(err).toLowerCase();
      if (detail.includes('used') || detail.includes('already')) {
        setErrorState({
          title: t('invite.usedTitle'),
          message: t('invite.usedMessage'),
        });
      } else if (
        detail.includes('expired') ||
        (err instanceof ApiError && err.status === 410)
      ) {
        setErrorState({
          title: t('invite.expiredTitle'),
          message: t('invite.expiredMessage'),
        });
      } else {
        const guidance = classifyAuthError(err, { flow: 'invite' });
        setErrorState({
          title: guidance.code === 'invite_invalid' ? t('invite.invalidTitle') : guidance.title,
          message:
            guidance.code === 'invite_invalid'
              ? t('invite.invalidMessage')
              : `${guidance.message} ${guidance.nextStep}`,
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div {...stylex.props(styles.page)}>
      <div {...stylex.props(styles.container)}>
        <div {...stylex.props(styles.brandRow)}>
          <ZenvoraLogo size={28} />
          <span {...stylex.props(styles.brandName)}>{BRAND_CONFIG.name}</span>
        </div>

        <Card>
          <div {...stylex.props(styles.header)}>
            <h1 {...stylex.props(styles.title)}>{t('invite.title')}</h1>
            <p {...stylex.props(styles.subtitle)}>{t('invite.subtitle')}</p>
          </div>

          {!inviteToken ? (
            <div role="alert" aria-live="assertive" {...stylex.props(styles.alert)}>
              <span {...stylex.props(styles.alertTitle)}>{t('invite.invalidTitle')}</span>
              <span>{t('invite.invalidMessage')}</span>
            </div>
          ) : (
            <>
              <div {...stylex.props(styles.noticeBox)}>
                <span>{t('invite.assignedRoleLabel')}</span>
                <Badge tone="neutral">
                  {previewRole || 'Pre-assigned by administrator'}
                </Badge>
              </div>
              {previewWorkspace ? (
                <div {...stylex.props(styles.noticeBox)}>
                  <span>{t('profile.workspaceLabel')}</span>
                  <Badge tone="neutral">{previewWorkspace}</Badge>
                </div>
              ) : null}

              <form onSubmit={handleSubmit} {...stylex.props(styles.form)}>
                <div {...stylex.props(styles.fieldGroup)}>
                  <label htmlFor={nameInputId} {...stylex.props(styles.label)}>
                    {t('invite.displayNameLabel')}
                  </label>
                  <Input
                    id={nameInputId}
                    type="text"
                    autoComplete="name"
                    placeholder={t('invite.displayNamePlaceholder')}
                    value={displayName}
                    onChange={(e) => {
                      setDisplayName(e.target.value);
                      if (errorState) {
                        setErrorState(null);
                      }
                    }}
                  />
                </div>

                {errorState ? (
                  <div role="alert" aria-live="assertive" {...stylex.props(styles.alert)}>
                    <span {...stylex.props(styles.alertTitle)}>{errorState.title}</span>
                    <span>{errorState.message}</span>
                  </div>
                ) : null}

                <Button type="submit" variant="primary" disabled={submitting}>
                  <Icon name="shield" size={14} />
                  <span>{submitting ? 'Joining workspace...' : t('invite.acceptCta')}</span>
                </Button>
              </form>
            </>
          )}

          <div {...stylex.props(styles.footerLinks)}>
            <Link to="/login" {...stylex.props(styles.backLink)}>
              <span>Back to sign in</span>
            </Link>
          </div>
        </Card>
      </div>
    </div>
  );
}
