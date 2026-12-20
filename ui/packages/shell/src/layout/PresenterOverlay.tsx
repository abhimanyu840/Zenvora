import * as stylex from '@stylexjs/stylex';
import { useNavigate } from 'react-router';
import { Badge, Button, Card } from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { useAppDispatch, useAppSelector } from '../store/store';
import {
  setPresenterAudience,
  setPresenterMode,
  stepScenario,
  type PresenterAudience,
  type ScenarioStep,
} from '../store/uiShellSlice';

interface StepNarrative {
  title: string;
  route: string;
  routeLabel: string;
  nextHint: string;
  points: Record<PresenterAudience, readonly string[]>;
}

const AUDIENCE_OPTIONS: ReadonlyArray<{ id: PresenterAudience; label: string }> = [
  { id: 'noc', label: 'NOC' },
  { id: 'sre', label: 'SRE' },
  { id: 'executive', label: 'Executive' },
  { id: 'security', label: 'Security' },
];

const STEP_NARRATIVES: Record<ScenarioStep, StepNarrative> = {
  0: {
    title: '1. Baseline Fleet & Hybrid Ingestion',
    route: '/home',
    routeLabel: 'Home Overview',
    nextHint: 'Next: inspect service dependencies on the Service Map.',
    points: {
      noc: [
        'Single pane across 1,248 hosts combining Rust agents and agentless collectors.',
        'Health summary and active problem counts update in real time without console hopping.',
      ],
      sre: [
        'Host agents run under 10 MB RSS while streaming 48.6k metrics/sec over mTLS.',
        'ServiceNow CMDB, Dynatrace, and ManageEngine feeds merge into one canonical inventory.',
      ],
      executive: [
        'Sit on top of existing monitoring investments without a rip-and-replace project.',
        '94% alert noise reduction surfaces only actionable problems to operators.',
      ],
      security: [
        'All agent traffic terminates at the mTLS SPIFFE SAN gateway (:9443).',
        'No database drivers or credentials ever ship inside the host agent binary.',
      ],
    },
  },
  1: {
    title: '2. Service Dependency Blast Radius',
    route: '/service-map',
    routeLabel: 'Service Map',
    nextHint: 'Next: review how 142 raw alerts collapse into 3 correlated problems.',
    points: {
      noc: [
        'Visualizes upstream and downstream blast radius in one dependency graph.',
        'Highlights degraded edges immediately so L1/L2 teams avoid chasing symptoms.',
      ],
      sre: [
        'Deterministic 2-hop BFS traversal links infrastructure, DB, and app tiers.',
        'Weighted entity resolution reconciles CMDB CIs with live agent telemetry.',
      ],
      executive: [
        'Eliminates war-room finger-pointing by showing exact service impact.',
        'Faster triage reduces customer-facing downtime across critical workloads.',
      ],
      security: [
        'Topology correlation runs inside your network boundary with tenant-scoped RLS.',
        'No external SaaS graph upload required to map internal services.',
      ],
    },
  },
  2: {
    title: '3. Deterministic Correlation & Noise Reduction',
    route: '/problems',
    routeLabel: 'Problems',
    nextHint: 'Next: inspect live CPU/memory saturation in Metrics.',
    points: {
      noc: [
        '142 raw alerts are grouped into 3 prioritized problems with clear severity.',
        'Operators acknowledge and track one root incident instead of dozens of duplicates.',
      ],
      sre: [
        '5-minute correlation windows and topology proximity prevent alert storms.',
        'Every grouped alert remains auditable in the problem evidence timeline.',
      ],
      executive: [
        'Cuts alert fatigue by an order of magnitude without hiding real outages.',
        'Improves SLA adherence by directing engineers to the highest-impact problem.',
      ],
      security: [
        'RBAC and immutable audit logs track every problem acknowledgement.',
        'Cross-tenant isolation is enforced at PostgreSQL FORCE ROW LEVEL SECURITY.',
      ],
    },
  },
  3: {
    title: '4. Live Telemetry & Saturation Proof',
    route: '/metrics',
    routeLabel: 'Metrics',
    nextHint: 'Next: examine deterministic RCA and air-gapped AI explanation.',
    points: {
      noc: [
        'Verify latency spikes and host saturation directly from ClickHouse rollups.',
        'Switch between real-time gateway push and historical 1m/5m/1h views.',
      ],
      sre: [
        'PromQL queries compile directly to ClickHouse Gorilla+ZSTD time-series tables.',
        'Z-score and EWMA anomaly scoring pinpoints the exact onset timestamp.',
      ],
      executive: [
        'Sub-second query performance at enterprise scale without proprietary SaaS lock-in.',
        'Predictable self-hosted storage footprint for long-term capacity planning.',
      ],
      security: [
        'Every metric query is strictly bound to the authenticated tenant_id.',
        'Label budgets and payload caps protect ingestion from cardinality exhaustion.',
      ],
    },
  },
  4: {
    title: '5. Deterministic RCA & Air-Gapped AI',
    route: '/problems',
    routeLabel: 'Problems & RCA',
    nextHint: 'Next: inspect the live pipeline architecture on How it works.',
    points: {
      noc: [
        'Plain-English incident summary cites exact hosts, metrics, and log lines.',
        'Suggested next checks speed up handoffs between shifts.',
      ],
      sre: [
        'Deterministic graph + statistical RCA runs first; local LLM only summarizes.',
        'Every AI claim is citation-verified against real telemetry evidence.',
      ],
      executive: [
        'AI-assisted root cause in minutes with zero hallucinated remediation.',
        'Never auto-executes destructive changes without human approval.',
      ],
      security: [
        'PII masking scrubs secrets and identifiers before local vLLM/Ollama inference.',
        'Zero telemetry or prompts ever leave the customer network.',
      ],
    },
  },
  5: {
    title: '6. Architecture & Zero-Egress Verification',
    route: '/how-it-works',
    routeLabel: 'How it works',
    nextHint: 'Scenario complete — reset or switch to Live mode when ready.',
    points: {
      noc: [
        'One-page pipeline view shows live reachability of every platform tier.',
        'Instant visibility into ingestion, storage, and correlation health.',
      ],
      sre: [
        'End-to-end flow: Rust Agent/Go Collectors -> Gateway -> Kafka/ClickHouse/PG -> RCA.',
        'Standard, Lite, and OpenShift Helm profiles share the same core contracts.',
      ],
      executive: [
        'Deploys in under 30 minutes via air-gap bundle or single Helm chart.',
        'Full observability ownership with transparent operational status.',
      ],
      security: [
        'Ed25519 signed checks/updates and CycloneDX 1.5 SBOM ship out of the box.',
        'Verify live component health without external network dependencies.',
      ],
    },
  },
};

