import Link from 'next/link';
import { ArrowRight, CheckCircle2, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import { JsonLd } from '@/components/json-ld';
import { siteConfig } from '@/lib/site-config';

export default function HomePage() {
  const softwareSchema = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: siteConfig.name,
    applicationCategory: 'DeveloperApplication',
    operatingSystem: 'Linux, Windows, Kubernetes, OpenShift',
    description: siteConfig.description,
    url: siteConfig.url,
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'USD',
      description: 'Self-hosted enterprise observability platform',
    },
  };

  const faqSchema = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: siteConfig.faqs.map((faq) => ({
      '@type': 'Question',
      name: faq.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: faq.answer,
      },
    })),
  };

  return (
    <>
      <JsonLd data={softwareSchema} />
      <JsonLd data={faqSchema} />

      <section className="mx-auto max-w-6xl px-6 pb-16 pt-20 md:pt-28">
        <Badge variant="default" className="mb-6">
          Air-Gapped First · Deterministic RCA · Multi-Tenant
        </Badge>
        <h1 className="max-w-4xl text-4xl font-bold tracking-tight md:text-6xl">
          Enterprise observability that sits above your existing stack — with AI that never leaves your network.
        </h1>
        <p className="mt-6 max-w-2xl text-lg leading-relaxed text-muted-foreground">
          {siteConfig.description}
        </p>
        <div className="mt-8 flex flex-wrap gap-4">
          <Button asChild size="lg">
            <Link href="/platform">
              Explore Architecture <ArrowRight className="h-4 w-4" />
            </Link>
          </Button>
          <Button asChild size="lg" variant="outline">
            <Link href="/features">View Features</Link>
          </Button>
        </div>

        <div className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {siteConfig.highlights.map((item) => (
            <Card key={item.label}>
              <CardHeader className="pb-2">
                <CardDescription>{item.label}</CardDescription>
                <CardTitle className="font-mono text-2xl text-primary">{item.value}</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-xs text-muted-foreground">{item.detail}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 py-12">
        <div className="mb-8 flex flex-col gap-2">
          <h2 className="text-3xl font-semibold tracking-tight">
            Why teams adopt Zenvora
          </h2>
          <p className="max-w-2xl text-muted-foreground">
            Correlate telemetry across Dynatrace, ManageEngine, ServiceNow CMDB, and native collectors without rip-and-replace or external SaaS data egress.
          </p>
        </div>
        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
          {siteConfig.features.map((feature) => (
            <Card key={feature.title}>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" />
                  {feature.title}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  {feature.description}
                </p>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 py-12">
        <Card className="border-primary/25 bg-card/80">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-2xl">
              <ShieldCheck className="h-5 w-5 text-primary" />
              Built for strict security & compliance boundaries
            </CardTitle>
            <CardDescription>
              Every agent communicates strictly with the ingestion gateway over mTLS. Every storage table enforces tenant isolation. Every server-pushed check requires Ed25519 signature verification.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-3">
            <Badge variant="secondary">mTLS SPIFFE SAN</Badge>
            <Badge variant="secondary">PostgreSQL FORCE RLS</Badge>
            <Badge variant="secondary">Ed25519 Signed Checks</Badge>
            <Badge variant="secondary">CycloneDX 1.5 SBOM</Badge>
            <Badge variant="secondary">PII-Masked Local RAG</Badge>
          </CardContent>
        </Card>
      </section>

      <section className="mx-auto max-w-4xl px-6 py-12">
        <h2 className="mb-6 text-3xl font-semibold tracking-tight">Frequently asked questions</h2>
        <Accordion type="single" collapsible className="w-full">
          {siteConfig.faqs.map((faq, idx) => (
            <AccordionItem key={faq.question} value={`faq-${idx}`}>
              <AccordionTrigger>{faq.question}</AccordionTrigger>
              <AccordionContent>{faq.answer}</AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </section>
    </>
  );
}
