# LLM Deck

Side-by-side multi-model AI comparison studio running on **Cloudflare Workers**, **Cloudflare D1**, and **Workers AI** (migrated from `paulkinlan/eval` on Val Town).

- **Staging URL**: `https://llmdeck.kinlan-test.workers.dev`
- **Production Custom Domain (post-cutover)**: `https://llmdeck.xyz`

## Architecture

- **Frontend (`index.html`, `src/client/`)**: Zero-framework TypeScript + Vite SPA using modern baseline HTML/CSS (`<dialog>`, `color-scheme`, `light-dark()`, WCAG AA contrast). Renders sanitized Markdown (`marked` + `DOMPurify`) with `highlight.js` syntax highlighting, live TTFT/speed/token/cost telemetry, collapsible reasoning traces, AI Judge synthesis, D1 run history, and public read-only `/r/:id` permalinks.
- **Worker API (`src/worker/`)**: Hono REST + SSE backend serving:
  - `GET /api/health` — service health check
  - `GET /api/auth/status`, `POST /api/auth/login`, `POST /api/auth/logout` — constant-time `API_TOKEN` verification issuing an `HttpOnly`, `Secure`, `SameSite=Lax` HMAC-SHA256 session cookie (`llmdeck_session`)
  - `GET /api/models` (`?probe=1` authenticated) — curated model catalog + live provider model discovery
  - `POST /api/stream` — unified SSE streaming adapter across OpenAI (Responses + Chat Completions fallback), Anthropic Messages, Google Gemini (`streamGenerateContent`), and Cloudflare Workers AI (`env.AI`)
  - `POST /api/judge` — impartial AI Judge SSE synthesis comparing completed column outputs
  - `GET/POST /api/runs`, `GET /api/runs/:id` (public permalink read), `DELETE /api/runs/:id` — D1 persistence (`llmdeck-db`)
- **Shared (`src/shared/`)**: Shared TypeScript contracts (`types.ts`), Late-2026 curated model catalog (`models.ts`), and cost/duration formatters (`cost.ts`).

## Development, Testing & Deployment

```bash
npm install
npm run typecheck      # TypeScript check
npm test               # Vitest unit & route tests
npm run dev            # Local Vite + Cloudflare Worker dev server
npm run build          # Build SSR Worker + static client assets
npm run db:migrate:local
npm run db:migrate:remote
npm run deploy         # Build and deploy to Cloudflare Workers
```

## Required Worker Secrets

Configure via `npx wrangler secret put <KEY>` (or `wrangler secret bulk`):

| Secret | Purpose |
| --- | --- |
| `API_TOKEN` | Workspace access token (optional in local dev; required in production) |
| `OPENAI_API_KEY` | OpenAI API access |
| `ANTHROPIC_API_KEY` | Anthropic Claude API access |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Google Gemini API access |

Cloudflare Workers AI (`env.AI`) and D1 (`env.DB` -> `llmdeck-db`) are bound automatically via `wrangler.jsonc`.

## `llmdeck.xyz` Cutover Checklist

1. Confirm staging verification passes on `https://llmdeck.kinlan-test.workers.dev` (auth, all 4 providers, AI Judge, D1 `/r/:id` sharing).
2. Add custom domain `llmdeck.xyz` (and `www.llmdeck.xyz` if desired) to the `llmdeck` Worker in Cloudflare Dashboard or `wrangler.jsonc` `routes`.
3. Update DNS records in Cloudflare DNS for `llmdeck.xyz` and verify TLS certificate issuance.
4. Optionally configure Val Town HTTP redirect from `paulkinlan/eval` once `llmdeck.xyz` is live.
5. Smoke-test `https://llmdeck.xyz` end-to-end and archive/remove legacy Val Town secrets if rotating.
