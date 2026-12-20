import * as stylex from '@stylexjs/stylex';
import { ZenvoraLogo } from './ZenvoraLogo';

export interface BrandLogoProps {
  name: string;
  logoDataUri?: string;
  size?: number;
  compact?: boolean;
  className?: string;
}

const SAFE_RASTER_DATA_URI =
  /^data:image\/(png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i;

function isSafeLogoDataUri(uri?: string): uri is string {
  if (!uri) return false;
  const trimmed = uri.trim();
  if (!trimmed) return false;
  return SAFE_RASTER_DATA_URI.test(trimmed);
}

const styles = stylex.create({
  img: {
    display: 'block',
    objectFit: 'contain',
    flexShrink: 0,
  },
});

export function BrandLogo({
  name,
  logoDataUri,
  size = 28,
  compact: _compact = false,
  className,
}: BrandLogoProps) {
  if (isSafeLogoDataUri(logoDataUri)) {
    const mergedClassName = [
      stylex.props(styles.img).className,
      className,
    ]
      .filter(Boolean)
      .join(' ');
    return (
      <img
        src={logoDataUri.trim()}
        alt={name}
        width={size}
        height={size}
        className={mergedClassName}
      />
    );
  }

  return <ZenvoraLogo size={size} className={className} />;
}
