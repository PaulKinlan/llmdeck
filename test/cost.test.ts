import { describe, expect, it } from "vitest";
import {
  estimateCostUsd,
  estimateTokenCount,
  formatCostUsd,
  formatDuration,
} from "../src/shared/cost.js";

describe("cost and telemetry helpers", () => {
  it("estimates USD cost for known curated models", () => {
    // gpt-6.2-astra: $2.5 / 1M input, $12.0 / 1M output
    const cost = estimateCostUsd("openai", "gpt-6.2-astra", 1000, 500);
    expect(cost).toBeCloseTo(0.0025 + 0.006, 6);
  });

  it("returns null for unknown models or missing token counts", () => {
    expect(estimateCostUsd("openai", "unknown-custom-model", 100, 100)).toBeNull();
    expect(estimateCostUsd("openai", "gpt-6.2-astra", null, null)).toBeNull();
  });

  it("formats cost for paid providers and Workers AI", () => {
    expect(formatCostUsd(0, "workers-ai")).toBe("Included");
    expect(formatCostUsd(null, "workers-ai")).toBe("Included");
    expect(formatCostUsd(null, "openai")).toBe("—");
    expect(formatCostUsd(0, "openai")).toBe("$0.00");
    expect(formatCostUsd(0.00005, "openai")).toBe("<$0.0001");
    expect(formatCostUsd(0.0042, "openai")).toBe("$0.0042");
    expect(formatCostUsd(0.125, "openai")).toBe("$0.125");
  });

  it("formats durations cleanly in ms and seconds", () => {
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(Number.NaN)).toBe("—");
    expect(formatDuration(245.7)).toBe("246ms");
    expect(formatDuration(1520)).toBe("1.52s");
  });

  it("estimates token counts as a fallback heuristic", () => {
    expect(estimateTokenCount("   ")).toBe(0);
    expect(estimateTokenCount("hi")).toBe(1);
    expect(estimateTokenCount("a".repeat(40))).toBe(10);
  });
});
