import Link from 'next/link';
import { Separator } from '@/components/ui/separator';
import { siteConfig } from '@/lib/site-config';

export function SiteFooter() {
  return (
    <footer className="mt-20">
      <Separator />
      <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-6 px-6 py-10 text-sm text-muted-foreground md:flex-row md:items-center">
        <div>
          <p className="font-medium text-foreground">{siteConfig.name}</p>
          <p className="mt-1">{siteConfig.tagline}</p>
        </div>
        <div className="flex flex-wrap items-center gap-5">
          <Link href="/platform" className="hover:text-foreground">
            Platform
          </Link>
          <Link href="/features" className="hover:text-foreground">
            Features
          </Link>
          <a href="/sitemap.xml" className="hover:text-foreground">
            Sitemap
          </a>
          <a href="/robots.txt" className="hover:text-foreground">
            robots.txt
          </a>
          <a href="/llms.txt" className="hover:text-foreground">
            llms.txt
          </a>
          <a href="/llms-full.txt" className="hover:text-foreground">
            llms-full.txt
          </a>
        </div>
      </div>
    </footer>
  );
}
