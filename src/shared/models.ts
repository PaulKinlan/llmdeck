import type { ModelDefinition, PresetPrompt, ProviderId, ReasoningEffort } from "./types.js";

export const PROVIDER_ORDER: ProviderId[] = ["openai", "anthropic", "google", "workers-ai"];

export const PROVIDER_META: Record<
  ProviderId,
  { id: ProviderId; name: string; shortName: string; accent: string; supportsReasoning: boolean }
> = {
  openai: {
    id: "openai",
    name: "OpenAI",
    shortName: "OpenAI",
    accent: "#10a37f",
    supportsReasoning: true,
  },
  anthropic: {
    id: "anthropic",
    name: "Anthropic",
    shortName: "Claude",
    accent: "#e07a3f",
    supportsReasoning: true,
  },
  google: {
    id: "google",
    name: "Google Gemini",
    shortName: "Gemini",
    accent: "#4f86f7",
    supportsReasoning: true,
  },
  "workers-ai": {
    id: "workers-ai",
    name: "Cloudflare Workers AI",
    shortName: "Workers AI",
    accent: "#f6821f",
    supportsReasoning: true,
  },
};

/**
 * Curated Late-2026 model catalog.
 * Users can also enter ANY custom model ID per column or refresh live provider catalogs.
 */
