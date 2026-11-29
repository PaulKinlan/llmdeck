import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { estimateTokenCount } from "../shared/cost.js";
import { CURATED_MODELS, DEFAULT_COLUMNS, PROVIDER_META, PROVIDER_ORDER } from "../shared/models.js";
import type {
  JudgeRequestPayload,
  ModelsResponse,
  ProviderId,
  ProviderMetadata,
  ReasoningEffort,
  SaveRunPayload,
  StreamEvent,
  StreamRequestPayload,
  TokenUsage,
} from "../shared/types.js";
import {
  clearSessionCookie,
  isRequestAuthenticated,
  requireAuth,
  setSessionCookie,
  verifyBearerToken,
} from "./auth.js";
import { deleteRun, getRunById, listRuns, saveRun } from "./db.js";
import type { AppBindings } from "./env.js";
import { isProviderConfigured, probeLiveModels, streamFromProvider } from "./providers/index.js";
import { ProviderError, type NormalizedMessage } from "./providers/types.js";

const VALID_PROVIDERS = new Set<ProviderId>(["openai", "anthropic", "google", "workers-ai"]);
const VALID_EFFORTS = new Set<ReasoningEffort>(["off", "low", "medium", "high"]);

const app = new Hono<{ Bindings: AppBindings }>();

// Structured error handling (never passThroughOnException)
app.onError((err, c) => {
  console.error(
    JSON.stringify({
      level: "error",
      message: "unhandled worker error",
      path: new URL(c.req.url).pathname,
      error: err instanceof Error ? err.message : String(err),
    }),
  );
  return c.json({ error: "Internal server error" }, 500);
});

// =============================================================================
// HEALTH & AUTH
// =============================================================================

app.get("/api/health", (c) => {
  return c.json({
    ok: true,
    service: "llmdeck",
    timestamp: new Date().toISOString(),
  });
});

app.get("/api/auth/status", async (c) => {
  const authRequired = Boolean(c.env.API_TOKEN);
  const authenticated = await isRequestAuthenticated(c, c.env.API_TOKEN);
  return c.json({ authRequired, authenticated });
});

app.post("/api/auth/login", async (c) => {
  const expected = c.env.API_TOKEN;
  if (!expected) {
    return c.json({ authenticated: true, authRequired: false });
  }

  let provided = "";
  const authHeader = c.req.header("Authorization");
  if (authHeader?.startsWith("Bearer ")) {
    provided = authHeader.slice(7).trim();
  } else {
    try {
      const body = (await c.req.json()) as { token?: string };
      provided = typeof body.token === "string" ? body.token.trim() : "";
    } catch {
      return c.json({ error: "Invalid request body" }, 400);
    }
  }

  const valid = await verifyBearerToken(provided, expected);
  if (!valid) {
    return c.json({ authenticated: false, error: "Invalid access token" }, 401);
  }

  await setSessionCookie(c, expected);
  return c.json({ authenticated: true, authRequired: true });
});

app.post("/api/auth/logout", (c) => {
  clearSessionCookie(c);
  return c.json({ authenticated: false });
});

// Backwards-compatible token verification endpoint
app.post("/api/verify-token", async (c) => {
  const expected = c.env.API_TOKEN;
  if (!expected) {
    return c.json({ valid: true });
  }

  const authHeader = c.req.header("Authorization");
  if (authHeader?.startsWith("Bearer ")) {
    const provided = authHeader.slice(7).trim();
    if (await verifyBearerToken(provided, expected)) {
      await setSessionCookie(c, expected);
      return c.json({ valid: true });
    }
    return c.json({ valid: false }, 401);
  }

  if (await isRequestAuthenticated(c, expected)) {
    return c.json({ valid: true });
  }

  return c.json({ valid: false }, 401);
});

// =============================================================================
// MODEL CATALOG & LIVE DISCOVERY
// =============================================================================

