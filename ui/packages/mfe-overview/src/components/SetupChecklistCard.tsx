import { useEffect, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { Badge, Button, Card, Icon } from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import {
  apiFetch,
  useI18n,
  type DataMode,
  type OverviewResponse,
} from '@zenvora/shell';

export interface SetupChecklistCardProps {
  overview: OverviewResponse;
  dataMode: DataMode;
  token: string | null;
  onDismiss: () => void;
  defaultCollapsed?: boolean;
}

interface SecondaryCounts {
  alertRules: number;
  webhooks: number;
  tokens: number;
}

const DEMO_COUNTS: SecondaryCounts = {
  alertRules: 3,
  webhooks: 1,
  tokens: 2,
};

const EMPTY_COUNTS: SecondaryCounts = {
  alertRules: 0,
  webhooks: 0,
  tokens: 0,
};

function extractCount(result: PromiseSettledResult<unknown>): number {
  if (result.status !== 'fulfilled' || result.value == null) {
    return 0;
  }
  const value = result.value;
  if (Array.isArray(value)) {
    return value.length;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    for (const key of ['items', 'rules', 'webhooks', 'tokens', 'users', 'data']) {
      if (Array.isArray(obj[key])) {
        return obj[key].length;
      }
    }
    if (typeof obj.total === 'number') {
      return obj.total;
    }
    if (typeof obj.count === 'number') {
      return obj.count;
    }
  }
  return 0;
}

const styles = stylex.create({
  wrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  header: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  titleGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceXs,
  },
  title: {
    margin: 0,
    fontSize: '15px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  subtitle: {
    margin: 0,
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  headerActions: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  chipBar: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  chipLeft: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spaceSm,
  },
  chipLabel: {
    fontSize: '13px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  progressTrack: {
    width: '100%',
    height: '6px',
    borderRadius: tokens.radiusPill,
    backgroundColor: tokens.bgSurfaceElevated,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: tokens.radiusPill,
    backgroundColor: tokens.accentPrimary,
    transitionProperty: 'width',
    transitionDuration: '180ms',
    transitionTimingFunction: 'ease-out',
  },
  stepList: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceXs,
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  stepRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    paddingBlock: tokens.spaceSm,
    paddingInline: tokens.spaceMd,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.bgSurfaceElevated,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
  },
  stepLeft: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: tokens.spaceSm,
    minWidth: 0,
    flex: '1 1 240px',
  },
  statusDot: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '20px',
    height: '20px',
    borderRadius: tokens.radiusPill,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    color: tokens.textMuted,
    flexShrink: 0,
    marginTop: '1px',
  },
  statusDotDone: {
    backgroundColor: tokens.statusOkSoft,
    borderColor: tokens.statusOk,
    color: tokens.statusOk,
  },
  stepText: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
  },
  stepTitle: {
    fontSize: '13px',
    fontWeight: 600,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  stepDesc: {
    fontSize: '12px',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  stepLink: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.accentPrimary,
    textDecoration: 'none',
    fontFamily: tokens.fontSans,
    ':hover': {
      textDecoration: 'underline',
    },
  },
});

