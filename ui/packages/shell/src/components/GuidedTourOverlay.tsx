import { useEffect, useRef } from 'react';
import * as stylex from '@stylexjs/stylex';
import { useNavigate } from 'react-router';
import { Badge, Button, Modal } from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { useI18n } from '../i18n';
import { useAppDispatch, useAppSelector } from '../store/store';
import { setTourStep, stopTour } from '../store/uiShellSlice';

const styles = stylex.create({
  body: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  stepRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  stepTitle: {
    margin: 0,
    fontSize: '16px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  stepDesc: {
    margin: 0,
    fontSize: '13px',
    lineHeight: 1.55,
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
  },
  dots: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
  },
  dot: {
    width: '8px',
    height: '8px',
    borderRadius: tokens.radiusPill,
    backgroundColor: tokens.borderStrong,
  },
  dotActive: {
    width: '18px',
    backgroundColor: tokens.accentPrimary,
  },
  footer: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    gap: tokens.spaceSm,
  },
  navBtns: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
});

export function GuidedTourOverlay() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { t, dictionary } = useI18n();
  const tourOpen = useAppSelector((s) => s.uiShell.tourOpen);
  const tourStep = useAppSelector((s) => s.uiShell.tourStep);
  const footerRef = useRef<HTMLDivElement>(null);

  const steps = dictionary.tour.steps;
  const total = steps.length;
  const clampedIndex = Math.max(0, Math.min(total - 1, tourStep));
  const currentStep = steps[clampedIndex];
  const isFirst = clampedIndex === 0;
  const isLast = clampedIndex === total - 1;

  useEffect(() => {
    if (!tourOpen) {
      return;
    }
    footerRef.current?.querySelector<HTMLButtonElement>('[data-tour-next="true"]')?.focus();
  }, [tourOpen, clampedIndex]);

  useEffect(() => {
    if (!tourOpen) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight' && !isLast) {
        event.preventDefault();
        const nextIdx = clampedIndex + 1;
        dispatch(setTourStep(nextIdx));
        navigate(steps[nextIdx].route);
      } else if (event.key === 'ArrowLeft' && !isFirst) {
        event.preventDefault();
        const prevIdx = clampedIndex - 1;
        dispatch(setTourStep(prevIdx));
        navigate(steps[prevIdx].route);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tourOpen, clampedIndex, isFirst, isLast, steps, dispatch, navigate]);

  if (!tourOpen || !currentStep) {
    return null;
  }

  const goToStep = (nextIndex: number) => {
    const bounded = Math.max(0, Math.min(total - 1, nextIndex));
    dispatch(setTourStep(bounded));
    navigate(steps[bounded].route);
  };

  return (
    <Modal
      open={true}
      onClose={() => dispatch(stopTour())}
      title={t('tour.title')}
      size="sm"
      footer={
        <div ref={footerRef} data-testid="guided-tour-footer" {...stylex.props(styles.footer)}>
          <Button type="button" variant="secondary" onClick={() => dispatch(stopTour())}>
            {t('tour.skip')}
          </Button>
          <div {...stylex.props(styles.navBtns)}>
            {!isFirst ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => goToStep(clampedIndex - 1)}
              >
                {t('tour.back')}
              </Button>
            ) : null}
            <Button
              data-tour-next="true"
              type="button"
              variant="primary"
              onClick={() => {
                if (isLast) {
                  dispatch(stopTour());
                } else {
                  goToStep(clampedIndex + 1);
                }
              }}
            >
              {isLast ? t('tour.finish') : t('tour.next')}
            </Button>
          </div>
        </div>
      }
    >
      <div data-testid="guided-tour-overlay" {...stylex.props(styles.body)}>
        <div {...stylex.props(styles.stepRow)}>
          <Badge tone="neutral">
            {t('tour.stepCounter', { current: clampedIndex + 1, total })}
          </Badge>
          <div aria-hidden="true" {...stylex.props(styles.dots)}>
            {steps.map((step, idx) => (
              <span
                key={step.id}
                {...stylex.props(styles.dot, idx === clampedIndex && styles.dotActive)}
              />
            ))}
          </div>
        </div>
        <h3 {...stylex.props(styles.stepTitle)}>{currentStep.title}</h3>
        <p {...stylex.props(styles.stepDesc)}>{currentStep.description}</p>
      </div>
    </Modal>
  );
}