app.get("/api/models", async (c) => {
  const providers = {} as Record<ProviderId, ProviderMetadata>;
  for (const pid of PROVIDER_ORDER) {
    const meta = PROVIDER_META[pid];
    providers[pid] = {
      ...meta,
      configured: isProviderConfigured(pid, c.env),
      models: CURATED_MODELS[pid],
    };
  }

  const response: ModelsResponse = {
    providers,
    defaultColumns: DEFAULT_COLUMNS,
  };

  const wantProbe = c.req.query("probe") === "1" || c.req.query("probe") === "true";
  if (wantProbe) {
    const authed = await isRequestAuthenticated(c, c.env.API_TOKEN);
    if (!authed) {
      return c.json({ error: "Authentication required to probe live provider models" }, 401);
    }
    const { liveModels, probeErrors } = await probeLiveModels(c.env);
    response.liveProbed = true;
    response.liveModels = liveModels;
    if (Object.keys(probeErrors).length > 0) {
      response.probeErrors = probeErrors;
    }
  }

  return c.json(response);
});

// =============================================================================
// MULTI-MODEL STREAMING ENDPOINT
// =============================================================================

function normalizeMessages(payload: StreamRequestPayload): NormalizedMessage[] {
  if (Array.isArray(payload.messages) && payload.messages.length > 0) {
    return payload.messages
      .filter(
        (m): m is NormalizedMessage =>
          (m.role === "user" || m.role === "assistant") &&
          typeof m.content === "string" &&
          m.content.trim().length > 0,
      )
      .map((m) => ({ role: m.role, content: m.content }));
  }
  if (typeof payload.prompt === "string" && payload.prompt.trim().length > 0) {
    return [{ role: "user", content: payload.prompt }];
  }
  return [];
}

app.post("/api/stream", requireAuth(), async (c) => {
  let payload: StreamRequestPayload;
  try {
    payload = (await c.req.json()) as StreamRequestPayload;
  } catch {
    return c.json({ error: "Invalid JSON request body" }, 400);
  }

  if (!VALID_PROVIDERS.has(payload.provider)) {
    return c.json({ error: `Unknown provider: ${String(payload.provider)}` }, 400);
  }

  const model = typeof payload.model === "string" ? payload.model.trim() : "";
  if (!model || model.length > 160) {
    return c.json({ error: "A valid model identifier is required" }, 400);
  }

  const messages = normalizeMessages(payload);
  if (messages.length === 0) {
    return c.json({ error: "Prompt or messages array is required" }, 400);
  }

  const temperature =
    typeof payload.temperature === "number" && Number.isFinite(payload.temperature)
      ? Math.min(2, Math.max(0, payload.temperature))
      : 0.7;

  const maxTokens =
    typeof payload.maxTokens === "number" && Number.isFinite(payload.maxTokens)
      ? Math.min(32768, Math.max(16, Math.round(payload.maxTokens)))
      : 4096;

  const reasoningEffort: ReasoningEffort =
    payload.reasoningEffort && VALID_EFFORTS.has(payload.reasoningEffort)
      ? payload.reasoningEffort
      : "off";

  const systemPrompt =
    typeof payload.systemPrompt === "string" && payload.systemPrompt.trim().length > 0
      ? payload.systemPrompt.trim()
      : undefined;

  c.header("Cache-Control", "no-cache, no-transform");
  c.header("X-Accel-Buffering", "no");

  return streamSSE(c, async (stream) => {
    const abortController = new AbortController();
    stream.onAbort(() => {
      abortController.abort();
    });

    const startedAt = Date.now();
    let firstTokenAt: number | null = null;
    let accumulatedText = "";
    let accumulatedThinking = "";
    let usage: TokenUsage | null = null;
    let finishReason: string | undefined;

    const sendEvent = async (event: StreamEvent) => {
      await stream.writeSSE({ data: JSON.stringify(event) });
    };

    try {
      await sendEvent({
        type: "start",
        provider: payload.provider,
        model,
        startedAt,
      });

      await streamFromProvider(
        payload.provider,
        c.env,
        {
          model,
          messages,
          systemPrompt,
          temperature,
          maxTokens,
          reasoningEffort,
          signal: abortController.signal,
        },
        {
          onThinking: async (delta) => {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            accumulatedThinking += delta;
            await sendEvent({ type: "thinking", delta });
          },
          onText: async (delta) => {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            accumulatedText += delta;
            await sendEvent({ type: "text", delta });
          },
          onUsage: async (u) => {
            usage = u;
            await sendEvent({ type: "usage", usage: u });
          },
          onFinishReason: (reason) => {
            finishReason = reason;
          },
        },
      );

      // Estimate token counts as fallback if provider omitted usage
      if (!usage) {
        const promptChars =
          (systemPrompt ?? "") + messages.map((m) => m.content).join("\n");
        usage = {
          inputTokens: estimateTokenCount(promptChars),
          outputTokens: estimateTokenCount(accumulatedText + accumulatedThinking),
          estimated: true,
        };
      }

      const now = Date.now();
      await sendEvent({
        type: "done",
        ttftMs: firstTokenAt !== null ? firstTokenAt - startedAt : null,
        totalMs: now - startedAt,
        usage,
        finishReason,
      });
      await stream.writeSSE({ data: "[DONE]" });
    } catch (error) {
      if (abortController.signal.aborted) {
        return;
      }
      const message =
        error instanceof Error ? error.message : "Failed to stream response from provider";
      const status = error instanceof ProviderError ? error.status : 500;
      console.error(
        JSON.stringify({
          level: "error",
          message: "provider stream failed",
          provider: payload.provider,
          model,
          status,
          error: message,
        }),
      );
      await sendEvent({ type: "error", message, status });
      await stream.writeSSE({ data: "[DONE]" });
    }
  });
});

