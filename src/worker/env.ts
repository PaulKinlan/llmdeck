/**
 * Extends Wrangler's generated `Env` (worker-configuration.d.ts) with runtime
 * Worker Secrets configured via `wrangler secret put` / `wrangler secret bulk`.
 */
export interface AppBindings extends Env {
  API_TOKEN?: string;
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  GOOGLE_GENERATIVE_AI_API_KEY?: string;
}
