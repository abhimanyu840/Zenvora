import * as stylex from '@stylexjs/stylex';
import { tokens } from '@zenvora/styles/tokens.stylex';

const shimmer = stylex.keyframes({
  '0%': { backgroundPosition: '200% 0' },
  '100%': { backgroundPosition: '-200% 0' },
});

const styles = stylex.create({
  block: {
    borderRadius: tokens.radiusSm,
    backgroundImage: `linear-gradient(90deg, ${tokens.bgSkeletonBase} 25%, ${tokens.bgSkeletonHighlight} 50%, ${tokens.bgSkeletonBase} 75%)`,
    backgroundSize: '200% 100%',
    animationName: shimmer,
    animationDuration: '1.6s',
    animationTimingFunction: 'ease-in-out',
    animationIterationCount: 'infinite',
    '@media (prefers-reduced-motion: reduce)': {
      animationName: 'none',
      backgroundImage: 'none',
      backgroundColor: tokens.bgSkeletonBase,
    },
  },
  h12: { height: '12px' },
  h16: { height: '16px' },
  h28: { height: '28px' },
  h36: { height: '36px' },
  h320: { height: '320px' },
  wFull: { width: '100%' },
  w75: { width: '75%' },
  w50: { width: '50%' },
  w30: { width: '30%' },
  w120: { width: '120px' },
  card: {
    backgroundColor: tokens.bgSurface,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderSubtle,
    borderRadius: tokens.radiusLg,
    padding: tokens.spaceLg,
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceMd,
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceMd,
  },
  tableRow: {
    display: 'grid',
    gridTemplateColumns: '1.4fr 1fr 1fr 0.8fr',
    gap: tokens.spaceMd,
    paddingBlock: '12px',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
  },
});

export function SkeletonBlock({
  height = 'h16',
  width = 'wFull',
}: {
  height?: 'h12' | 'h16' | 'h28' | 'h36' | 'h320';
  width?: 'wFull' | 'w75' | 'w50' | 'w30' | 'w120';
}) {
  return <div aria-hidden="true" {...stylex.props(styles.block, styles[height], styles[width])} />;
}

export function ChartSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading metrics chart"
      data-testid="chart-skeleton"
      {...stylex.props(styles.card)}
    >
      <div {...stylex.props(styles.row)}>
        <SkeletonBlock height="h28" width="w120" />
        <SkeletonBlock height="h28" width="w120" />
        <SkeletonBlock height="h28" width="w30" />
      </div>
      <SkeletonBlock height="h320" width="wFull" />
    </div>
  );
}

export function TableSkeleton({ rows = 5, label = 'Loading table' }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} data-testid="table-skeleton" {...stylex.props(styles.card)}>
      <div {...stylex.props(styles.row)}>
        <SkeletonBlock height="h36" width="w30" />
        <SkeletonBlock height="h36" width="w120" />
      </div>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} {...stylex.props(styles.tableRow)}>
          <SkeletonBlock height="h16" width="w75" />
          <SkeletonBlock height="h16" width="w50" />
          <SkeletonBlock height="h16" width="w75" />
          <SkeletonBlock height="h16" width="w50" />
        </div>
      ))}
    </div>
  );
}

export function CardListSkeleton({ cards = 3, label = 'Loading items' }: { cards?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} data-testid="card-list-skeleton" {...stylex.props(styles.card)}>
      {Array.from({ length: cards }, (_, i) => (
        <div key={i} {...stylex.props(styles.card)}>
          <div {...stylex.props(styles.row)}>
            <SkeletonBlock height="h16" width="w30" />
            <SkeletonBlock height="h16" width="w120" />
          </div>
          <SkeletonBlock height="h12" width="w75" />
        </div>
      ))}
    </div>
  );
}

export function ViewSkeleton() {
  return <TableSkeleton rows={6} label="Loading view" />;
}