export const CURATED_MODELS: Record<ProviderId, ModelDefinition[]> = {
  openai: [
    {
      id: "gpt-6.2-astra",
      name: "GPT-6.2 Astra",
      provider: "openai",
      badge: "Flagship",
      contextWindow: "1M",
      supportsReasoning: true,
      inputPricePerM: 2.5,
      outputPricePerM: 12.0,
      description: "Flagship complex reasoning & coding",
    },
    {
      id: "gpt-6.2-sol",
      name: "GPT-6.2 Sol",
      provider: "openai",
      badge: "Balanced",
      contextWindow: "1M",
      supportsReasoning: true,
      inputPricePerM: 1.25,
      outputPricePerM: 6.0,
      description: "Balanced intelligence and speed workhorse",
    },
    {
      id: "gpt-6.1-terra",
      name: "GPT-6.1 Terra",
      provider: "openai",
      badge: "Fast",
      contextWindow: "512K",
      supportsReasoning: true,
      inputPricePerM: 0.6,
      outputPricePerM: 2.4,
      description: "Visual reasoning and fast execution",
    },
    {
      id: "gpt-6-luna",
      name: "GPT-6 Luna",
      provider: "openai",
      badge: "Lite",
      contextWindow: "256K",
      supportsReasoning: true,
      inputPricePerM: 0.15,
      outputPricePerM: 0.6,
      description: "High-volume, high-efficiency",
    },
    {
      id: "gpt-5",
      name: "GPT-5",
      provider: "openai",
      contextWindow: "400K",
      supportsReasoning: true,
      inputPricePerM: 1.25,
      outputPricePerM: 10.0,
      description: "GPT-5 generation model",
    },
    {
      id: "gpt-5-mini",
      name: "GPT-5 Mini",
      provider: "openai",
      contextWindow: "400K",
      supportsReasoning: true,
      inputPricePerM: 0.25,
      outputPricePerM: 2.0,
      description: "Compact GPT-5 model",
    },
  ],
  anthropic: [
    {
      id: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      provider: "anthropic",
      badge: "Flagship",
      contextWindow: "1M",
      supportsReasoning: true,
      inputPricePerM: 4.0,
      outputPricePerM: 20.0,
      description: "Flagship agentic coding & deep reasoning",
    },
    {
      id: "claude-sonnet-5-5",
      name: "Claude Sonnet 5.5",
      provider: "anthropic",
      badge: "Balanced",
      contextWindow: "1M",
      supportsReasoning: true,
      inputPricePerM: 2.0,
      outputPricePerM: 10.0,
      description: "Speed and intelligence production workhorse",
    },
    {
      id: "claude-haiku-5-5",
      name: "Claude Haiku 5.5",
      provider: "anthropic",
      badge: "Fast",
      contextWindow: "1M",
      supportsReasoning: true,
      inputPricePerM: 0.1,
      outputPricePerM: 0.5,
      description: "Fastest & lowest cost Claude",
    },
    {
      id: "claude-fable-5-2",
      name: "Claude Fable 5.2",
      provider: "anthropic",
      badge: "Extended",
      contextWindow: "1M",
      supportsReasoning: true,
      inputPricePerM: 8.0,
      outputPricePerM: 40.0,
      description: "Extended creative & analytical synthesis",
    },
  ],
  google: [
    {
      id: "gemini-4-carbon",
      name: "Gemini 4 Carbon",
      provider: "google",
      badge: "Flagship",
      contextWindow: "2M",
      supportsReasoning: true,
      inputPricePerM: 1.5,
      outputPricePerM: 10.0,
      description: "Flagship reasoning, software engineering & analysis",
    },
    {
      id: "gemini-4-hydrogen",
      name: "Gemini 4 Hydrogen",
      provider: "google",
      badge: "Balanced",
      contextWindow: "1M",
      supportsReasoning: true,
      inputPricePerM: 0.75,
      outputPricePerM: 4.5,
      description: "Everyday coding & data analytics balance",
    },
    {
      id: "gemini-4-neon",
      name: "Gemini 4 Neon",
      provider: "google",
      badge: "Agentic",
      contextWindow: "1M",
      supportsReasoning: true,
      inputPricePerM: 0.45,
      outputPricePerM: 2.5,
      description: "High-speed near-Carbon quality for agents",
    },
    {
      id: "gemini-4-argon",
      name: "Gemini 4 Argon",
      provider: "google",
      badge: "Value",
      contextWindow: "1M",
      supportsReasoning: true,
      inputPricePerM: 0.3,
      outputPricePerM: 1.5,
      description: "Fast, lower-cost frontier reasoning",
    },
    {
      id: "gemini-3.8-flash",
      name: "Gemini 3.8 Flash",
      provider: "google",
      badge: "Flash",
      contextWindow: "1M",
      supportsReasoning: true,
      inputPricePerM: 0.15,
      outputPricePerM: 0.6,
      description: "Primary high-throughput low-latency Flash",
    },
    {
      id: "gemini-3.5-flash-lite",
      name: "Gemini 3.5 Flash Lite",
      provider: "google",
      badge: "Lite",
      contextWindow: "1M",
      supportsReasoning: false,
      inputPricePerM: 0.05,
      outputPricePerM: 0.2,
      description: "Ultra-fast, lowest-cost high-volume",
    },
  ],
  "workers-ai": [
    {
      id: "@cf/zai-org/glm-5.3",
      name: "GLM 5.3",
      provider: "workers-ai",
      badge: "Flagship",
      contextWindow: "1M",
      supportsReasoning: true,
      inputPricePerM: 0.0,
      outputPricePerM: 0.0,
      description: "Z.ai flagship agentic coding & reasoning on Workers AI",
    },
    {
      id: "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
      name: "DeepSeek V4.1 Flash",
      provider: "workers-ai",
      badge: "MoE 552B",
      contextWindow: "128K",
      supportsReasoning: true,
      inputPricePerM: 0.0,
      outputPricePerM: 0.0,
      description: "DeepSeek V4.1 Flash multimodal MoE",
    },
    {
      id: "@cf/openai/gpt-oss-120b",
      name: "GPT-OSS 120B",
      provider: "workers-ai",
      badge: "Reasoning",
      contextWindow: "128K",
      supportsReasoning: true,
      inputPricePerM: 0.0,
      outputPricePerM: 0.0,
      description: "OpenAI open-weight 120B reasoning model",
    },
    {
      id: "@cf/google/gemma-4-26b-a4b-it",
      name: "Gemma 4 26B",
      provider: "workers-ai",
      badge: "Open",
      contextWindow: "128K",
      supportsReasoning: true,
      inputPricePerM: 0.0,
      outputPricePerM: 0.0,
      description: "Google Gemma 4 26B open-weight model",
    },
    {
      id: "@cf/qwen/qwen3.8-27b",
      name: "Qwen 3.8 27B",
      provider: "workers-ai",
      badge: "Coding",
      contextWindow: "128K",
      supportsReasoning: true,
      inputPricePerM: 0.0,
      outputPricePerM: 0.0,
      description: "Qwen 3.8 27B instruction & reasoning model",
    },
    {
      id: "@cf/meta/llama-4-scout-17b-16e-instruct",
      name: "Llama 4 Scout 17B",
      provider: "workers-ai",
      badge: "Fast",
      contextWindow: "128K",
      supportsReasoning: false,
      inputPricePerM: 0.0,
      outputPricePerM: 0.0,
      description: "Meta Llama 4 Scout natively multimodal MoE",
    },
    {
      id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      name: "Llama 3.3 70B FP8 Fast",
      provider: "workers-ai",
      badge: "FP8 Fast",
      contextWindow: "128K",
      supportsReasoning: false,
      inputPricePerM: 0.0,
      outputPricePerM: 0.0,
      description: "Llama 3.3 70B FP8 ultra-fast edge inference",
    },
  ],
};

