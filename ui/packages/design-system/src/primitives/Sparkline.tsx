import { useId } from 'react';
import { tokens } from '@zenvora/styles/tokens.stylex';

export type SparklineTone = 'accent' | 'ok' | 'warn' | 'crit' | 'secondary';

export interface SparklineProps {
  values: number[];
  width?: number;
  height?: number;
  tone?: SparklineTone;
  label?: string;
}

function resolveStrokeColor(tone: SparklineTone): string {
  switch (tone) {
    case 'ok':
      return tokens.statusOk;
    case 'warn':
      return tokens.statusWarn;
    case 'crit':
      return tokens.statusCrit;
    case 'secondary':
      return tokens.accentSecondary;
    case 'accent':
    default:
      return tokens.accentPrimary;
  }
}

export function Sparkline({
  values,
  width = 120,
  height = 32,
  tone = 'accent',
  label,
}: SparklineProps) {
  const gradId = useId();
  const strokeColor = resolveStrokeColor(tone);
  const padY = 3;
  const usableHeight = Math.max(height - padY * 2, 1);

  let linePoints = '';
  let areaPath = '';

  if (values.length === 0) {
    const midY = height / 2;
    linePoints = `0,${midY} ${width},${midY}`;
    areaPath = `M 0 ${midY} L ${width} ${midY} L ${width} ${height} L 0 ${height} Z`;
  } else if (values.length === 1) {
    const midY = height / 2;
    linePoints = `0,${midY} ${width},${midY}`;
    areaPath = `M 0 ${midY} L ${width} ${midY} L ${width} ${height} L 0 ${height} Z`;
  } else {
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min;

    const coords = values.map((val, index) => {
      const x = (index / (values.length - 1)) * width;
      const ratio = span === 0 ? 0.5 : (val - min) / span;
      const y = height - padY - ratio * usableHeight;
      return { x: Number(x.toFixed(2)), y: Number(y.toFixed(2)) };
    });

    linePoints = coords.map((pt) => `${pt.x},${pt.y}`).join(' ');
    areaPath = [
      `M ${coords[0].x} ${coords[0].y}`,
      ...coords.slice(1).map((pt) => `L ${pt.x} ${pt.y}`),
      `L ${coords[coords.length - 1].x} ${height}`,
      `L ${coords[0].x} ${height}`,
      'Z',
    ].join(' ');
  }

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      fill="none"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-testid="sparkline"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={strokeColor} stopOpacity="0.28" />
          <stop offset="100%" stopColor={strokeColor} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradId})`} />
      <polyline
        points={linePoints}
        fill="none"
        stroke={strokeColor}
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
