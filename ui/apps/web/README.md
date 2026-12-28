# @zenvora/web

## Overview
Standalone Next.js App Router promotion and product details microservice (`@zenvora/web`, `v0.1.0`) styled with Tailwind CSS v4 and `shadcn/ui`. Optimized for traditional SEO and GEO (Generative Engine / AI search) via semantic server-rendered pages, `robots.ts`, `sitemap.ts`, `llms.txt`, `llms-full.txt`, and JSON-LD structured data.

Styling is intentionally independent from `@zenvora/styles` (StyleX console tokens); all Tailwind v4 `@theme` tokens and CSS variables live in `src/app/globals.css`.

## Interface
- **Routes**:
  - `/` (`src/app/page.tsx`) — Landing page with `SoftwareApplication` and `FAQPage` JSON-LD.
  - `/platform` (`src/app/platform/page.tsx`) — Layered architecture and deployment profiles (`standard`, `lite`, `openshift`).
  - `/features` (`src/app/features/page.tsx`) — Capabilities and console module summary.
  - `/robots.txt` (`src/app/robots.ts`) — Crawler policy explicitly allowing `GPTBot`, `OAI-SearchBot`, `ClaudeBot`, `PerplexityBot`, and `Google-Extended`.
  - `/sitemap.xml` (`src/app/sitemap.ts`) — Dynamic XML sitemap.
  - `/llms.txt` (`src/app/llms.txt/route.ts`) — Concise Markdown index for LLMs.
  - `/llms-full.txt` (`src/app/llms-full.txt/route.ts`) — Expanded Markdown product context for deep retrieval.
- **Configuration**:
  - `next.config.ts` — `output: 'standalone'`, `poweredByHeader: false`.
  - `components.json` — `shadcn/ui` New York preset for Tailwind v4.
  - Environment variables: `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_CONSOLE_URL`.

## Invariants
- Does not import `@zenvora/styles`, `@zenvora/design-system`, or any `mfe-*` console package.
- Core marketing content and FAQs render in Server Components so search and AI crawlers extract full text without client JS execution.

## Side Effects
- Standalone container serves HTTP on port `3000`.
- Build outputs `.next/standalone/apps/web/server.js` for microservice deployment via `deploy/containers/Containerfile.web`.

## Verification
```bash
bun --cwd ui run build:web
bun --cwd ui/apps/web run lint
```