export const DEFAULT_COLUMNS: Array<{
  provider: ProviderId;
  model: string;
  reasoningEffort?: ReasoningEffort;
}> = [
  { provider: "openai", model: "gpt-6.2-astra", reasoningEffort: "off" },
  { provider: "anthropic", model: "claude-sonnet-5-5", reasoningEffort: "off" },
  { provider: "google", model: "gemini-4-carbon", reasoningEffort: "off" },
  { provider: "workers-ai", model: "@cf/zai-org/glm-5.3", reasoningEffort: "off" },
];

export const PRESET_PROMPTS: PresetPrompt[] = [
  {
    id: "coding-sse",
    category: "Coding",
    title: "Async SSE Parser",
    prompt:
      "Write a concise, production-ready TypeScript async generator `parseSSE(stream: ReadableStream<Uint8Array>)` that handles chunk boundaries, multi-line `data:` fields, CRLF line endings, and comments. Include 2 subtle edge cases most implementations miss.",
  },
  {
    id: "reasoning-puzzle",
    category: "Reasoning",
    title: "Constraint Puzzle",
    prompt:
      "Four engineers (Ada, Ben, Cleo, Dan) each deploy one service (Auth, Billing, Search, Video) to one region (EU, US, APAC, LATAM). Clues: 1) Ada is not in US and did not deploy Auth. 2) Video is deployed in APAC. 3) Ben deployed either Auth or Search, and is in EU. 4) Cleo did not deploy Video and is not in LATAM. 5) Auth is not in LATAM. Who deployed what, and where? Prove uniqueness concisely.",
  },
  {
    id: "web-platform",
    category: "Web Platform",
    title: "Modern CSS & Dialogs",
    prompt:
      "Compare implementing a theme-aware modal dialog in modern Baseline HTML/CSS using `<dialog>`, `light-dark()`, `color-scheme`, and `::backdrop` vs a traditional React portal library. Give a crisp code snippet and call out 3 real browser gotchas.",
  },
  {
    id: "writing-exec",
    category: "Writing",
    title: "Architecture RFC",
    prompt:
      "Draft a crisp 1-page RFC arguing whether a mid-sized SaaS team should migrate its edge API and SQLite state from a single-region Node monolith to Cloudflare Workers + D1. Include concrete tradeoffs, migration risks, and a clear recommendation.",
  },
  {
    id: "trick-logic",
    category: "Trick Logic",
    title: "Careful Reading Check",
    prompt:
      "A surgeon says to the patient on the operating table, 'I can't operate on this boy — he is my son.' The surgeon is not the boy's father, and the boy has only one biological father and one biological mother. Wait: now suppose the boy ALSO has two adoptive fathers and zero sisters. List all plausible explanations in 3 crisp bullet points without falling for outdated assumptions.",
  },
];

export function findModelDefinition(
  provider: ProviderId,
  modelId: string,
): ModelDefinition | undefined {
  return CURATED_MODELS[provider]?.find((m) => m.id === modelId);
}
