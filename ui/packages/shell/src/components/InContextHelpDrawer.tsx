import type { ReactNode } from 'react';
import * as stylex from '@stylexjs/stylex';
import { useNavigate } from 'react-router';
import { Drawer } from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { useI18n } from '../i18n';
import { HELP_TOPIC_TO_SECTION } from '../data/helpDocs';
import { useAppDispatch, useAppSelector } from '../store/store';
import { closeHelpDrawer, type HelpTopicId } from '../store/uiShellSlice';

const styles = stylex.create({
  content: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  explanation: {
    margin: 0,
    fontSize: '13px',
    lineHeight: 1.55,
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
  },
  diagramFrame: {
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.bgSurface,
    padding: tokens.spaceMd,
  },
  diagramSvg: {
    display: 'block',
    width: '100%',
    height: 'auto',
  },
  guideLink: {
    display: 'inline-flex',
    alignItems: 'center',
    fontSize: '13px',
    fontWeight: 600,
    color: tokens.accentPrimary,
    textDecoration: 'none',
    fontFamily: tokens.fontSans,
    ':hover': {
      textDecoration: 'underline',
    },
  },
});

function renderTopicDiagram(topic: HelpTopicId): ReactNode {
  const accent = 'var(--hb-accent-primary, #3b82f6)';
  const surface = 'var(--hb-bg-surface-elevated, #1e293b)';
  const border = 'var(--hb-border-strong, #334155)';
  const text = 'var(--hb-text-primary, #f8fafc)';
  const muted = 'var(--hb-text-muted, #94a3b8)';
  const ok = 'var(--hb-status-ok, #22c55e)';
  const warn = 'var(--hb-status-warn, #f59e0b)';

  switch (topic) {
    case 'hosts':
      return (
        <>
          <rect x="16" y="20" width="90" height="44" rx="6" fill={surface} stroke={border} />
          <circle cx="32" cy="42" r="5" fill={ok} />
          <rect x="44" y="34" width="48" height="6" rx="2" fill={text} opacity="0.8" />
          <rect x="44" y="45" width="32" height="5" rx="2" fill={muted} opacity="0.6" />
          <rect x="16" y="76" width="90" height="44" rx="6" fill={surface} stroke={border} />
          <circle cx="32" cy="98" r="5" fill={warn} />
          <rect x="44" y="90" width="48" height="6" rx="2" fill={text} opacity="0.8" />
          <rect x="44" y="101" width="36" height="5" rx="2" fill={muted} opacity="0.6" />
          <path d="M116 42h36M116 98h36M152 42v56M152 70h28" stroke={accent} strokeWidth="2" fill="none" />
          <rect x="184" y="36" width="120" height="68" rx="8" fill={surface} stroke={accent} />
          <path d="M198 86l22-18 18 10 26-24 22 14" stroke={accent} strokeWidth="2.5" fill="none" />
        </>
      );
    case 'problems':
      return (
        <>
          <rect x="16" y="24" width="120" height="36" rx="6" fill={surface} stroke={warn} />
          <circle cx="32" cy="42" r="5" fill={warn} />
          <rect x="44" y="38" width="76" height="7" rx="2" fill={text} opacity="0.85" />
          <path d="M136 42h34" stroke={accent} strokeWidth="2" strokeDasharray="4 3" />
          <rect x="170" y="18" width="134" height="104" rx="8" fill={surface} stroke={accent} />
          <rect x="184" y="32" width="84" height="7" rx="2" fill={accent} />
          <rect x="184" y="48" width="104" height="6" rx="2" fill={text} opacity="0.7" />
          <rect x="184" y="64" width="96" height="6" rx="2" fill={muted} opacity="0.7" />
          <rect x="184" y="84" width="72" height="22" rx="4" fill={accent} opacity="0.2" stroke={accent} />
        </>
      );
    case 'alerts':
      return (
        <>
          <path d="M24 96c24-4 38-36 58-42 20-6 34 26 62 12" stroke={accent} strokeWidth="2.5" fill="none" />
          <line x1="20" y1="54" x2="150" y2="54" stroke={warn} strokeWidth="1.5" strokeDasharray="4 3" />
          <path d="M156 68h32" stroke={accent} strokeWidth="2" />
          <rect x="192" y="34" width="110" height="72" rx="8" fill={surface} stroke={border} />
          <circle cx="212" cy="56" r="6" fill={ok} />
          <rect x="226" y="52" width="60" height="7" rx="2" fill={text} opacity="0.8" />
          <circle cx="212" cy="82" r="6" fill={accent} />
          <rect x="226" y="78" width="54" height="7" rx="2" fill={muted} opacity="0.8" />
        </>
      );
    case 'logs':
      return (
        <>
          <rect x="16" y="20" width="288" height="24" rx="5" fill={surface} stroke={accent} />
          <rect x="28" y="29" width="110" height="6" rx="2" fill={muted} />
          <rect x="16" y="54" width="288" height="66" rx="6" fill={surface} stroke={border} />
          <rect x="28" y="66" width="38" height="8" rx="2" fill={warn} />
          <rect x="74" y="67" width="190" height="6" rx="2" fill={text} opacity="0.75" />
          <rect x="28" y="84" width="38" height="8" rx="2" fill={ok} />
          <rect x="74" y="85" width="160" height="6" rx="2" fill={muted} opacity="0.75" />
          <rect x="28" y="102" width="38" height="8" rx="2" fill={accent} />
          <rect x="74" y="103" width="205" height="6" rx="2" fill={muted} opacity="0.75" />
        </>
      );
    case 'topology':
      return (
        <>
          <line x1="74" y1="68" x2="160" y2="40" stroke={border} strokeWidth="2" />
          <line x1="74" y1="68" x2="160" y2="96" stroke={accent} strokeWidth="2" />
          <line x1="160" y1="40" x2="250" y2="68" stroke={border} strokeWidth="2" />
          <line x1="160" y1="96" x2="250" y2="68" stroke={accent} strokeWidth="2" />
          <circle cx="74" cy="68" r="18" fill={surface} stroke={ok} strokeWidth="2" />
          <circle cx="160" cy="40" r="16" fill={surface} stroke={border} strokeWidth="2" />
          <circle cx="160" cy="96" r="16" fill={surface} stroke={warn} strokeWidth="2" />
          <circle cx="250" cy="68" r="18" fill={surface} stroke={accent} strokeWidth="2" />
        </>
      );
    case 'connections':
      return (
        <>
          <rect x="18" y="28" width="84" height="36" rx="6" fill={surface} stroke={border} />
          <rect x="18" y="76" width="84" height="36" rx="6" fill={surface} stroke={border} />
          <path d="M102 46h42l12 24M102 94h42l12-24" stroke={accent} strokeWidth="2" fill="none" />
          <rect x="156" y="42" width="144" height="56" rx="8" fill={surface} stroke={accent} />
          <circle cx="178" cy="70" r="8" fill={ok} />
          <rect x="196" y="62" width="84" height="7" rx="2" fill={text} opacity="0.85" />
          <rect x="196" y="75" width="60" height="5" rx="2" fill={muted} opacity="0.7" />
        </>
      );
    case 'admin':
      return (
        <>
          <rect x="20" y="24" width="116" height="92" rx="8" fill={surface} stroke={border} />
          <circle cx="48" cy="52" r="12" fill={accent} opacity="0.25" stroke={accent} />
          <rect x="34" y="74" width="88" height="6" rx="2" fill={text} opacity="0.8" />
          <rect x="34" y="88" width="64" height="6" rx="2" fill={muted} opacity="0.7" />
          <rect x="154" y="24" width="146" height="92" rx="8" fill={surface} stroke={accent} />
          <rect x="172" y="42" width="100" height="7" rx="2" fill={ok} />
          <rect x="172" y="62" width="110" height="6" rx="2" fill={text} opacity="0.75" />
          <rect x="172" y="80" width="90" height="6" rx="2" fill={muted} opacity="0.75" />
        </>
      );
    case 'metrics':
      return (
        <>
          <rect x="16" y="20" width="288" height="24" rx="5" fill={surface} stroke={border} />
          <rect x="28" y="28" width="90" height="7" rx="2" fill={accent} />
          <rect x="130" y="28" width="64" height="7" rx="2" fill={muted} opacity="0.7" />
          <rect x="16" y="52" width="288" height="68" rx="6" fill={surface} stroke={accent} />
          <path d="M28 104l42-22 36 12 44-28 42 16 48-24 40 12" stroke={accent} strokeWidth="2.5" fill="none" />
          <path d="M28 110l42-10 36 4 44-14 42 8 48-12 40 6" stroke={ok} strokeWidth="1.5" strokeDasharray="4 3" fill="none" />
        </>
      );
    case 'dashboards':
      return (
        <>
          <rect x="16" y="20" width="90" height="42" rx="6" fill={surface} stroke={ok} />
          <rect x="115" y="20" width="90" height="42" rx="6" fill={surface} stroke={accent} />
          <rect x="214" y="20" width="90" height="42" rx="6" fill={surface} stroke={border} />
          <rect x="16" y="72" width="140" height="48" rx="6" fill={surface} stroke={border} />
          <path d="M28 108l26-16 24 8 28-18 32 10" stroke={accent} strokeWidth="2" fill="none" />
          <rect x="164" y="72" width="140" height="48" rx="6" fill={surface} stroke={border} />
          <rect x="178" y="96" width="18" height="16" rx="2" fill={accent} opacity="0.7" />
          <rect x="204" y="88" width="18" height="24" rx="2" fill={ok} opacity="0.8" />
          <rect x="230" y="92" width="18" height="20" rx="2" fill={warn} opacity="0.8" />
          <rect x="256" y="84" width="18" height="28" rx="2" fill={accent} />
        </>
      );
    case 'reports':
      return (
        <>
          <rect x="24" y="18" width="128" height="104" rx="6" fill={surface} stroke={accent} />
          <rect x="40" y="34" width="76" height="8" rx="2" fill={accent} />
          <rect x="40" y="52" width="96" height="6" rx="2" fill={text} opacity="0.75" />
          <rect x="40" y="66" width="84" height="6" rx="2" fill={muted} opacity="0.75" />
          <rect x="40" y="84" width="44" height="18" rx="4" fill={ok} opacity="0.25" stroke={ok} />
          <path d="M160 70h32" stroke={accent} strokeWidth="2" />
          <rect x="196" y="34" width="104" height="72" rx="8" fill={surface} stroke={border} />
          <circle cx="216" cy="56" r="6" fill={ok} />
          <rect x="230" y="52" width="54" height="6" rx="2" fill={text} opacity="0.8" />
          <circle cx="216" cy="82" r="6" fill={accent} />
          <rect x="230" y="78" width="50" height="6" rx="2" fill={muted} opacity="0.8" />
        </>
      );
    case 'slos':
      return (
        <>
          <rect x="16" y="20" width="136" height="100" rx="8" fill={surface} stroke={ok} />
          <circle cx="84" cy="64" r="24" fill="none" stroke={border} strokeWidth="6" />
          <circle cx="84" cy="64" r="24" fill="none" stroke={ok} strokeWidth="6" strokeDasharray="126 30" />
          <rect x="52" y="98" width="64" height="6" rx="2" fill={text} opacity="0.8" />
          <rect x="164" y="20" width="140" height="44" rx="6" fill={surface} stroke={border} />
          <rect x="178" y="34" width="88" height="6" rx="2" fill={text} opacity="0.8" />
          <rect x="178" y="46" width="112" height="6" rx="2" fill={accent} opacity="0.75" />
          <rect x="164" y="76" width="140" height="44" rx="6" fill={surface} stroke={warn} />
          <rect x="178" y="90" width="76" height="6" rx="2" fill={warn} />
          <rect x="178" y="102" width="98" height="6" rx="2" fill={muted} opacity="0.75" />
        </>
      );
    case 'home':
    default:
      return (
        <>
          <rect x="16" y="20" width="88" height="40" rx="6" fill={surface} stroke={ok} />
          <rect x="116" y="20" width="88" height="40" rx="6" fill={surface} stroke={accent} />
          <rect x="216" y="20" width="88" height="40" rx="6" fill={surface} stroke={warn} />
          <rect x="16" y="72" width="288" height="48" rx="6" fill={surface} stroke={border} />
          <rect x="30" y="86" width="140" height="7" rx="2" fill={text} opacity="0.8" />
          <rect x="30" y="100" width="210" height="5" rx="2" fill={muted} opacity="0.7" />
        </>
      );
  }
}

