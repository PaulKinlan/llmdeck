import { CURATED_MODELS } from "../../shared/models.js";
import type { ProviderId } from "../../shared/types.js";
import { listAnthropicModels, streamAnthropic } from "./anthropic.js";
import { listGoogleModels, streamGoogle } from "./google.js";
import { listOpenAIModels, streamOpenAI } from "./openai.js";
import {
  ProviderError,
  type ProviderEnv,
  type ProviderStreamOptions,
  type StreamCallbacks,
} from "./types.js";
import { streamWorkersAI } from "./workers-ai.js";

export async function streamFromProvider(
  provider: ProviderId,
  env: ProviderEnv,
  options: ProviderStreamOptions,
  callbacks: StreamCallbacks,
): Promise<void> {
  switch (provider) {
    case "openai":
      return streamOpenAI(env.OPENAI_API_KEY ?? "", options, callbacks);
    case "anthropic":
      return streamAnthropic(env.ANTHROPIC_API_KEY ?? "", options, callbacks);
    case "google":
      return streamGoogle(env.GOOGLE_GENERATIVE_AI_API_KEY ?? "", options, callbacks);
    case "workers-ai":
      return streamWorkersAI(env.AI, options, callbacks);
    default:
      throw new ProviderError(provider, `Unsupported provider: ${String(provider)}`, 400);
  }
}

export function isProviderConfigured(provider: ProviderId, env: ProviderEnv): boolean {
  switch (provider) {
    case "openai":
      return Boolean(env.OPENAI_API_KEY);
    case "anthropic":
      return Boolean(env.ANTHROPIC_API_KEY);
    case "google":
      return Boolean(env.GOOGLE_GENERATIVE_AI_API_KEY);
    case "workers-ai":
      return Boolean(env.AI);
  }
}

export async function probeLiveModels(env: ProviderEnv): Promise<{
  liveModels: Partial<Record<ProviderId, string[]>>;
  probeErrors: Partial<Record<ProviderId, string>>;
}> {
  const liveModels: Partial<Record<ProviderId, string[]>> = {
    "workers-ai": CURATED_MODELS["workers-ai"].map((m) => m.id),
  };
  const probeErrors: Partial<Record<ProviderId, string>> = {};

  const jobs: Array<Promise<void>> = [];

  if (env.OPENAI_API_KEY) {
    jobs.push(
      listOpenAIModels(env.OPENAI_API_KEY)
        .then((ids) => {
          liveModels.openai = ids;
        })
        .catch((err) => {
          probeErrors.openai = err instanceof Error ? err.message : String(err);
        }),
    );
  }

  if (env.ANTHROPIC_API_KEY) {
    jobs.push(
      listAnthropicModels(env.ANTHROPIC_API_KEY)
        .then((ids) => {
          liveModels.anthropic = ids;
        })
        .catch((err) => {
          probeErrors.anthropic = err instanceof Error ? err.message : String(err);
        }),
    );
  }

  if (env.GOOGLE_GENERATIVE_AI_API_KEY) {
    jobs.push(
      listGoogleModels(env.GOOGLE_GENERATIVE_AI_API_KEY)
        .then((ids) => {
          liveModels.google = ids;
        })
        .catch((err) => {
          probeErrors.google = err instanceof Error ? err.message : String(err);
        }),
    );
  }

  await Promise.allSettled(jobs);
  return { liveModels, probeErrors };
}