// =============================================================================
// AI JUDGE / SYNTHESIS ENDPOINT
// =============================================================================

app.post("/api/judge", requireAuth(), async (c) => {
  let payload: JudgeRequestPayload;
  try {
    payload = (await c.req.json()) as JudgeRequestPayload;
  } catch {
    return c.json({ error: "Invalid JSON request body" }, 400);
  }

  if (!VALID_PROVIDERS.has(payload.provider) || !payload.model?.trim()) {
    return c.json({ error: "Valid judge provider and model are required" }, 400);
  }

  if (!payload.prompt?.trim() || !Array.isArray(payload.candidates) || payload.candidates.length < 2) {
    return c.json({ error: "At least 2 candidate responses are required to judge" }, 400);
  }

  const candidateBlock = payload.candidates
    .map((cand, i) => {
      const perfBits: string[] = [];
      if (cand.ttftMs != null) perfBits.push(`TTFT: ${Math.round(cand.ttftMs)}ms`);
      if (cand.totalMs != null) perfBits.push(`Total: ${(cand.totalMs / 1000).toFixed(2)}s`);
      if (cand.tokensPerSec != null) perfBits.push(`Speed: ${cand.tokensPerSec.toFixed(1)} tok/s`);
      const perf = perfBits.length > 0 ? ` (${perfBits.join(", ")})` : "";
      return `### Candidate ${i + 1}: ${cand.label} [${cand.provider} / ${cand.model}]${perf}\n\n${cand.content}`;
    })
    .join("\n\n---\n\n");

  const judgeSystemPrompt =
    "You are an impartial, rigorous AI evaluation judge. Compare multiple LLM answers to the same user prompt. Be concrete, cite specific strengths, errors, or omissions, avoid fluff, and format cleanly in Markdown.";

  const judgeUserPrompt = [
    payload.systemPrompt ? `**Original System Prompt:**\n${payload.systemPrompt}\n` : "",
    `**Original User Prompt:**\n${payload.prompt}\n`,
    `## Candidate Responses\n\n${candidateBlock}\n`,
    `## Your Evaluation Task`,
    `1. **Winner**: Declare the overall best response (or tie if genuinely equal) in one bold sentence.`,
    `2. **Comparison Table**: Provide a compact Markdown table scoring each model (1–10) on Accuracy, Depth/Completeness, Clarity, and Speed/Efficiency.`,
    `3. **Key Differences**: Concise bullets highlighting where models agreed, diverged, or made mistakes.`,
    `4. **Best Use Case**: One line per model noting when you would pick it.`,
  ]
    .filter(Boolean)
    .join("\n\n");

  c.header("Cache-Control", "no-cache, no-transform");
  c.header("X-Accel-Buffering", "no");

  return streamSSE(c, async (stream) => {
    const abortController = new AbortController();
    stream.onAbort(() => abortController.abort());

    const startedAt = Date.now();
    let firstTokenAt: number | null = null;
    let usage: TokenUsage | null = null;

    const sendEvent = async (event: StreamEvent) => {
      await stream.writeSSE({ data: JSON.stringify(event) });
    };

    try {
      await sendEvent({
        type: "start",
        provider: payload.provider,
        model: payload.model,
        startedAt,
      });

      await streamFromProvider(
        payload.provider,
        c.env,
        {
          model: payload.model.trim(),
          messages: [{ role: "user", content: judgeUserPrompt }],
          systemPrompt: judgeSystemPrompt,
          temperature: 0.2,
          maxTokens: 2048,
          reasoningEffort: "off",
          signal: abortController.signal,
        },
        {
          onThinking: async (delta) => {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            await sendEvent({ type: "thinking", delta });
          },
          onText: async (delta) => {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            await sendEvent({ type: "text", delta });
          },
          onUsage: async (u) => {
            usage = u;
            await sendEvent({ type: "usage", usage: u });
          },
        },
      );

      await sendEvent({
        type: "done",
        ttftMs: firstTokenAt !== null ? firstTokenAt - startedAt : null,
        totalMs: Date.now() - startedAt,
        usage,
      });
      await stream.writeSSE({ data: "[DONE]" });
    } catch (error) {
      if (abortController.signal.aborted) return;
      const message = error instanceof Error ? error.message : "AI Judge request failed";
      const status = error instanceof ProviderError ? error.status : 500;
      await sendEvent({ type: "error", message, status });
      await stream.writeSSE({ data: "[DONE]" });
    }
  });
});

