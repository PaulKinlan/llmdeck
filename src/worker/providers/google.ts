import { parseSSEStream } from "./sse.js";
import {
  ProviderError,
  extractErrorMessage,
  type ProviderStreamOptions,
  type StreamCallbacks,
} from "./types.js";

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";

const THINKING_BUDGETS: Record<string, number> = {
  low: 1024,
  medium: 4096,
  high: 12288,
};

export async function streamGoogle(
  apiKey: string,
  options: ProviderStreamOptions,
  callbacks: StreamCallbacks,
): Promise<void> {
  if (!apiKey) {
    throw new ProviderError("google", "GOOGLE_GENERATIVE_AI_API_KEY is not configured.", 400);
  }

  const contents = options.messages.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));

  const generationConfig: Record<string, unknown> = {
    temperature: options.temperature,
    maxOutputTokens: options.maxTokens,
  };

  if (options.reasoningEffort !== "off") {
    generationConfig.thinkingConfig = {
      includeThoughts: true,
      thinkingBudget: THINKING_BUDGETS[options.reasoningEffort] ?? 4096,
    };
  }

  const body: Record<string, unknown> = {
    contents,
    generationConfig,
  };

  if (options.systemPrompt) {
    body.systemInstruction = {
      parts: [{ text: options.systemPrompt }],
    };
  }

  const modelPath = options.model.startsWith("models/")
    ? options.model
    : `models/${encodeURIComponent(options.model)}`;

  let res = await fetch(`${GEMINI_API_BASE}/${modelPath}:streamGenerateContent?alt=sse`, {
    method: "POST",
    headers: {
      "x-goog-api-key": apiKey,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    signal: options.signal,
  });

  // Graceful retry if thinkingConfig isn't supported on a lightweight model (e.g. flash-lite)
  if (!res.ok && options.reasoningEffort !== "off") {
    const errText = await res.text();
    if (res.status === 400 && /thinking/i.test(errText)) {
      delete generationConfig.thinkingConfig;
      res = await fetch(`${GEMINI_API_BASE}/${modelPath}:streamGenerateContent?alt=sse`, {
        method: "POST",
        headers: {
          "x-goog-api-key": apiKey,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: options.signal,
      });
    } else {
      throw new ProviderError(
        "google",
        extractErrorMessage(errText, `Google Gemini API error (${res.status})`),
        res.status,
      );
    }
  }

  if (!res.ok || !res.body) {
    const errText = await res.text();
    throw new ProviderError(
      "google",
      extractErrorMessage(errText, `Google Gemini API error (${res.status})`),
      res.status,
    );
  }

  let latestUsage: { inputTokens: number; outputTokens: number; reasoningTokens?: number } | null =
    null;

  for await (const msg of parseSSEStream(res.body)) {
    if (!msg.data || msg.data === "[DONE]") continue;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(msg.data) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (parsed.error && typeof parsed.error === "object") {
      const errObj = parsed.error as Record<string, unknown>;
      throw new ProviderError(
        "google",
        typeof errObj.message === "string" ? errObj.message : "Gemini stream error",
        Number(errObj.code ?? 500),
      );
    }

    const candidates = parsed.candidates as Array<Record<string, unknown>> | undefined;
    const candidate = candidates?.[0];
    if (candidate) {
      const content = candidate.content as Record<string, unknown> | undefined;
      const parts = content?.parts as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(parts)) {
        for (const part of parts) {
          if (typeof part.text === "string" && part.text.length > 0) {
            if (part.thought === true) {
              await callbacks.onThinking(part.text);
            } else {
              await callbacks.onText(part.text);
            }
          }
        }
      }
      if (typeof candidate.finishReason === "string" && candidate.finishReason) {
        callbacks.onFinishReason?.(candidate.finishReason);
      }
    }

    const usageMeta = parsed.usageMetadata as Record<string, unknown> | undefined;
    if (usageMeta) {
      latestUsage = {
        inputTokens: Number(usageMeta.promptTokenCount ?? 0),
        outputTokens: Number(usageMeta.candidatesTokenCount ?? 0),
        reasoningTokens:
          typeof usageMeta.thoughtsTokenCount === "number"
            ? usageMeta.thoughtsTokenCount
            : undefined,
      };
    }
  }

  if (latestUsage) {
    await callbacks.onUsage(latestUsage);
  }
}

export async function listGoogleModels(apiKey: string): Promise<string[]> {
  const res = await fetch(`${GEMINI_API_BASE}/models?pageSize=100`, {
    headers: { "x-goog-api-key": apiKey },
  });
  if (!res.ok) {
    throw new Error(`Google /models HTTP ${res.status}`);
  }
  const json = (await res.json()) as {
    models?: Array<{ name: string; supportedGenerationMethods?: string[] }>;
  };
  return (json.models ?? [])
    .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""))
    .filter((id) => id.startsWith("gemini-"));
}