export function SetupChecklistCard({
  overview,
  dataMode,
  token,
  onDismiss,
  defaultCollapsed,
}: SetupChecklistCardProps) {
  const { t, dictionary } = useI18n();
  const [liveCounts, setLiveCounts] = useState<SecondaryCounts>(EMPTY_COUNTS);
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);

  useEffect(() => {
    if (dataMode === 'demo' || !token) {
      return;
    }

    const controller = new AbortController();
    let active = true;

    void Promise.allSettled([
      apiFetch<unknown>('/api/v1/alerts/rules', token, {
        method: 'GET',
        signal: controller.signal,
      }),
      apiFetch<unknown>('/api/v1/alerts/webhooks', token, {
        method: 'GET',
        signal: controller.signal,
      }),
      apiFetch<unknown>('/api/v1/auth/tokens', token, {
        method: 'GET',
        signal: controller.signal,
      }),
    ]).then(([rulesRes, webhooksRes, tokensRes]) => {
      if (!active || controller.signal.aborted) {
        return;
      }
      setLiveCounts({
        alertRules: extractCount(rulesRes),
        webhooks: extractCount(webhooksRes),
        tokens: extractCount(tokensRes),
      });
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [dataMode, token]);

  const counts = dataMode === 'demo' ? DEMO_COUNTS : liveCounts;
  const stepDefs = dictionary.onboarding.checklist.steps;

  const steps = [
    {
      id: stepDefs[0]?.id ?? 'first-server',
      title: stepDefs[0]?.title ?? 'Add your first server',
      description:
        stepDefs[0]?.description ??
        'Install a lightweight monitor or connect a remote device.',
      href: '#/integrations?wizard=add-server',
      cta: stepDefs[0]?.cta ?? 'Add server',
      done: (overview.active_hosts ?? 0) > 0,
    },
    {
      id: stepDefs[1]?.id ?? 'first-alert',
      title: stepDefs[1]?.title ?? 'Create your first alert rule',
      description:
        stepDefs[1]?.description ??
        'Get notified when CPU, memory, or availability crosses a threshold.',
      href: '#/alert-rules',
      cta: stepDefs[1]?.cta ?? 'Create rule',
      done: counts.alertRules > 0,
    },
    {
      id: stepDefs[2]?.id ?? 'notification-channel',
      title: stepDefs[2]?.title ?? 'Add a notification channel',
      description:
        stepDefs[2]?.description ??
        'Route alerts to email, webhook, or your incident desk.',
      href: '#/alert-rules',
      cta: stepDefs[2]?.cta ?? 'Configure channel',
      done: counts.webhooks > 0,
    },
    {
      id: stepDefs[3]?.id ?? 'invite-teammate',
      title: stepDefs[3]?.title ?? 'Invite a teammate',
      description:
        stepDefs[3]?.description ?? 'Grant operator or viewer access for your team.',
      href: '#/admin/users',
      cta: stepDefs[3]?.cta ?? 'Manage access',
      done: counts.tokens > 0,
    },
    {
      id: stepDefs[4]?.id ?? 'connect-tool',
      title: stepDefs[4]?.title ?? 'Connect an existing tool (optional)',
      description:
        stepDefs[4]?.description ??
        'Sync inventory or incidents from ServiceNow, Dynatrace, or ManageEngine.',
      href: '#/integrations',
      cta: stepDefs[4]?.cta ?? 'Connect tool',
      done: (overview.connectors ?? []).length > 0,
    },
    {
      id: stepDefs[5]?.id ?? 'ai-explanations',
      title: stepDefs[5]?.title ?? 'Turn on AI explanations (optional)',
      description:
        stepDefs[5]?.description ??
        'Enable local plain-language incident summaries inside your network.',
      href: '#/integrations',
      cta: stepDefs[5]?.cta ?? 'Review settings',
      done: Boolean(
        overview.ai_engine &&
          (overview.ai_engine.provider !== 'template' ||
            overview.ai_engine.status === 'healthy'),
      ),
    },
  ];

  const completedCount = steps.filter((step) => step.done).length;
  const pct = Math.round((completedCount / steps.length) * 100);
  const isCollapsed =
    userExpanded !== null
      ? !userExpanded
      : (defaultCollapsed ?? completedCount >= 4);

  if (isCollapsed) {
    return (
      <Card>
        <section
          aria-label={t('onboarding.checklist.title')}
          data-testid="setup-checklist-chip"
          {...stylex.props(styles.chipBar)}
        >
          <div {...stylex.props(styles.chipLeft)}>
            <span {...stylex.props(styles.chipLabel)}>
              {t('home.checklist.chipLabel', {
                done: completedCount,
                total: steps.length,
              })}
            </span>
            <Badge tone={completedCount === steps.length ? 'ok' : 'neutral'}>
              {t('onboarding.checklist.progressLabel', {
                done: completedCount,
                total: steps.length,
              })}
            </Badge>
          </div>
          <div {...stylex.props(styles.headerActions)}>
            <Button
              type="button"
              variant="secondary"
              aria-expanded={false}
              onClick={() => setUserExpanded(true)}
            >
              {t('home.checklist.expandLabel')}
            </Button>
            <Button type="button" variant="secondary" onClick={onDismiss}>
              {t('onboarding.checklist.dismissLabel')}
            </Button>
          </div>
        </section>
      </Card>
    );
  }

  return (
    <Card>
      <section aria-label={t('onboarding.checklist.title')} {...stylex.props(styles.wrap)}>
        <div {...stylex.props(styles.header)}>
          <div {...stylex.props(styles.titleGroup)}>
            <h3 {...stylex.props(styles.title)}>{t('onboarding.checklist.title')}</h3>
            <p {...stylex.props(styles.subtitle)}>{t('onboarding.checklist.subtitle')}</p>
          </div>
          <div {...stylex.props(styles.headerActions)}>
            <Badge tone={completedCount === steps.length ? 'ok' : 'neutral'}>
              {t('onboarding.checklist.progressLabel', {
                done: completedCount,
                total: steps.length,
              })}
            </Badge>
            <Button
              type="button"
              variant="secondary"
              aria-expanded={true}
              onClick={() => setUserExpanded(false)}
            >
              {t('home.checklist.collapseLabel')}
            </Button>
            <Button type="button" variant="secondary" onClick={onDismiss}>
              {t('onboarding.checklist.dismissLabel')}
            </Button>
          </div>
        </div>

        <div
          role="progressbar"
          aria-label={t('onboarding.checklist.title')}
          aria-valuemin={0}
          aria-valuemax={steps.length}
          aria-valuenow={completedCount}
          {...stylex.props(styles.progressTrack)}
        >
          <div style={{ width: `${pct}%` }} {...stylex.props(styles.progressFill)} />
        </div>

        <ul {...stylex.props(styles.stepList)}>
          {steps.map((step) => (
            <li key={step.id} {...stylex.props(styles.stepRow)}>
              <div {...stylex.props(styles.stepLeft)}>
                <span
                  aria-hidden="true"
                  {...stylex.props(styles.statusDot, step.done && styles.statusDotDone)}
                >
                  {step.done ? <Icon name="check" size={14} /> : null}
                </span>
                <div {...stylex.props(styles.stepText)}>
                  <span {...stylex.props(styles.stepTitle)}>{step.title}</span>
                  <span {...stylex.props(styles.stepDesc)}>{step.description}</span>
                </div>
              </div>
              <a href={step.href} {...stylex.props(styles.stepLink)}>
                <span>{step.cta}</span>
                <Icon name="chevronRight" size={14} />
              </a>
            </li>
          ))}
        </ul>
      </section>
    </Card>
  );
}
