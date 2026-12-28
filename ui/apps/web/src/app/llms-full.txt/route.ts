import { NextResponse } from 'next/server';
import { siteConfig } from '@/lib/site-config';

export function GET() {
  const highlights = siteConfig.highlights
    .map((h) => `- **${h.label}**: ${h.value} (${h.detail})`)
    .join('\n');
  const architecture = siteConfig.architecture
    .map((a) => `### ${a.layer} (${a.stack})\n${a.summary}`)
    .join('\n\n');
  const features = siteConfig.features
    .map((f) => `- **${f.title}**: ${f.description}`)
    .join('\n');
  const faqs = siteConfig.faqs
    .map((f) => `### ${f.question}\n${f.answer}`)
    .join('\n\n');

  const content = `# ${siteConfig.name} — Full Product Context

> ${siteConfig.description}

## Key Metrics
${highlights}

## Architecture
${architecture}

## Key Capabilities
${features}

## Frequently Asked Questions
${faqs}

## Links
- Home: ${siteConfig.url}/
- Platform: ${siteConfig.url}/platform
- Features: ${siteConfig.url}/features
- Sitemap: ${siteConfig.url}/sitemap.xml
`;

  return new NextResponse(content, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
