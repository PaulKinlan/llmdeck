import { findModelDefinition } from "./models.js";
import type { ProviderId } from "./types.js";

export function estimateCostUsd(
  provider: ProviderId,
  modelId: string,
  inputTokens: number | null,
  outputTokens: number | null,
): number | null {
  if (inputTokens === null && outputTokens === null) return null;
  const def = findModelDefinition(provider, modelId);
  if (!def || def.inputPricePerM === undefined || def.outputPricePerM === undefined) {
    return null;
  }
  const inCost = ((inputTokens ?? 0) / 1_000_000) * def.inputPricePerM;
  const outCost = ((outputTokens ?? 0) / 1_000_000) * def.outputPricePerM;
  return Number((inCost + outCost).toFixed(6));
}

export function formatCostUsd(cost: number | null, provider?: ProviderId): string {
  if (provider === "workers-ai" && (cost === 0 || cost === null)) {
    return "Included";
  }
  if (cost === null) return "—";
  if (cost === 0) return "$0.00";
  if (cost < 0.0001) return "<$0.0001";
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  return `$${cost.toFixed(3)}`;
}

export function formatDuration(ms: number | null): string {
  if (ms === null || Number.isNaN(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function estimateTokenCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  // Rough ~4 chars per token heuristic for fallback when provider omits usage
  return Math.max(1, Math.ceil(trimmed.length / 4));
}
