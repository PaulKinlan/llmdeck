import { parseSSEStream } from "./sse.js";
import {
  ProviderError,
  extractErrorMessage,
  type ProviderStreamOptions,
  type StreamCallbacks,
} from "./types.js";

const OPENAI_API_BASE = "https://api.openai.com/v1";

function isReasoningOnlyTemperatureModel(model: string): boolean {
  const m = model.toLowerCase();
  return (
    m.startsWith("o1") ||
    m.startsWith("o3") ||
    m.startsWith("o4") ||
    m.startsWith("gpt-5") ||
    m.startsWith("gpt-6")
  );
}

/**
 * Streams via OpenAI Responses API (/v1/responses) for unified GPT-5/GPT-6 reasoning & text,
 * with automatic fallback to Chat Completions (/v1/chat/completions) when needed.
 */
export async function streamOpenAI(
  apiKey: string,
  options: ProviderStreamOptions,
  callbacks: StreamCallbacks,
): Promise<void> {
  if (!apiKey) {
    throw new ProviderError("openai", "OPENAI_API_KEY is not configured.", 400);
  }

  // Prefer Responses API when reasoning effort is requested or for GPT-5/6/o-series models;
  // it cleanly exposes reasoning summary deltas and unified token usage.
  const useResponsesApi =
    options.reasoningEffort !== "off" || isReasoningOnlyTemperatureModel(options.model);

  if (useResponsesApi) {
    const res = await fetchOpenAIResponses(apiKey, options, true);
    if (res.ok && res.body) {
      await consumeResponsesStream(res.body, callbacks);
      return;
    }

    const errText = await res.text();
    // If temperature wasn't supported for this reasoning model, retry without temperature
    if (res.status === 400 && /temperature/i.test(errText)) {
      const retry = await fetchOpenAIResponses(apiKey, options, false);
      if (retry.ok && retry.body) {
        await consumeResponsesStream(retry.body, callbacks);
        return;
      }
      const retryErr = await retry.text();
      throw new ProviderError(
        "openai",
        extractErrorMessage(retryErr, `OpenAI API error (${retry.status})`),
        retry.status,
      );
    }

    // If reasoning summary or Responses API isn't supported for a custom/legacy model, fallback to Chat Completions
    if (res.status === 400 || res.status === 404) {
      const chatFallback = await tryChatCompletions(apiKey, options, callbacks);
      if (chatFallback) return;
    }

    throw new ProviderError(
      "openai",
      extractErrorMessage(errText, `OpenAI API error (${res.status})`),
      res.status,
    );
  }

  const ok = await tryChatCompletions(apiKey, options, callbacks);
  if (!ok) {
    throw new ProviderError("openai", "Failed to stream from OpenAI API.", 502);
  }
}

async function fetchOpenAIResponses(
  apiKey: string,
  options: ProviderStreamOptions,
  includeTemperature: boolean,
): Promise<Response> {
  const input = options.messages.map((m) => ({
    role: m.role,
    content: m.content,
  }));

  const body: Record<string, unknown> = {
    model: options.model,
    input,
    max_output_tokens: options.maxTokens,
    stream: true,
  };

  if (options.systemPrompt) {
    body.instructions = options.systemPrompt;
  }

  if (options.reasoningEffort !== "off") {
    body.reasoning = {
      effort: options.reasoningEffort,
      summary: "auto",
    };
  } else if (includeTemperature && !isReasoningOnlyTemperatureModel(options.model)) {
    body.temperature = options.temperature;
  }

  return fetch(`${OPENAI_API_BASE}/responses`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: options.signal,
  });
}