// =============================================================================
// D1 COMPARISON RUNS (History & Public Share Links /r/:id)
// =============================================================================

app.get("/api/runs", requireAuth(), async (c) => {
  const limitParam = Number(c.req.query("limit") ?? "30");
  const runs = await listRuns(c.env.DB, Number.isFinite(limitParam) ? limitParam : 30);
  return c.json({ runs });
});

app.post("/api/runs", requireAuth(), async (c) => {
  let payload: SaveRunPayload;
  try {
    payload = (await c.req.json()) as SaveRunPayload;
  } catch {
    return c.json({ error: "Invalid JSON payload" }, 400);
  }

  if (!payload.prompt?.trim() || !Array.isArray(payload.responses) || payload.responses.length === 0) {
    return c.json({ error: "Comparison prompt and at least one response are required" }, 400);
  }

  const run = await saveRun(c.env.DB, payload);
  const origin = new URL(c.req.url).origin;
  return c.json(
    {
      run,
      shareUrl: `${origin}/r/${run.id}`,
    },
    201,
  );
});

// Publicly readable by unguessable 96-bit ID so shared /r/:id permalinks work without API token
app.get("/api/runs/:id", async (c) => {
  const id = c.req.param("id");
  if (!/^[A-Za-z0-9_-]{8,32}$/.test(id)) {
    return c.json({ error: "Invalid run ID" }, 400);
  }
  const run = await getRunById(c.env.DB, id);
  if (!run) {
    return c.json({ error: "Comparison run not found" }, 404);
  }
  return c.json({ run });
});

app.delete("/api/runs/:id", requireAuth(), async (c) => {
  const id = c.req.param("id");
  if (!/^[A-Za-z0-9_-]{8,32}$/.test(id)) {
    return c.json({ error: "Invalid run ID" }, 400);
  }
  const deleted = await deleteRun(c.env.DB, id);
  if (!deleted) {
    return c.json({ error: "Comparison run not found" }, 404);
  }
  return c.json({ deleted: true, id });
});

export { app };

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<AppBindings>;
