export interface BrandConfig {
  readonly name: string;
  readonly tagline: string;
  readonly faviconDataUri: string;
}

export interface ResolvedBrandConfig extends BrandConfig {
  readonly logoDataUri: string;
  readonly accent: string;
}

export const BRAND_CONFIG: BrandConfig = {
  name: 'Zenvora',
  tagline:
    "See what's wrong across all your servers, network and apps in one place, find the cause fast, and keep your data inside your own walls.",
  faviconDataUri:
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Cpath fill='%2314B8A6' d='M26 7l-9 6-8-4 4 8-7 5 9-1 4 6 2-8 7-3z'/%3E%3C/svg%3E",
};

export function resolveBrandConfig(whiteLabel?: {
  brandName?: string;
  brandLogoDataUri?: string;
  brandAccent?: string;
}): ResolvedBrandConfig {
  const name = whiteLabel?.brandName?.trim() || BRAND_CONFIG.name;
  const logoDataUri = whiteLabel?.brandLogoDataUri?.trim() || '';
  const accent = whiteLabel?.brandAccent?.trim() || '#14B8A6';
  return {
    name,
    tagline: BRAND_CONFIG.tagline,
    faviconDataUri: BRAND_CONFIG.faviconDataUri,
    logoDataUri,
    accent,
  };
}
