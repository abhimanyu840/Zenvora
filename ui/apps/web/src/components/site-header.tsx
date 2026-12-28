import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { siteConfig } from '@/lib/site-config';

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-background/85 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-6">
        <Link href="/" className="flex items-center gap-2.5 text-base font-semibold tracking-tight">
          <svg
            aria-hidden="true"
            viewBox="0 0 32 32"
            className="h-6 w-6 text-primary"
            fill="currentColor"
          >
            <path d="M26 7l-9 6-8-4 4 8-7 5 9-1 4 6 2-8 7-3z" />
          </svg>
          <span>{siteConfig.name}</span>
        </Link>

        <nav aria-label="Primary" className="hidden items-center gap-6 text-sm text-muted-foreground md:flex">
          <Link href="/" className="transition-colors hover:text-foreground">
            Overview
          </Link>
          <Link href="/platform" className="transition-colors hover:text-foreground">
            Platform
          </Link>
          <Link href="/features" className="transition-colors hover:text-foreground">
            Features
          </Link>
          <a href="/llms.txt" className="transition-colors hover:text-foreground">
            llms.txt
          </a>
        </nav>

        <div className="flex items-center gap-3">
          <Button asChild size="sm" variant="outline">
            <Link href="/platform">Architecture</Link>
          </Button>
          <Button asChild size="sm">
            <a href={siteConfig.consoleUrl}>Open Console</a>
          </Button>
        </div>
      </div>
    </header>
  );
}
