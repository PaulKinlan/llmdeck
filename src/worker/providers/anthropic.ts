import { parseSSEStream } from "./sse.js";
import {
  ProviderError,
  extractErrorMessage,
  type ProviderStreamOptions,
  type StreamCallbacks,
} from "./types.js";

const ANTHROPIC_API_BASE = "https://api.anthropic.com/v1";
const ANTHROPIC_VERSION = "2023-06-01";

const THINKING_BUDGETS: Record<string, number> = {
  low: 1024,
  medium: 4096,
  high: 10240,
};

export async function streamAnthropic(
  apiKey: string,
  options: ProviderStreamOptions,
  callbacks: StreamCallbacks,
): Promise<void> {
  if (!apiKey) {
    throw new ProviderError("anthropic", "ANTHROPIC_API_KEY is not configured.", 400);
  }

  const thinkingEnabled = options.reasoningEffort !== "off";
  const budgetTokens = thinkingEnabled ? (THINKING_BUDGETS[options.reasoningEffort] ?? 4096) : 0;
  // Anthropic requires max_tokens > thinking.budget_tokens
  const effectiveMaxTokens = thinkingEnabled
    ? Math.max(options.maxTokens, budgetTokens + 1024)
    : options.maxTokens;

  const body: Record<string, unknown> = {
    model: options.model,
    max_tokens: effectiveMaxTokens,
    stream: true,
    messages: options.messages.map((m) => ({
      role: m.role,
      content: m.content,
    })),
  };

  if (options.systemPrompt) {
    body.system = options.systemPrompt;
  }

  if (thinkingEnabled) {
    body.thinking = {
      type: "enabled",
      budget_tokens: budgetTokens,
    };
  }

  const sendRequest = (includeTemp: boolean) => {
    const reqBody = { ...body };
    if (includeTemp && !thinkingEnabled) {
      // Anthropic accepts temperature in [0, 1] on older models; newer 5.5+ models deprecate it
      reqBody.temperature = Math.min(1, Math.max(0, options.temperature));
    }
    return fetch(`${ANTHROPIC_API_BASE}/messages`, {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
        "content-type": "application/json",
      },
      body: JSON.stringify(reqBody),
      signal: options.signal,
    });
  };

  let res = await sendRequest(!thinkingEnabled);

  if (!res.ok && !thinkingEnabled) {
    const errText = await res.text();
    if (res.status === 400 && /temperature/i.test(errText)) {
      res = await sendRequest(false);
    } else {
      throw new ProviderError(
        "anthropic",
        extractErrorMessage(errText, `Anthropic API error (${res.status})`),
        res.status,
      );
    }
  }

  if (!res.ok || !res.body) {
    const errText = await res.text();
    throw new ProviderError(
      "anthropic",
      extractErrorMessage(errText, `Anthropic API error (${res.status})`),
      res.status,
    );
  }

  let inputTokens = 0;
  let outputTokens = 0;

  for await (const msg of parseSSEStream(res.body)) {
    if (!msg.data || msg.data === "[DONE]") continue;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(msg.data) as Record<string, unknown>;
    } catch {
      continue;
    }

    const type = (parsed.type as string | undefined) ?? msg.event;
    if (type === "message_start") {
      const message = parsed.message as Record<string, unknown> | undefined;
      const usage = message?.usage as Record<string, unknown> | undefined;
      if (typeof usage?.input_tokens === "number") {
        inputTokens = usage.input_tokens;
      }
    } else if (type === "content_block_delta") {
      const delta = parsed.delta as Record<string, unknown> | undefined;
      if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
        await callbacks.onThinking(delta.thinking);
      } else if (delta?.type === "text_delta" && typeof delta.text === "string") {
        await callbacks.onText(delta.text);
      }
    } else if (type === "message_delta") {
      const usage = parsed.usage as Record<string, unknown> | undefined;
      if (typeof usage?.output_tokens === "number") {
        outputTokens = usage.output_tokens;
      }
      const delta = parsed.delta as Record<string, unknown> | undefined;
      if (typeof delta?.stop_reason === "string" && delta.stop_reason) {
        callbacks.onFinishReason?.(delta.stop_reason);
      }
    } else if (type === "error") {
      const err = parsed.error as Record<string, unknown> | undefined;
      throw new ProviderError(
        "anthropic",
        typeof err?.message === "string" ? err.message : "Anthropic stream error",
        500,
      );
    }
  }

  if (inputTokens > 0 || outputTokens > 0) {
    await callbacks.onUsage({ inputTokens, outputTokens });
  }
}

export async function listAnthropicModels(apiKey: string): Promise<string[]> {
  const res = await fetch(`${ANTHROPIC_API_BASE}/models?limit=100`, {
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": ANTHROPIC_VERSION,
    },
  });
  if (!res.ok) {
    throw new Error(`Anthropic /models HTTP ${res.status}`);
  }
  const json = (await res.json()) as { data?: Array<{ id: string }> };
  return (json.data ?? []).map((m) => m.id);
}
