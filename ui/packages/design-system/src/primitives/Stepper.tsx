import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';
import { Icon } from './Icon';

export interface StepperStep {
  id: string;
  label: string;
  description?: string;
}

export interface StepperProps {
  steps: StepperStep[];
  activeIndex: number;
  ariaLabel?: string;
}

const styles = stylex.create({
  list: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    gap: tokens.spaceMd,
    listStyle: 'none',
    margin: 0,
    padding: 0,
  },
  step: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  circle: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '26px',
    height: '26px',
    borderRadius: tokens.radiusPill,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgSurfaceElevated,
    color: tokens.textMuted,
    fontSize: '12px',
    fontWeight: 600,
    fontFamily: tokens.fontMono,
    fontVariantNumeric: 'tabular-nums',
    flexShrink: 0,
  },
  circleActive: {
    borderColor: tokens.accentPrimary,
    backgroundColor: tokens.accentSoft,
    color: tokens.accentPrimary,
  },
  circleCompleted: {
    borderColor: tokens.statusOk,
    backgroundColor: tokens.statusOkSoft,
    color: tokens.statusOk,
  },
  textCol: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
  },
  label: {
    fontSize: '13px',
    fontWeight: 500,
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
  },
  labelActive: {
    color: tokens.textPrimary,
    fontWeight: 600,
  },
  description: {
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
});

export function Stepper({
  steps,
  activeIndex,
  ariaLabel = 'Steps',
}: StepperProps) {
  return (
    <nav aria-label={ariaLabel}>
      <ol {...stylex.props(styles.list)}>
        {steps.map((step, index) => {
          const isCompleted = index < activeIndex;
          const isActive = index === activeIndex;

          return (
            <li
              key={step.id}
              aria-current={isActive ? 'step' : undefined}
              {...stylex.props(styles.step)}
            >
              <span
                aria-hidden="true"
                {...stylex.props(
                  styles.circle,
                  isCompleted && styles.circleCompleted,
                  isActive && styles.circleActive,
                )}
              >
                {isCompleted ? <Icon name="check" size={14} /> : index + 1}
              </span>
              <div {...stylex.props(styles.textCol)}>
                <span
                  {...stylex.props(styles.label, isActive && styles.labelActive)}
                >
                  {step.label}
                </span>
                {step.description ? (
                  <span {...stylex.props(styles.description)}>
                    {step.description}
                  </span>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
