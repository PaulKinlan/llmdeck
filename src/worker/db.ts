import type {
  ChatMessage,
  JudgeVerdict,
  ProviderId,
  ReasoningEffort,
  RunSummary,
  SavedColumnResponse,
  SavedRun,
  SaveRunPayload,
} from "../shared/types.js";

/**
 * Generates an unguessable 16-character URL-safe ID (~96 bits entropy)
 * using Web Crypto so public /r/:id share links cannot be enumerated.
 */
export function generateRunId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function saveRun(db: D1Database, payload: SaveRunPayload): Promise<SavedRun> {
  const id = generateRunId();
  const title =
    (payload.title?.trim() || payload.prompt.trim().replace(/\s+/g, " ").slice(0, 80)) ||
    "Untitled Comparison";
  const createdAt = new Date().toISOString();

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO runs (id, title, system_prompt, prompt, turns_json, judge_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        title,
        payload.systemPrompt ?? "",
        payload.prompt,
        JSON.stringify(payload.turns ?? [payload.prompt]),
        payload.judge ? JSON.stringify(payload.judge) : null,
        createdAt,
      ),
  ];

  for (const [idx, resp] of payload.responses.entries()) {
    statements.push(
      db
        .prepare(
          `INSERT INTO run_responses (
            run_id, column_index, provider, model, model_name,
            temperature, max_tokens, reasoning_effort,
            messages_json, content, reasoning,
            ttft_ms, total_ms, input_tokens, output_tokens,
            tokens_per_sec, estimated_cost_usd, status, error_message
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          resp.columnIndex ?? idx,
          resp.provider,
          resp.model,
          resp.modelName || resp.model,
          resp.temperature,
          resp.maxTokens,
          resp.reasoningEffort ?? null,
          JSON.stringify(resp.messages ?? []),
          resp.content ?? "",
          resp.reasoning ?? "",
          resp.ttftMs,
          resp.totalMs,
          resp.inputTokens,
          resp.outputTokens,
          resp.tokensPerSec,
          resp.estimatedCostUsd,
          resp.status ?? "complete",
          resp.errorMessage ?? null,
        ),
    );
  }

  await db.batch(statements);

  return {
    id,
    title,
    systemPrompt: payload.systemPrompt ?? "",
    prompt: payload.prompt,
    turns: payload.turns ?? [payload.prompt],
    judge: payload.judge ?? null,
    createdAt,
    responses: payload.responses,
  };
}

export async function getRunById(db: D1Database, id: string): Promise<SavedRun | null> {
  const runRow = await db
    .prepare(
      `SELECT id, title, system_prompt, prompt, turns_json, judge_json, created_at
       FROM runs WHERE id = ?`,
    )
    .bind(id)
    .first<Record<string, unknown>>();

  if (!runRow) return null;

  const responseRows = await db
    .prepare(
      `SELECT column_index, provider, model, model_name, temperature, max_tokens,
              reasoning_effort, messages_json, content, reasoning,
              ttft_ms, total_ms, input_tokens, output_tokens,
              tokens_per_sec, estimated_cost_usd, status, error_message
       FROM run_responses
       WHERE run_id = ?
       ORDER BY column_index ASC`,
    )
    .bind(id)
    .all<Record<string, unknown>>();

  const responses: SavedColumnResponse[] = (responseRows.results ?? []).map((row) => ({
    columnIndex: Number(row.column_index ?? 0),
    provider: String(row.provider) as ProviderId,
    model: String(row.model),
    modelName: String(row.model_name),
    temperature: Number(row.temperature ?? 0.7),
    maxTokens: Number(row.max_tokens ?? 4096),
    reasoningEffort: (row.reasoning_effort as ReasoningEffort | null) ?? null,
    messages: safeParseJson<ChatMessage[]>(String(row.messages_json ?? "[]"), []),
    content: String(row.content ?? ""),
    reasoning: String(row.reasoning ?? ""),
    ttftMs: row.ttft_ms === null ? null : Number(row.ttft_ms),
    totalMs: row.total_ms === null ? null : Number(row.total_ms),
    inputTokens: row.input_tokens === null ? null : Number(row.input_tokens),
    outputTokens: row.output_tokens === null ? null : Number(row.output_tokens),
    tokensPerSec: row.tokens_per_sec === null ? null : Number(row.tokens_per_sec),
    estimatedCostUsd: row.estimated_cost_usd === null ? null : Number(row.estimated_cost_usd),
    status: (String(row.status ?? "complete") as "complete" | "error" | "aborted"),
    errorMessage: row.error_message === null ? null : String(row.error_message),
  }));

  return {
    id: String(runRow.id),
    title: String(runRow.title),
    systemPrompt: String(runRow.system_prompt ?? ""),
    prompt: String(runRow.prompt ?? ""),
    turns: safeParseJson<string[]>(String(runRow.turns_json ?? "[]"), []),
    judge: safeParseJson<JudgeVerdict | null>(
      runRow.judge_json ? String(runRow.judge_json) : null,
      null,
    ),
    createdAt: String(runRow.created_at),
    responses,
  };
}

export async function listRuns(db: D1Database, limit = 30): Promise<RunSummary[]> {
  const safeLimit = Math.min(Math.max(1, limit), 100);
  const runsResult = await db
    .prepare(
      `SELECT id, title, prompt, judge_json, created_at
       FROM runs
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .bind(safeLimit)
    .all<Record<string, unknown>>();

  const rows = runsResult.results ?? [];
  if (rows.length === 0) return [];

  const placeholders = rows.map(() => "?").join(", ");
  const ids = rows.map((r) => String(r.id));
  const modelsResult = await db
    .prepare(
      `SELECT run_id, provider, model, model_name
       FROM run_responses
       WHERE run_id IN (${placeholders})
       ORDER BY column_index ASC`,
    )
    .bind(...ids)
    .all<Record<string, unknown>>();

  const modelsByRun = new Map<
    string,
    Array<{ provider: ProviderId; model: string; modelName: string }>
  >();
  for (const m of modelsResult.results ?? []) {
    const rid = String(m.run_id);
    const list = modelsByRun.get(rid) ?? [];
    list.push({
      provider: String(m.provider) as ProviderId,
      model: String(m.model),
      modelName: String(m.model_name),
    });
    modelsByRun.set(rid, list);
  }

  return rows.map((row) => {
    const rid = String(row.id);
    const models = modelsByRun.get(rid) ?? [];
    return {
      id: rid,
      title: String(row.title),
      prompt: String(row.prompt),
      createdAt: String(row.created_at),
      columnCount: models.length,
      models,
      hasJudge: Boolean(row.judge_json),
    };
  });
}

export async function deleteRun(db: D1Database, id: string): Promise<boolean> {
  await db.prepare("DELETE FROM run_responses WHERE run_id = ?").bind(id).run();
  const res = await db.prepare("DELETE FROM runs WHERE id = ?").bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}