async function consumeResponsesStream(
  body: ReadableStream<Uint8Array>,
  callbacks: StreamCallbacks,
): Promise<void> {
  for await (const msg of parseSSEStream(body)) {
    if (msg.data === "[DONE]") break;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(msg.data) as Record<string, unknown>;
    } catch {
      continue;
    }

    const type = (parsed.type as string | undefined) ?? msg.event;
    if (type === "response.output_text.delta" && typeof parsed.delta === "string") {
      await callbacks.onText(parsed.delta);
    } else if (
      (type === "response.reasoning_summary_text.delta" ||
        type === "response.reasoning_text.delta") &&
      typeof parsed.delta === "string"
    ) {
      await callbacks.onThinking(parsed.delta);
    } else if (type === "response.completed" || type === "response.incomplete") {
      const responseObj = parsed.response as Record<string, unknown> | undefined;
      const usage = responseObj?.usage as Record<string, unknown> | undefined;
      if (usage) {
        const outDetails = usage.output_tokens_details as Record<string, unknown> | undefined;
        await callbacks.onUsage({
          inputTokens: Number(usage.input_tokens ?? 0),
          outputTokens: Number(usage.output_tokens ?? 0),
          reasoningTokens:
            typeof outDetails?.reasoning_tokens === "number"
              ? outDetails.reasoning_tokens
              : undefined,
        });
      }
      if (typeof responseObj?.status === "string") {
        callbacks.onFinishReason?.(responseObj.status);
      }
    } else if (type === "error" || type === "response.failed") {
      const errObj = (parsed.error ??
        (parsed.response as Record<string, unknown> | undefined)?.error) as
        | Record<string, unknown>
        | undefined;
      throw new ProviderError(
        "openai",
        typeof errObj?.message === "string" ? errObj.message : "OpenAI stream error",
        500,
      );
    }
  }
}

async function tryChatCompletions(
  apiKey: string,
  options: ProviderStreamOptions,
  callbacks: StreamCallbacks,
): Promise<boolean> {
  const messages: Array<{ role: string; content: string }> = [];
  if (options.systemPrompt) {
    messages.push({ role: "system", content: options.systemPrompt });
  }
  for (const m of options.messages) {
    messages.push({ role: m.role, content: m.content });
  }

  const makeBody = (includeTemp: boolean): Record<string, unknown> => {
    const payload: Record<string, unknown> = {
      model: options.model,
      messages,
      max_completion_tokens: options.maxTokens,
      stream: true,
      stream_options: { include_usage: true },
    };
    if (options.reasoningEffort !== "off") {
      payload.reasoning_effort = options.reasoningEffort;
    } else if (includeTemp) {
      payload.temperature = options.temperature;
    }
    return payload;
  };

  let res = await fetch(`${OPENAI_API_BASE}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(makeBody(!isReasoningOnlyTemperatureModel(options.model))),
    signal: options.signal,
  });

  if (!res.ok) {
    const errText = await res.text();
    if (res.status === 400 && /temperature/i.test(errText)) {
      res = await fetch(`${OPENAI_API_BASE}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(makeBody(false)),
        signal: options.signal,
      });
    } else {
      throw new ProviderError(
        "openai",
        extractErrorMessage(errText, `OpenAI Chat API error (${res.status})`),
        res.status,
      );
    }
  }

  if (!res.ok || !res.body) {
    const errText = await res.text();
    throw new ProviderError(
      "openai",
      extractErrorMessage(errText, `OpenAI Chat API error (${res.status})`),
      res.status,
    );
  }

  for await (const msg of parseSSEStream(res.body)) {
    if (msg.data === "[DONE]") break;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(msg.data) as Record<string, unknown>;
    } catch {
      continue;
    }

    const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
    const choice = choices?.[0];
    if (choice) {
      const delta = choice.delta as Record<string, unknown> | undefined;
      if (typeof delta?.reasoning_content === "string" && delta.reasoning_content) {
        await callbacks.onThinking(delta.reasoning_content);
      }
      if (typeof delta?.content === "string" && delta.content) {
        await callbacks.onText(delta.content);
      }
      if (typeof choice.finish_reason === "string" && choice.finish_reason) {
        callbacks.onFinishReason?.(choice.finish_reason);
      }
    }

    const usage = parsed.usage as Record<string, unknown> | undefined;
    if (usage) {
      const completionDetails = usage.completion_tokens_details as
        | Record<string, unknown>
        | undefined;
      await callbacks.onUsage({
        inputTokens: Number(usage.prompt_tokens ?? 0),
        outputTokens: Number(usage.completion_tokens ?? 0),
        reasoningTokens:
          typeof completionDetails?.reasoning_tokens === "number"
            ? completionDetails.reasoning_tokens
            : undefined,
      });
    }
  }
  return true;
}

export async function listOpenAIModels(apiKey: string): Promise<string[]> {
  const res = await fetch(`${OPENAI_API_BASE}/models`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) {
    throw new Error(`OpenAI /models HTTP ${res.status}`);
  }
  const json = (await res.json()) as { data?: Array<{ id: string }> };
  return (json.data ?? [])
    .map((m) => m.id)
    .filter((id) => /^(gpt-|o[1345]-|chatgpt-)/.test(id))
    .sort();
}
