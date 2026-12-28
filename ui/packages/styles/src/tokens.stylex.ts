import * as stylex from '@stylexjs/stylex';

export const tokens = stylex.defineVars({
  bgCanvas: '#050505',
  bgSurface: '#0A0A0A',
  bgSurfaceElevated: '#111111',
  bgSurfaceHover: '#1A1A1E',
  bgInput: '#08080A',
  bgSkeletonBase: '#111111',
  bgSkeletonHighlight: '#1C1C20',

  borderSubtle: 'rgba(255, 255, 255, 0.08)',
  borderStrong: 'rgba(255, 255, 255, 0.14)',

  textPrimary: '#F3F5F7',
  textSecondary: '#B8C0CC',
  textMuted: '#8B94A3',
  textOnAccent: '#04121D',

  accentPrimary: '#14B8A6',
  accentPrimaryHover: '#2DD4BF',
  accentSoft: 'rgba(20, 184, 166, 0.14)',
  accentSecondary: '#3B82F6',
  accentSecondarySoft: 'rgba(59, 130, 246, 0.14)',

  statusOk: '#10B981',
  statusOkSoft: 'rgba(16, 185, 129, 0.14)',
  statusWarn: '#F59E0B',
  statusWarnSoft: 'rgba(245, 158, 11, 0.15)',
  statusCrit: '#F87171',
  statusCritSoft: 'rgba(239, 68, 68, 0.15)',

  chartGrid: '#242933',
  chartAxis: '#64748B',
  chartTooltipBg: '#1E2228',

  fontSans:
    '"Plus Jakarta Sans", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  fontMono:
    '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',

  radiusSm: '6px',
  radiusMd: '10px',
  radiusLg: '14px',
  radiusPill: '9999px',

  spaceXs: '4px',
  spaceSm: '8px',
  spaceMd: '14px',
  spaceLg: '20px',
  spaceXl: '28px',
});
