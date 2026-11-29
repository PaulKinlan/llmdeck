import { parseSSEStream } from "./sse.js";
import { ProviderError, type ProviderStreamOptions, type StreamCallbacks } from "./types.js";

/**
 * Streams open-weight models directly via Cloudflare Workers AI binding (`env.AI`).
 * Handles both classic Workers AI `{ response }` SSE chunks and OpenAI-compatible
 * `{ choices: [{ delta: { content, reasoning_content } }] }` chunks, plus inline `<think>` blocks.
 */
export async function streamWorkersAI(
  ai: Ai | undefined,
  options: ProviderStreamOptions,
  callbacks: StreamCallbacks,
): Promise<void> {
  if (!ai) {
    throw new ProviderError("workers-ai", "Workers AI binding (env.AI) is not available.", 500);
  }

  const messages: Array<{ role: string; content: string }> = [];
  if (options.systemPrompt) {
    messages.push({ role: "system", content: options.systemPrompt });
  }
  for (const m of options.messages) {
    messages.push({ role: m.role, content: m.content });
  }

  const input: Record<string, unknown> = {
    messages,
    max_tokens: options.maxTokens,
    temperature: options.temperature,
    stream: true,
  };

  if (options.reasoningEffort !== "off") {
    input.reasoning = { effort: options.reasoningEffort };
  }

  let result: unknown;
  try {
    result = await (ai.run as (model: string, input: Record<string, unknown>) => Promise<unknown>)(
      options.model,
      input,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new ProviderError("workers-ai", message, 502);
  }

  // Non-streaming fallback if a model ignores stream:true and returns JSON directly
  if (!(result instanceof ReadableStream)) {
    const obj = result as Record<string, unknown> | null;
    if (obj && typeof obj.response === "string") {
      await callbacks.onText(obj.response);
    } else if (obj && Array.isArray(obj.choices)) {
      const msg = (obj.choices[0] as Record<string, unknown> | undefined)?.message as
        | Record<string, unknown>
        | undefined;
      if (typeof msg?.reasoning_content === "string") {
        await callbacks.onThinking(msg.reasoning_content);
      }
      if (typeof msg?.content === "string") {
        await callbacks.onText(msg.content);
      }
    }
    const usage = obj?.usage as Record<string, unknown> | undefined;
    if (usage) {
      await callbacks.onUsage({
        inputTokens: Number(usage.prompt_tokens ?? 0),
        outputTokens: Number(usage.completion_tokens ?? 0),
      });
    }
    return;
  }

  // Track inline <think>...</think> state for open models that emit XML thinking tags
  let inThinkTag = false;
  let tagBuffer = "";

  const emitWithThinkParsing = async (chunk: string) => {
    tagBuffer += chunk;
    while (tagBuffer.length > 0) {
      if (!inThinkTag) {
        const openIdx = tagBuffer.indexOf("<think>");
        if (openIdx !== -1) {
          const before = tagBuffer.slice(0, openIdx);
          if (before) await callbacks.onText(before);
          tagBuffer = tagBuffer.slice(openIdx + 7);
          inThinkTag = true;
          continue;
        }
        // Keep a tiny tail in case `<think>` is split across chunk boundaries
        const possibleTagStart = tagBuffer.lastIndexOf("<");
        if (possibleTagStart !== -1 && tagBuffer.length - possibleTagStart < 7) {
          const safe = tagBuffer.slice(0, possibleTagStart);
          if (safe) await callbacks.onText(safe);
          tagBuffer = tagBuffer.slice(possibleTagStart);
          break;
        }
        await callbacks.onText(tagBuffer);
        tagBuffer = "";
      } else {
        const closeIdx = tagBuffer.indexOf("</think>");
        if (closeIdx !== -1) {
          const thinkPart = tagBuffer.slice(0, closeIdx);
          if (thinkPart) await callbacks.onThinking(thinkPart);
          tagBuffer = tagBuffer.slice(closeIdx + 8);
          inThinkTag = false;
          continue;
        }
        const possibleTagStart = tagBuffer.lastIndexOf("<");
        if (possibleTagStart !== -1 && tagBuffer.length - possibleTagStart < 8) {
          const safe = tagBuffer.slice(0, possibleTagStart);
          if (safe) await callbacks.onThinking(safe);
          tagBuffer = tagBuffer.slice(possibleTagStart);
          break;
        }
        await callbacks.onThinking(tagBuffer);
        tagBuffer = "";
      }
    }
  };

  for await (const msg of parseSSEStream(result as ReadableStream<Uint8Array>)) {
    if (options.signal.aborted) break;
    if (msg.data === "[DONE]") break;

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(msg.data) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (typeof parsed.response === "string" && parsed.response.length > 0) {
      await emitWithThinkParsing(parsed.response);
    }

    const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
    const choice = choices?.[0];
    if (choice) {
      const delta = choice.delta as Record<string, unknown> | undefined;
      const reasoningChunk =
        (typeof delta?.reasoning_content === "string" && delta.reasoning_content) ||
        (typeof delta?.reasoning === "string" && delta.reasoning) ||
        "";
      if (reasoningChunk) {
        await callbacks.onThinking(reasoningChunk);
      }
      if (typeof delta?.content === "string" && delta.content.length > 0) {
        await emitWithThinkParsing(delta.content);
      }
      if (typeof choice.finish_reason === "string" && choice.finish_reason) {
        callbacks.onFinishReason?.(choice.finish_reason);
      }
    }

    const usage = parsed.usage as Record<string, unknown> | undefined;
    if (usage) {
      await callbacks.onUsage({
        inputTokens: Number(usage.prompt_tokens ?? 0),
        outputTokens: Number(usage.completion_tokens ?? 0),
      });
    }
  }

  // Flush any remaining buffered characters at end of stream
  if (tagBuffer.length > 0) {
    if (inThinkTag) {
      await callbacks.onThinking(tagBuffer);
    } else {
      await callbacks.onText(tagBuffer);
    }
  }
}
