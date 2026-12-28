import type { MetadataRoute } from 'next';
import { siteConfig } from '@/lib/site-config';

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date(siteConfig.lastModified);
  return [
    {
      url: `${siteConfig.url}/`,
      lastModified,
      changeFrequency: 'weekly',
      priority: 1.0,
    },
    {
      url: `${siteConfig.url}/platform`,
      lastModified,
      changeFrequency: 'monthly',
      priority: 0.9,
    },
    {
      url: `${siteConfig.url}/features`,
      lastModified,
      changeFrequency: 'monthly',
      priority: 0.9,
    },
  ];
}
