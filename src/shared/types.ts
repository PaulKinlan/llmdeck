export type ProviderId = "openai" | "anthropic" | "google" | "workers-ai";

export type ReasoningEffort = "off" | "low" | "medium" | "high";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  metrics?: TurnMetrics;
  error?: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  estimated?: boolean;
}

export interface TurnMetrics {
  ttftMs: number | null;
  totalMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens?: number | null;
  tokensPerSec: number | null;
  estimatedCostUsd: number | null;
  usageEstimated?: boolean;
}

export interface ModelDefinition {
  id: string;
  name: string;
  provider: ProviderId;
  badge?: string;
  contextWindow?: string;
  supportsReasoning?: boolean;
  /** USD per 1M input tokens */
  inputPricePerM?: number;
  /** USD per 1M output tokens */
  outputPricePerM?: number;
  description?: string;
}

export interface ProviderMetadata {
  id: ProviderId;
  name: string;
  shortName: string;
  accent: string;
  configured: boolean;
  supportsReasoning: boolean;
  models: ModelDefinition[];
}

export interface ModelsResponse {
  providers: Record<ProviderId, ProviderMetadata>;
  defaultColumns: Array<{
    provider: ProviderId;
    model: string;
    reasoningEffort?: ReasoningEffort;
  }>;
  liveProbed?: boolean;
  liveModels?: Partial<Record<ProviderId, string[]>>;
  probeErrors?: Partial<Record<ProviderId, string>>;
}

export interface StreamRequestPayload {
  provider: ProviderId;
  model: string;
  /** Multi-turn conversation history ending with the latest user message */
  messages?: Array<{ role: "user" | "assistant"; content: string }>;
  /** Backwards-compatible single prompt field */
  prompt?: string;
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: ReasoningEffort;
}

export type StreamEvent =
  | { type: "start"; provider: ProviderId; model: string; startedAt: number }
  | { type: "thinking"; delta: string }
  | { type: "text"; delta: string }
  | { type: "usage"; usage: TokenUsage }
  | {
      type: "done";
      ttftMs: number | null;
      totalMs: number;
      usage: TokenUsage | null;
      finishReason?: string;
    }
  | { type: "error"; message: string; status?: number };

export interface JudgeVerdict {
  provider: ProviderId;
  model: string;
  markdown: string;
  createdAt: string;
}

export interface JudgeRequestPayload {
  provider: ProviderId;
  model: string;
  prompt: string;
  systemPrompt?: string;
  candidates: Array<{
    label: string;
    provider: ProviderId;
    model: string;
    content: string;
    ttftMs?: number | null;
    totalMs?: number | null;
    tokensPerSec?: number | null;
    estimatedCostUsd?: number | null;
  }>;
}

export interface SavedColumnResponse {
  columnIndex: number;
  provider: ProviderId;
  model: string;
  modelName: string;
  temperature: number;
  maxTokens: number;
  reasoningEffort?: ReasoningEffort | null;
  messages: ChatMessage[];
  content: string;
  reasoning: string;
  ttftMs: number | null;
  totalMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  tokensPerSec: number | null;
  estimatedCostUsd: number | null;
  status: "complete" | "error" | "aborted";
  errorMessage?: string | null;
}

export interface SavedRun {
  id: string;
  title: string;
  systemPrompt: string;
  prompt: string;
  turns: string[];
  judge: JudgeVerdict | null;
  createdAt: string;
  responses: SavedColumnResponse[];
}

export interface RunSummary {
  id: string;
  title: string;
  prompt: string;
  createdAt: string;
  columnCount: number;
  models: Array<{ provider: ProviderId; model: string; modelName: string }>;
  hasJudge: boolean;
}

export interface SaveRunPayload {
  title?: string;
  systemPrompt: string;
  prompt: string;
  turns: string[];
  judge: JudgeVerdict | null;
  responses: SavedColumnResponse[];
}

export interface PresetPrompt {
  id: string;
  category: string;
  title: string;
  systemPrompt?: string;
  prompt: string;
}
