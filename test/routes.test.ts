import { describe, expect, it } from "vitest";
import { app } from "../src/worker/index.js";

function createMockDb() {
  const runs = new Map<string, Record<string, unknown>>();
  const responses = new Map<string, Array<Record<string, unknown>>>();

  const prepare = (sql: string) => {
    let params: unknown[] = [];
    const stmt = {
      bind: (...args: unknown[]) => {
        params = args;
        return stmt;
      },
      first: async <T>() => {
        if (sql.includes("FROM runs WHERE id = ?")) {
          const row = runs.get(String(params[0]));
          return (row ?? null) as T | null;
        }
        return null;
      },
      all: async <T>() => {
        if (sql.includes("FROM run_responses") && sql.includes("WHERE run_id = ?")) {
          return { results: (responses.get(String(params[0])) ?? []) as T[] };
        }
        if (sql.includes("FROM runs") && sql.includes("ORDER BY created_at DESC")) {
          return { results: Array.from(runs.values()) as T[] };
        }
        if (sql.includes("FROM run_responses") && sql.includes("WHERE run_id IN")) {
          const all: Array<Record<string, unknown>> = [];
          for (const id of params) {
            const list = responses.get(String(id)) ?? [];
            all.push(...list);
          }
          return { results: all as T[] };
        }
        return { results: [] as T[] };
      },
      run: async () => {
        if (sql.startsWith("INSERT INTO runs")) {
          const [id, title, system_prompt, prompt, turns_json, judge_json, created_at] = params;
          runs.set(String(id), {
            id,
            title,
            system_prompt,
            prompt,
            turns_json,
            judge_json,
            created_at,
          });
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("INSERT INTO run_responses")) {
          const [
            run_id,
            column_index,
            provider,
            model,
            model_name,
            temperature,
            max_tokens,
            reasoning_effort,
            messages_json,
            content,
            reasoning,
            ttft_ms,
            total_ms,
            input_tokens,
            output_tokens,
            tokens_per_sec,
            estimated_cost_usd,
            status,
            error_message,
          ] = params;
          const rid = String(run_id);
          const list = responses.get(rid) ?? [];
          list.push({
            run_id,
            column_index,
            provider,
            model,
            model_name,
            temperature,
            max_tokens,
            reasoning_effort,
            messages_json,
            content,
            reasoning,
            ttft_ms,
            total_ms,
            input_tokens,
            output_tokens,
            tokens_per_sec,
            estimated_cost_usd,
            status,
            error_message,
          });
          responses.set(rid, list);
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("DELETE FROM run_responses")) {
          responses.delete(String(params[0]));
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("DELETE FROM runs")) {
          const existed = runs.delete(String(params[0]));
          return { meta: { changes: existed ? 1 : 0 } };
        }
        return { meta: { changes: 0 } };
      },
    };
    return stmt;
  };

  return {
    prepare,
    batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
      const results = [];
      for (const s of stmts) results.push(await s.run());
      return results;
    },
  } as unknown as D1Database;
}

describe("API routes", () => {
  it("serves health and catalog endpoints", async () => {
    const env = { DB: createMockDb() } as unknown as Parameters<typeof app.fetch>[1];

    const health = await app.fetch(new Request("http://localhost/api/health"), env);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, service: "llmdeck" });

    const models = await app.fetch(new Request("http://localhost/api/models"), env);
    expect(models.status).toBe(200);
    const data = (await models.json()) as { providers: Record<string, unknown>; defaultColumns: unknown[] };
    expect(Object.keys(data.providers)).toEqual(["openai", "anthropic", "google", "workers-ai"]);
    expect(data.defaultColumns.length).toBeGreaterThanOrEqual(4);
  });

  it("saves runs with auth, serves /api/runs/:id publicly, and deletes with auth", async () => {
    const env = {
      API_TOKEN: "tok-123",
      DB: createMockDb(),
    } as unknown as Parameters<typeof app.fetch>[1];

    const saveRes = await app.fetch(
      new Request("https://llmdeck.example/api/runs", {
        method: "POST",
        headers: {
          Authorization: "Bearer tok-123",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          systemPrompt: "Be concise",
          prompt: "Explain D1",
          turns: ["Explain D1"],
          judge: null,
          responses: [
            {
              columnIndex: 0,
              provider: "workers-ai",
              model: "@cf/zai-org/glm-5.3",
              modelName: "GLM 5.3",
              temperature: 0.7,
              maxTokens: 1024,
              reasoningEffort: "off",
              messages: [
                { role: "user", content: "Explain D1" },
                { role: "assistant", content: "Cloudflare D1 is serverless SQLite." },
              ],
              content: "Cloudflare D1 is serverless SQLite.",
              reasoning: "",
              ttftMs: 120,
              totalMs: 450,
              inputTokens: 10,
              outputTokens: 8,
              tokensPerSec: 24.2,
              estimatedCostUsd: 0,
              status: "complete",
            },
          ],
        }),
      }),
      env,
    );

    expect(saveRes.status).toBe(201);
    const saved = (await saveRes.json()) as { run: { id: string }; shareUrl: string };
    expect(saved.shareUrl).toBe(`https://llmdeck.example/r/${saved.run.id}`);

    // Public read without auth header
    const publicGet = await app.fetch(
      new Request(`https://llmdeck.example/api/runs/${saved.run.id}`),
      env,
    );
    expect(publicGet.status).toBe(200);
    const publicBody = (await publicGet.json()) as { run: { prompt: string; responses: unknown[] } };
    expect(publicBody.run.prompt).toBe("Explain D1");
    expect(publicBody.run.responses).toHaveLength(1);

    // List requires auth
    const listNoAuth = await app.fetch(new Request("https://llmdeck.example/api/runs"), env);
    expect(listNoAuth.status).toBe(401);

    const listAuthed = await app.fetch(
      new Request("https://llmdeck.example/api/runs", {
        headers: { Authorization: "Bearer tok-123" },
      }),
      env,
    );
    expect(listAuthed.status).toBe(200);
    const listData = (await listAuthed.json()) as { runs: Array<{ id: string }> };
    expect(listData.runs.map((r) => r.id)).toContain(saved.run.id);

    // Delete requires auth
    const delRes = await app.fetch(
      new Request(`https://llmdeck.example/api/runs/${saved.run.id}`, {
        method: "DELETE",
        headers: { Authorization: "Bearer tok-123" },
      }),
      env,
    );
    expect(delRes.status).toBe(200);
  });

  it("streams SSE events from Workers AI binding including <think> parsing", async () => {
    const encoder = new TextEncoder();
    const mockStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode('data: {"response":"<think>plan</think>Hello!"}\n\n'),
        );
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });

    const env = {
      API_TOKEN: "tok-123",
      AI: {
        run: async () => mockStream,
      },
    } as unknown as Parameters<typeof app.fetch>[1];

    const res = await app.fetch(
      new Request("https://llmdeck.example/api/stream", {
        method: "POST",
        headers: {
          Authorization: "Bearer tok-123",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          provider: "workers-ai",
          model: "@cf/zai-org/glm-5.3",
          prompt: "Say hello",
        }),
      }),
      env,
    );

    expect(res.status).toBe(200);
    const bodyText = await res.text();
    expect(bodyText).toContain('"type":"start"');
    expect(bodyText).toContain('"type":"thinking","delta":"plan"');
    expect(bodyText).toContain('"type":"text","delta":"Hello!"');
    expect(bodyText).toContain('"type":"done"');
    expect(bodyText).toContain("[DONE]");
  });
});
