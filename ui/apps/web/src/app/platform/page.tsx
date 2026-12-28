import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { siteConfig } from '@/lib/site-config';

export const metadata: Metadata = {
  title: 'Platform Architecture',
  description:
    'Explore Zenvora’s layered self-hosted observability architecture: Rust host agent, Go ingestion gateway and collectors, ClickHouse + PostgreSQL storage, FastAPI control plane, and deterministic-first AI RCA.',
  alternates: { canonical: '/platform' },
};

export default function PlatformPage() {
  return (
    <div className="mx-auto max-w-6xl px-6 py-16">
      <Badge variant="default" className="mb-4">
        Architecture Overview
      </Badge>
      <h1 className="text-4xl font-bold tracking-tight md:text-5xl">
        How Zenvora is engineered
      </h1>
      <p className="mt-4 max-w-3xl text-lg text-muted-foreground">
        Designed for air-gapped and on-premises enterprise networks, Zenvora separates telemetry collection, mapping, storage, correlation, and visualization into clear, bounded subsystems.
      </p>

      <div className="mt-12 grid gap-6 md:grid-cols-2">
        {siteConfig.architecture.map((layer) => (
          <Card key={layer.layer}>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <CardTitle>{layer.layer}</CardTitle>
                <Badge variant="outline" className="font-mono">
                  {layer.stack}
                </Badge>
              </div>
              <CardDescription>{layer.summary}</CardDescription>
            </CardHeader>
          </Card>
        ))}
      </div>

      <section className="mt-14">
        <h2 className="mb-4 text-2xl font-semibold tracking-tight">Deployment profiles</h2>
        <Tabs defaultValue="standard" className="w-full">
          <TabsList>
            <TabsTrigger value="standard">standard</TabsTrigger>
            <TabsTrigger value="lite">lite</TabsTrigger>
            <TabsTrigger value="openshift">openshift</TabsTrigger>
          </TabsList>
          <TabsContent value="standard">
            <Card>
              <CardHeader>
                <CardTitle>Standard Profile</CardTitle>
                <CardDescription>
                  Full enterprise stack including Kafka KRaft, ClickHouse 26.8 LTS, PostgreSQL 19 + pgvector, Valkey, and SeaweedFS cold archives.
                </CardDescription>
              </CardHeader>
              <CardContent className="text-sm text-muted-foreground">
                Target capacity: 10,000 hosts (~500k metrics/sec) on-prem or air-gapped.
              </CardContent>
            </Card>
          </TabsContent>
          <TabsContent value="lite">
            <Card>
              <CardHeader>
                <CardTitle>Lite Profile</CardTitle>
                <CardDescription>
                  Single-node footprint excluding Kafka and SeaweedFS for compact 2 GiB RAM hosts and pilot environments.
                </CardDescription>
              </CardHeader>
              <CardContent className="text-sm text-muted-foreground">
                Includes ClickHouse, PostgreSQL + pgvector, and Valkey with streamlined operations.
              </CardContent>
            </Card>
          </TabsContent>
          <TabsContent value="openshift">
            <Card>
              <CardHeader>
                <CardTitle>OpenShift Profile</CardTitle>
                <CardDescription>
                  Restricted-v2 non-root Helm v2 deployment with read-only root filesystems and air-gapped bundle compatibility.
                </CardDescription>
              </CardHeader>
              <CardContent className="text-sm text-muted-foreground">
                Ships with CycloneDX 1.5 SBOM generation and offline Helm installation scripts.
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </section>

      <div className="mt-12 flex gap-4">
        <Button asChild>
          <Link href="/features">Explore Capabilities</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href="/">Back to Home</Link>
        </Button>
      </div>
    </div>
  );
}
