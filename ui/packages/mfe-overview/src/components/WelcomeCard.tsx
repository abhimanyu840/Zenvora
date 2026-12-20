import * as stylex from '@stylexjs/stylex';
import { Button, Card, Icon } from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import {
  dismissWelcome,
  setDataMode,
  startTour,
  useAppDispatch,
  useI18n,
} from '@zenvora/shell';

const styles = stylex.create({
  cardWrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
    padding: tokens.spaceSm,
    borderRadius: tokens.radiusMd,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.accentPrimary,
    backgroundColor: tokens.bgSurfaceElevated,
  },
  header: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: tokens.spaceMd,
  },
  titleGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceXs,
  },
  title: {
    margin: 0,
    fontSize: '17px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  subtitle: {
    margin: 0,
    fontSize: '13px',
    lineHeight: 1.5,
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
  },
  closeBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '28px',
    height: '28px',
    padding: 0,
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    backgroundColor: 'transparent',
    color: tokens.textSecondary,
    cursor: 'pointer',
    flexShrink: 0,
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
      color: tokens.textPrimary,
    },
    ':focus-visible': {
      outlineWidth: '2px',
      outlineStyle: 'solid',
      outlineColor: tokens.accentPrimary,
      outlineOffset: '2px',
    },
  },
  promisesGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
    gap: tokens.spaceSm,
  },
  promiseItem: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    paddingBlock: tokens.spaceSm,
    paddingInline: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.bgSurface,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
  },
  promiseTitle: {
    fontSize: '13px',
    fontWeight: 600,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  promiseDesc: {
    fontSize: '12px',
    lineHeight: 1.4,
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
});

export function WelcomeCard() {
  const { t, dictionary } = useI18n();
  const dispatch = useAppDispatch();
  const promises = dictionary.onboarding.welcome.promises;

  return (
    <Card>
      <section aria-label={t('onboarding.welcome.title')} {...stylex.props(styles.cardWrap)}>
        <div {...stylex.props(styles.header)}>
          <div {...stylex.props(styles.titleGroup)}>
            <h3 {...stylex.props(styles.title)}>{t('onboarding.welcome.title')}</h3>
            <p {...stylex.props(styles.subtitle)}>{t('onboarding.welcome.subtitle')}</p>
          </div>
          <button
            type="button"
            aria-label="Dismiss welcome"
            title="Dismiss"
            onClick={() => dispatch(dismissWelcome())}
            {...stylex.props(styles.closeBtn)}
          >
            <Icon name="close" size={14} />
          </button>
        </div>

        <div {...stylex.props(styles.promisesGrid)}>
          {promises.map((item) => (
            <div key={item.title} {...stylex.props(styles.promiseItem)}>
              <div {...stylex.props(styles.promiseTitle)}>{item.title}</div>
              <div {...stylex.props(styles.promiseDesc)}>{item.description}</div>
            </div>
          ))}
        </div>

        <div {...stylex.props(styles.actions)}>
          <Button type="button" variant="primary" onClick={() => dispatch(startTour())}>
            {t('onboarding.welcome.tourCta')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => dispatch(setDataMode('demo'))}
          >
            {t('onboarding.welcome.sampleDataCta')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => dispatch(dismissWelcome())}
          >
            {t('onboarding.welcome.dismissCta')}
          </Button>
        </div>
      </section>
    </Card>
  );
}
