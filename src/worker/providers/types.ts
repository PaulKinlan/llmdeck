import type { ProviderId, ReasoningEffort, TokenUsage } from "../../shared/types.js";

export interface NormalizedMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ProviderStreamOptions {
  model: string;
  messages: NormalizedMessage[];
  systemPrompt?: string;
  temperature: number;
  maxTokens: number;
  reasoningEffort: ReasoningEffort;
  signal: AbortSignal;
}

export interface StreamCallbacks {
  onThinking: (delta: string) => Promise<void> | void;
  onText: (delta: string) => Promise<void> | void;
  onUsage: (usage: TokenUsage) => Promise<void> | void;
  onFinishReason?: (reason: string) => void;
}

export interface ProviderEnv {
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  GOOGLE_GENERATIVE_AI_API_KEY?: string;
  AI?: Ai;
}

export class ProviderError extends Error {
  status: number;
  provider: ProviderId;

  constructor(provider: ProviderId, message: string, status = 500) {
    super(message);
    this.name = "ProviderError";
    this.provider = provider;
    this.status = status;
  }
}

export function extractErrorMessage(raw: string, fallback: string): string {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.error === "string") return parsed.error;
    if (parsed.error && typeof parsed.error === "object") {
      const errObj = parsed.error as Record<string, unknown>;
      if (typeof errObj.message === "string") return errObj.message;
    }
    if (typeof parsed.message === "string") return parsed.message;
  } catch {
    // Plain text error body
  }
  return raw.length > 400 ? `${raw.slice(0, 400)}...` : raw;
}
