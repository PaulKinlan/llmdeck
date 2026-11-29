# LLM Deck

A side-by-side multi-model AI comparison studio built on **Cloudflare Workers**, **Cloudflare D1**, and **Cloudflare Workers AI**. Prompt OpenAI, Anthropic, Google Gemini, and Workers AI models concurrently in real time, inspect live performance telemetry and reasoning traces, synthesize results with an impartial AI Judge, and publish shareable read-only comparison permalinks.

**Live:** [https://llmdeck.xyz](https://llmdeck.xyz)

## Features

- **Concurrent Multi-Provider Streaming:** Compare responses side-by-side across **OpenAI** (Responses API with Chat Completions fallback), **Anthropic** (Messages API), **Google Gemini** (`streamGenerateContent`), and **Cloudflare Workers AI** (`env.AI`) over unified Server-Sent Events (SSE).
- **Curated & Live Model Discovery:** Ships with a curated catalog across all four providers, supports arbitrary custom model IDs per column, and probes live upstream provider catalogs on demand (`GET /api/models?probe=1`).
- **Live Telemetry & Cost Estimation:** Tracks time-to-first-token (TTFT), total latency, tokens/sec, input/output token counts (with automatic fallback estimation), and estimated USD cost per column.
- **Reasoning Traces & Markdown Rendering:** Displays collapsible thinking/reasoning blocks alongside sanitized Markdown (`marked` + `DOMPurify`) with `highlight.js` syntax highlighting.
- **AI Judge Synthesis:** Runs an impartial streaming evaluation (`POST /api/judge`) that declares a winner, scores each candidate across Accuracy, Depth/Completeness, Clarity, and Speed/Efficiency, and highlights key differences.
- **D1 Run History & Public Permalinks:** Save multi-turn comparison runs and judge verdicts to Cloudflare D1 and share unguessable read-only links at `/r/:id` without exposing your workspace token.
- **Export:** Export comparison snapshots as Markdown reports or JSON files.
- **Stateless Session Auth:** Constant-time SHA-256 verification of `API_TOKEN` supporting both `Authorization: Bearer <token>` headers and HMAC-SHA256 signed `HttpOnly; Secure; SameSite=Lax` cookies (`llmdeck_session`).

## Architecture & Cloudflare Bindings

LLM Deck uses a single-Worker architecture built with Hono, Vite (`@cloudflare/vite-plugin`), and zero-framework TypeScript on the client. Static SPA assets are served directly at the edge while `/api/*` routes execute in the Worker first.

| Resource | Binding | Configuration | Purpose |
| --- | --- | --- | --- |
| **Workers AI** | `AI` | `ai.binding` | Runs open-weight models (`@cf/*`) at the edge with zero external API keys |
| **Cloudflare D1** | `DB` | `llmdeck-db` (`migrations/`) | Persists saved comparison runs (`runs`) and per-column responses (`run_responses`) |
| **Static Assets** | *(SPA)* | `not_found_handling: "single-page-application"`, `run_worker_first: ["/api/*"]` | Serves Vite-built frontend and handles client-side `/r/:id` routes |
| **Custom Route** | — | `llmdeck.xyz/*` | Production domain routing |
| **Observability** | — | `observability.logs` | Structured invocation and error logging |

### Project Structure

```text
├── index.html                  # SPA shell
├── migrations/0001_init.sql    # D1 schema (runs & run_responses)
├── src/
│   ├── client/                 # Zero-framework TypeScript UI, Markdown/export utilities, CSS
│   ├── shared/                 # Shared types, curated model catalog, cost/token formatters
│   └── worker/
│       ├── index.ts            # Hono REST & SSE Worker entrypoint
│       ├── auth.ts             # Constant-time token checks & HMAC-SHA256 session cookies
│       ├── db.ts               # D1 query helpers
│       └── providers/          # OpenAI, Anthropic, Google Gemini & Workers AI streaming adapters
└── test/                       # Vitest tests for auth, cost math, SSE parsing & routes
```

## API Reference

When `API_TOKEN` is configured, protected endpoints accept either an `Authorization: Bearer <token>` header or the `llmdeck_session` cookie issued by `POST /api/auth/login`. When `API_TOKEN` is unset (e.g., local development), auth checks pass automatically.

| Method | Endpoint | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Service health check (`{ ok, service, timestamp }`) |
| `GET` | `/api/auth/status` | Public | Returns `{ authRequired, authenticated }` |
| `POST` | `/api/auth/login` | Public | Verifies `{ token }` or `Authorization: Bearer` and sets `llmdeck_session` cookie |
| `POST` | `/api/auth/logout` | Public | Clears the `llmdeck_session` cookie |
| `POST` | `/api/verify-token` | Public | Verifies Bearer token or session cookie (`{ valid: boolean }`) |
| `GET` | `/api/models` | Public (`?probe=1` requires auth) | Returns curated catalog, provider configuration flags, and default columns; `?probe=1` queries live provider APIs |
| `POST` | `/api/stream` | Required | Streams a single model response as SSE (`start`, `thinking`, `text`, `usage`, `done`, `error`) |
| `POST` | `/api/judge` | Required | Streams an impartial Markdown comparison across 2+ candidate responses as SSE |
| `GET` | `/api/runs` | Required | Lists recent saved runs (`?limit=30`) |
| `POST` | `/api/runs` | Required | Persists a run to D1 and returns `{ run, shareUrl }` (`201`) |
| `GET` | `/api/runs/:id` | Public | Reads a saved run by its unguessable ID (powers `/r/:id` permalinks) |
| `DELETE` | `/api/runs/:id` | Required | Deletes a saved run and cascades to `run_responses` |

### Examples

```bash
# Health check
curl https://llmdeck.xyz/api/health

# Inspect curated models and configured providers
curl https://llmdeck.xyz/api/models

# Stream a response from Cloudflare Workers AI
curl -N -X POST https://llmdeck.xyz/api/stream \
  -H "Authorization: Bearer $API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "provider": "workers-ai",
    "model": "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    "prompt": "Explain Cloudflare D1 in three bullet points.",
    "temperature": 0.4,
    "maxTokens": 512
  }'
```

## Configuration

### Worker Secrets

Set secrets via `npx wrangler secret put <NAME>` (or create a gitignored `.dev.vars` file for local development):

| Secret | Required | Purpose |
| --- | --- | --- |
| `API_TOKEN` | Recommended in prod | Workspace access token; optional locally (open mode when unset) |
| `OPENAI_API_KEY` | Optional | Enables OpenAI provider models |
| `ANTHROPIC_API_KEY` | Optional | Enables Anthropic Claude provider models |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Optional | Enables Google Gemini provider models |

Cloudflare Workers AI (`AI`) and D1 (`DB`) require no API keys and are bound via `wrangler.jsonc`.

## Local Development, Testing & Deployment

### Prerequisites

- Node.js 20+
- A Cloudflare account authenticated with Wrangler (`npx wrangler login`)

### Setup & Local Development

```bash
npm install

# Apply D1 schema migrations locally
npm run db:migrate:local

# Start local Vite + Cloudflare Workers dev server
npm run dev
```

### Testing & Typechecking

```bash
npm run typecheck    # Run TypeScript compiler checks (tsc --noEmit)
npm test             # Run Vitest unit and route tests
npm run cf-typegen   # Regenerate worker-configuration.d.ts from wrangler.jsonc
```

### Production Deployment

If deploying to your own Cloudflare account, create a D1 database (`npx wrangler d1 create llmdeck-db`), update `database_id` and `routes` in `wrangler.jsonc`, and set your secrets:

```bash
npx wrangler secret put API_TOKEN
npx wrangler secret put OPENAI_API_KEY
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put GOOGLE_GENERATIVE_AI_API_KEY

# Apply remote D1 migrations and deploy
npm run db:migrate:remote
npm run deploy
```
