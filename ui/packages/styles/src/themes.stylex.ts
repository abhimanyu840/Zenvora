import * as stylex from '@stylexjs/stylex';
import { tokens } from './tokens.stylex';

export const darkTheme = stylex.createTheme(tokens, {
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
  accentSecondary: '#60A5FA',
  accentSecondarySoft: 'rgba(96, 165, 250, 0.14)',

  statusOk: '#10B981',
  statusOkSoft: 'rgba(16, 185, 129, 0.14)',
  statusWarn: '#F59E0B',
  statusWarnSoft: 'rgba(245, 158, 11, 0.15)',
  statusCrit: '#F87171',
  statusCritSoft: 'rgba(239, 68, 68, 0.15)',

  chartGrid: 'rgba(255, 255, 255, 0.07)',
  chartAxis: '#8B94A3',
  chartTooltipBg: '#111111',
});

export const lightTheme = stylex.createTheme(tokens, {
  bgCanvas: '#F5F6F8',
  bgSurface: '#FFFFFF',
  bgSurfaceElevated: '#F0F2F5',
  bgSurfaceHover: '#E6E9EF',
  bgInput: '#FFFFFF',
  bgSkeletonBase: '#E6E9EF',
  bgSkeletonHighlight: '#F5F6F8',

  borderSubtle: '#E2E6ED',
  borderStrong: '#CBD2DF',

  textPrimary: '#14171C',
  textSecondary: '#475161',
  textMuted: '#5E6778',
  textOnAccent: '#FFFFFF',

  accentPrimary: '#0B5E57',
  accentPrimaryHover: '#094C46',
  accentSoft: 'rgba(15, 118, 110, 0.10)',
  accentSecondary: '#1D4ED8',
  accentSecondarySoft: 'rgba(37, 99, 235, 0.10)',

  statusOk: '#065F46',
  statusOkSoft: 'rgba(4, 120, 87, 0.12)',
  statusWarn: '#92400E',
  statusWarnSoft: 'rgba(180, 83, 9, 0.12)',
  statusCrit: '#B91C1C',
  statusCritSoft: 'rgba(220, 38, 38, 0.12)',

  chartGrid: '#E2E6ED',
  chartAxis: '#475569',
  chartTooltipBg: '#FFFFFF',
});

export const highContrastDarkTheme = stylex.createTheme(tokens, {
  bgCanvas: '#000000',
  bgSurface: '#000000',
  bgSurfaceElevated: '#0A0A0A',
  bgSurfaceHover: '#1A1A1A',
  bgInput: '#000000',
  bgSkeletonBase: '#0A0A0A',
  bgSkeletonHighlight: '#1A1A1A',

  borderSubtle: '#475569',
  borderStrong: '#FFFFFF',

  textPrimary: '#FFFFFF',
  textSecondary: '#E2E8F0',
  textMuted: '#E2E8F0',
  textOnAccent: '#000000',

  accentPrimary: '#2DD4BF',
  accentPrimaryHover: '#5EEAD4',
  accentSoft: 'rgba(45, 212, 191, 0.22)',
  accentSecondary: '#93C5FD',
  accentSecondarySoft: 'rgba(147, 197, 253, 0.22)',

  statusOk: '#34D399',
  statusOkSoft: 'rgba(52, 211, 153, 0.22)',
  statusWarn: '#FBBF24',
  statusWarnSoft: 'rgba(251, 191, 36, 0.22)',
  statusCrit: '#FCA5A5',
  statusCritSoft: 'rgba(252, 165, 165, 0.22)',

  chartGrid: '#475569',
  chartAxis: '#E2E8F0',
  chartTooltipBg: '#000000',
});

export const highContrastLightTheme = stylex.createTheme(tokens, {
  bgCanvas: '#FFFFFF',
  bgSurface: '#FFFFFF',
  bgSurfaceElevated: '#F8FAFC',
  bgSurfaceHover: '#E2E8F0',
  bgInput: '#FFFFFF',
  bgSkeletonBase: '#E2E8F0',
  bgSkeletonHighlight: '#F8FAFC',

  borderSubtle: '#64748B',
  borderStrong: '#000000',

  textPrimary: '#000000',
  textSecondary: '#1E293B',
  textMuted: '#1E293B',
  textOnAccent: '#FFFFFF',

  accentPrimary: '#064E3B',
  accentPrimaryHover: '#022C22',
  accentSoft: 'rgba(6, 78, 59, 0.14)',
  accentSecondary: '#1E3A8A',
  accentSecondarySoft: 'rgba(30, 58, 138, 0.14)',

  statusOk: '#064E3B',
  statusOkSoft: 'rgba(6, 78, 59, 0.14)',
  statusWarn: '#78350F',
  statusWarnSoft: 'rgba(120, 53, 15, 0.14)',
  statusCrit: '#7F1D1D',
  statusCritSoft: 'rgba(127, 29, 29, 0.14)',

  chartGrid: '#64748B',
  chartAxis: '#0F172A',
  chartTooltipBg: '#FFFFFF',
});