export function InContextHelpDrawer() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { t, dictionary } = useI18n();
  const topic = useAppSelector((s) => s.uiShell.helpDrawerTopic);

  if (!topic) {
    return null;
  }

  const copy = dictionary.inContextHelp.topics[topic];
  const guideSection = HELP_TOPIC_TO_SECTION[topic] ?? 'getting-started';
  const guidePath = `/help/guides?section=${guideSection}`;

  return (
    <Drawer
      open={true}
      onClose={() => dispatch(closeHelpDrawer())}
      title={copy.title}
      side="right"
    >
      <div data-testid="in-context-help-drawer" {...stylex.props(styles.content)}>
        <p {...stylex.props(styles.explanation)}>{copy.explanation}</p>
        <div {...stylex.props(styles.diagramFrame)}>
          <svg
            viewBox="0 0 320 140"
            role="img"
            aria-label={copy.title}
            {...stylex.props(styles.diagramSvg)}
          >
            {renderTopicDiagram(topic)}
          </svg>
        </div>
        <a
          href={`#${guidePath}`}
          onClick={(e) => {
            e.preventDefault();
            dispatch(closeHelpDrawer());
            navigate(guidePath);
          }}
          {...stylex.props(styles.guideLink)}
        >
          {t('inContextHelp.openFullGuide')}
        </a>
      </div>
    </Drawer>
  );
}