const styles = stylex.create({
  floatingContainer: {
    position: 'fixed',
    bottom: '20px',
    right: '20px',
    zIndex: 45,
    width: 'calc(100vw - 40px)',
    maxWidth: '390px',
    pointerEvents: 'auto',
    boxShadow: '0 16px 40px rgba(0, 0, 0, 0.45)',
    borderRadius: tokens.radiusLg,
  },
  body: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
  },
  headerRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  headerLeft: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceSm,
    flexWrap: 'wrap',
  },
  stepTitle: {
    margin: 0,
    fontSize: '14px',
    fontWeight: 700,
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  audienceRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '6px',
  },
  pointsList: {
    margin: 0,
    paddingLeft: '18px',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    fontSize: '12px',
    lineHeight: 1.45,
    color: tokens.textSecondary,
    fontFamily: tokens.fontSans,
  },
  nextHint: {
    margin: 0,
    fontSize: '11px',
    lineHeight: 1.4,
    color: tokens.textMuted,
    fontFamily: tokens.fontMono,
  },
  footerRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    paddingTop: tokens.spaceXs,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: tokens.borderSubtle,
  },
  actionGroup: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceXs,
  },
});

export function PresenterOverlay() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const presenterMode = useAppSelector((s) => s.uiShell.presenterMode);
  const presenterAudience = useAppSelector((s) => s.uiShell.presenterAudience);
  const scenarioStep = useAppSelector((s) => s.uiShell.scenarioStep);

  if (dataMode !== 'demo' || !presenterMode) {
    return null;
  }

  const narrative = STEP_NARRATIVES[scenarioStep];
  const talkingPoints = narrative.points[presenterAudience];
  const isLastStep = scenarioStep >= 5;

  const handleJumpToView = () => {
    navigate(narrative.route);
  };

  const handleNextStep = () => {
    const nextStep = (isLastStep ? 0 : scenarioStep + 1) as ScenarioStep;
    dispatch(stepScenario(nextStep));
    navigate(STEP_NARRATIVES[nextStep].route);
  };

  return (
    <aside
      aria-label="Presenter Mode Guided Overlay"
      data-testid="presenter-overlay"
      {...stylex.props(styles.floatingContainer)}
    >
      <Card>
        <div {...stylex.props(styles.body)}>
          <div {...stylex.props(styles.headerRow)}>
            <div {...stylex.props(styles.headerLeft)}>
              <Badge tone="ok">Presenter Mode</Badge>
              <Badge tone="neutral">Step {scenarioStep + 1}/6</Badge>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              aria-label="Close presenter overlay"
              data-testid="presenter-close-btn"
              onClick={() => dispatch(setPresenterMode(false))}
            >
              Close
            </Button>
          </div>

          <h3 {...stylex.props(styles.stepTitle)} data-testid="presenter-step-title">
            {narrative.title}
          </h3>

          <div role="group" aria-label="Presenter audience" {...stylex.props(styles.audienceRow)}>
            {AUDIENCE_OPTIONS.map((option) => (
              <Button
                key={option.id}
                type="button"
                size="sm"
                variant={presenterAudience === option.id ? 'primary' : 'secondary'}
                aria-pressed={presenterAudience === option.id}
                data-testid={`presenter-audience-${option.id}`}
                onClick={() => dispatch(setPresenterAudience(option.id))}
              >
                {option.label}
              </Button>
            ))}
          </div>

          <ul {...stylex.props(styles.pointsList)} data-testid="presenter-talking-points">
            {talkingPoints.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>

          <p {...stylex.props(styles.nextHint)}>{narrative.nextHint}</p>

          <div {...stylex.props(styles.footerRow)}>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="presenter-jump-btn"
              onClick={handleJumpToView}
            >
              Jump to {narrative.routeLabel}
            </Button>
            <div {...stylex.props(styles.actionGroup)}>
              <Button
                type="button"
                size="sm"
                variant="primary"
                data-testid="presenter-next-btn"
                onClick={handleNextStep}
              >
                {isLastStep ? 'Restart' : 'Next step'}
              </Button>
            </div>
          </div>
        </div>
      </Card>
    </aside>
  );
}
