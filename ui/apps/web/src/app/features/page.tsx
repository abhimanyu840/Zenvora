import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { siteConfig } from '@/lib/site-config';

export const metadata: Metadata = {
  title: 'Features & Integrations',
  description:
    'Discover Zenvora’s observability modules, universal telemetry mapping, ServiceNow/Dynatrace/ManageEngine correlation, and security guardrails.',
  alternates: { canonical: '/features' },
};

const modules = [
  { name: 'Metrics Explorer', detail: 'PromQL studio, ECharts time-series with brush zoom, and live SSE streaming.' },
  { name: 'Host Inventory', detail: '7-tab host drilldown, maintenance windows, CSV/CMDB import-export, and canary rollout.' },
  { name: 'Logs Explorer', detail: 'Live-streaming SSE logs, severity histograms, context drawers, and role-gated PII reveal.' },
  { name: 'Distributed Traces', detail: 'Trace explorer with hierarchical span waterfall visualization.' },
  { name: 'Topology & 3D Twin', detail: 'Cytoscape.js 2D service maps, lazy Babylon.js 3D twin, blast-radius overlays, and CMDB diff.' },
  { name: 'Alerts & Incidents', detail: 'Rule builder with 7-day backtest, storm correlation, ITSM ticketing, and cited AI evidence.' },
  { name: 'Connections Hub', detail: '21-item catalog, onboarding wizards, storage sources, AI engine, and custom JSON mappers.' },
  { name: 'Service Health & SLOs', detail: 'Business services, SLO burn-rate charts, OLS capacity forecasts, and executive summaries.' },
];

export default function FeaturesPage() {
  return (
    <div className="mx-auto max-w-6xl px-6 py-16">
      <Badge variant="default" className="mb-4">
        Capabilities
      </Badge>
      <h1 className="text-4xl font-bold tracking-tight md:text-5xl">
        Full-stack observability, zero vendor lock-in
      </h1>
      <p className="mt-4 max-w-3xl text-lg text-muted-foreground">
        Zenvora overlays your existing monitoring and CMDB investments while shipping 13 modular console micro-frontends for metrics, logs, traces, topology, storage, and incident correlation.
      </p>

      <div className="mt-12 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
        {siteConfig.features.map((feature) => (
          <Card key={feature.title}>
            <CardHeader>
              <CardTitle>{feature.title}</CardTitle>
              <CardDescription>{feature.description}</CardDescription>
            </CardHeader>
          </Card>
        ))}
      </div>

      <section className="mt-16">
        <h2 className="mb-6 text-2xl font-semibold tracking-tight">Console modules</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {modules.map((mod) => (
            <Card key={mod.name}>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">{mod.name}</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-xs leading-relaxed text-muted-foreground">{mod.detail}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      <div className="mt-12 flex gap-4">
        <Button asChild>
          <a href={siteConfig.consoleUrl}>Launch Console</a>
        </Button>
        <Button asChild variant="outline">
          <Link href="/platform">Read Architecture</Link>
        </Button>
      </div>
    </div>
  );
}
