import type { ResolvedTheme } from '@zenvora/shell';

export type EntityIconCategory = 'server' | 'database' | 'service' | 'switch' | 'container';

const iconCache = new Map<string, string>();

export function normalizeEntityCategory(entityType: string | null | undefined): EntityIconCategory {
  const normalized = (entityType ?? '').trim().toLowerCase();
  if (!normalized) {
    return 'server';
  }
  if (
    normalized === 'storage_port' ||
    normalized.includes('storage_port')
  ) {
    return 'switch';
  }
  if (
    normalized === 'storage_access_group' ||
    normalized === 'storage_initiator' ||
    normalized.includes('storage_access_group') ||
    normalized.includes('storage_initiator')
  ) {
    return 'server';
  }
  if (
    normalized === 'database' ||
    normalized === 'db' ||
    normalized.includes('database') ||
    normalized.includes('postgres') ||
    normalized.includes('clickhouse') ||
    normalized.includes('mysql') ||
    normalized.includes('redis') ||
    normalized.includes('valkey') ||
    normalized.includes('sql') ||
    normalized.includes('storage')
  ) {
    return 'database';
  }
  if (
    normalized === 'container' ||
    normalized === 'pod' ||
    normalized.includes('container') ||
    normalized.includes('docker') ||
    normalized.includes('pod')
  ) {
    return 'container';
  }
  if (
    normalized === 'switch' ||
    normalized === 'router' ||
    normalized === 'network' ||
    normalized.includes('switch') ||
    normalized.includes('router') ||
    normalized.includes('firewall') ||
    normalized.includes('load_balancer') ||
    normalized.includes('gateway') ||
    normalized.includes('network')
  ) {
    return 'switch';
  }
  if (
    normalized === 'service' ||
    normalized === 'api' ||
    normalized === 'app' ||
    normalized.includes('service') ||
    normalized.includes('microservice') ||
    normalized.includes('application')
  ) {
    return 'service';
  }
  return 'server';
}

function buildSvgMarkup(category: EntityIconCategory, strokeColor: string): string {
  switch (category) {
    case 'database':
      return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5"/><path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3"/></svg>`;
    case 'service':
      return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 20 7 20 17 12 22 4 17 4 7 12 2"/><circle cx="12" cy="12" r="3"/></svg>`;
    case 'switch':
      return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h6m-2-2 2 2-2 2"/><path d="M17 14h-6m2-2-2 2 2 2"/></svg>`;
    case 'container':
      return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>`;
    case 'server':
    default:
      return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/><circle cx="7" cy="7.5" r="0.8" fill="${strokeColor}"/><circle cx="7" cy="16.5" r="0.8" fill="${strokeColor}"/></svg>`;
  }
}

export function getEntityIconDataUri(entityType: string, theme: ResolvedTheme): string {
  const category = normalizeEntityCategory(entityType);
  const cacheKey = `${category}:${theme}`;
  const cached = iconCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const strokeColor = theme === 'dark' ? '#f8fafc' : '#ffffff';
  const svg = buildSvgMarkup(category, strokeColor);
  const dataUri = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  iconCache.set(cacheKey, dataUri);
  return dataUri;
}
