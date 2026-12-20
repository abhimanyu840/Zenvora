import { useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import * as stylex from '@stylexjs/stylex';
import { Button, Input, Modal } from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { useI18n } from '../i18n';
import {
  expireSession,
  setReauthRequired,
  touchSessionActivity,
} from '../store/authSlice';
import { useAppDispatch } from '../store/store';

export interface IdleTimeoutModalProps {
  open: boolean;
  mode: 'idle' | 'reauth';
  remainingSeconds?: number;
  onStaySignedIn?: () => void;
  onSignOut?: () => void;
  onReauthSuccess?: () => void;
  onCancelReauth?: () => void;
}

const styles = stylex.create({
  body: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
    fontSize: '13px',
    color: tokens.textSecondary,
    lineHeight: 1.5,
  },
  message: {
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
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
    paddingBlock: '8px',
    paddingInline: '12px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.statusCrit,
    backgroundColor: tokens.statusCritSoft,
    color: tokens.statusCrit,
    fontSize: '12px',
    fontWeight: 500,
  },
  footer: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: tokens.spaceSm,
  },
});

export function IdleTimeoutModal({
  open,
  mode,
  remainingSeconds = 60,
  onStaySignedIn,
  onSignOut,
  onReauthSuccess,
  onCancelReauth,
}: IdleTimeoutModalProps) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { t } = useI18n();
  const reauthInputId = useId();

  const [reauthToken, setReauthToken] = useState('');
  const [reauthError, setReauthError] = useState<string | null>(null);

  const handleStaySignedIn = () => {
    dispatch(touchSessionActivity());
    onStaySignedIn?.();
  };

  const handleSignOut = () => {
    dispatch(expireSession(t('login.errors.expiredSession.message')));
    onSignOut?.();
    navigate('/login');
  };

  const handleCancelReauth = () => {
    setReauthToken('');
    setReauthError(null);
    dispatch(setReauthRequired(false));
    onCancelReauth?.();
  };

  const handleReauthSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!reauthToken.trim()) {
      setReauthError('Enter your API token or credential to confirm your identity.');
      return;
    }
    setReauthToken('');
    setReauthError(null);
    dispatch(touchSessionActivity());
    dispatch(setReauthRequired(false));
    onReauthSuccess?.();
  };

  if (mode === 'idle') {
    return (
      <Modal
        open={open}
        onClose={handleStaySignedIn}
        title={t('session.idleTitle')}
        size="sm"
        footer={
          <div {...stylex.props(styles.footer)}>
            <Button type="button" variant="danger" onClick={handleSignOut}>
              {t('session.signOut')}
            </Button>
            <Button type="button" variant="primary" onClick={handleStaySignedIn}>
              {t('session.staySignedIn')}
            </Button>
          </div>
        }
      >
        <div {...stylex.props(styles.body)}>
          <p {...stylex.props(styles.message)}>
            {t('session.idleBody', { seconds: remainingSeconds })}
          </p>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      open={open}
      onClose={handleCancelReauth}
      title={t('session.reauthTitle')}
      size="sm"
      footer={
        <div {...stylex.props(styles.footer)}>
          <Button type="button" variant="secondary" onClick={handleCancelReauth}>
            {t('session.reauthCancel')}
          </Button>
          <Button type="submit" form={`${reauthInputId}-form`} variant="primary">
            {t('session.reauthConfirm')}
          </Button>
        </div>
      }
    >
      <form
        id={`${reauthInputId}-form`}
        onSubmit={handleReauthSubmit}
        {...stylex.props(styles.body)}
      >
        <p {...stylex.props(styles.message)}>{t('session.reauthBody')}</p>
        <div {...stylex.props(styles.fieldGroup)}>
          <label htmlFor={reauthInputId} {...stylex.props(styles.label)}>
            API token
          </label>
          <Input
            id={reauthInputId}
            type="password"
            autoComplete="current-password"
            placeholder="hb_..."
            value={reauthToken}
            onChange={(e) => {
              setReauthToken(e.target.value);
              if (reauthError) {
                setReauthError(null);
              }
            }}
          />
        </div>
        {reauthError ? (
          <div role="alert" aria-live="assertive" {...stylex.props(styles.alert)}>
            {reauthError}
          </div>
        ) : null}
      </form>
    </Modal>
  );
}
