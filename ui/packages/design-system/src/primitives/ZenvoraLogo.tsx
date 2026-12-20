import { useId } from 'react';

export interface ZenvoraLogoProps {
  size?: number;
  className?: string;
}

export function ZenvoraLogo({ size = 28, className }: ZenvoraLogoProps) {
  const gradId = useId();

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      aria-hidden="true"
      data-testid="zenvora-logo"
      className={className}
    >
      <defs>
        <linearGradient id={gradId} x1="4" y1="6" x2="32" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2DD4BF" />
          <stop offset="55%" stopColor="#14B8A6" />
          <stop offset="100%" stopColor="#0F766E" />
        </linearGradient>
      </defs>
      {/* Top horizontal bar */}
      <path
        d="M7 8H29L24.5 13.5H7V8Z"
        fill={`url(#${gradId})`}
      />
      {/* Diagonal telemetry sweep */}
      <path
        d="M29 8L12.5 28H7L23.5 8H29Z"
        fill="#2DD4BF"
        opacity="0.9"
      />
      {/* Bottom horizontal bar */}
      <path
        d="M11.5 22.5H29V28H7L11.5 22.5Z"
        fill={`url(#${gradId})`}
      />
      {/* Precision node accent */}
      <circle cx="27.5" cy="10.75" r="2.25" fill="#5EEAD4" />
    </svg>
  );
}
