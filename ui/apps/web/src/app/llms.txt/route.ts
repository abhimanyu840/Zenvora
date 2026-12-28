import { NextResponse } from 'next/server';
import { siteConfig } from '@/lib/site-config';

export function GET() {
  const content = `# ${siteConfig.name}

> ${siteConfig.description}

## Core Pages
- [Overview](${siteConfig.url}/): Platform summary, key metrics, security posture, and FAQs.
- [Platform Architecture](${siteConfig.url}/platform): Rust agent, Go gateway/collectors, ClickHouse + PostgreSQL storage, FastAPI control plane, deterministic RCA, and deployment profiles.
- [Features & Integrations](${siteConfig.url}/features): Unified multi-source topology, universal telemetry ingestion, ServiceNow/Dynatrace/ManageEngine overlays, and 13 console modules.

## Full AI Context
- [llms-full.txt](${siteConfig.url}/llms-full.txt): Expanded Markdown product specification for deep retrieval and citation.
`;

  return new NextResponse(content, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
