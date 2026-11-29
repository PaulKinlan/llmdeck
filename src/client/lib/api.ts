import type {
  JudgeRequestPayload,
  ModelsResponse,
  RunSummary,
  SavedRun,
  SaveRunPayload,
  StreamEvent,
  StreamRequestPayload,
} from "../../shared/types.js";

export interface AuthStatus {
  authRequired: boolean;
  authenticated: boolean;
}

export async function fetchAuthStatus(): Promise<AuthStatus> {
  const res = await fetch("/api/auth/status", { credentials: "same-origin" });
  if (!res.ok) {
    // Fail closed — never assume authenticated if status check fails
    return { authRequired: true, authenticated: false };
  }
  return (await res.json()) as AuthStatus;
}

export async function loginWithToken(token: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch("/api/auth/login", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });
  if (res.ok) return { ok: true };
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  return { ok: false, error: data.error || "Invalid access token." };
}

export async function logoutSession(): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
}

export async function fetchModels(probe = false): Promise<ModelsResponse> {
  const url = probe ? "/api/models?probe=1" : "/api/models";
  const res = await fetch(url, { credentials: "same-origin" });
  if (res.status === 401) {
    throw new Error("AUTH_REQUIRED");
  }
  if (!res.ok) {
    throw new Error(`Failed to fetch models (${res.status})`);
  }
  return (await res.json()) as ModelsResponse;
}

export async function consumeSSEPost(
  url: string,
  payload: StreamRequestPayload | JudgeRequestPayload,
  signal: AbortSignal,
  onEvent: (event: StreamEvent) => void,
): Promise<void> {
  const res = await fetch(url, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });

  if (res.status === 401) {
    throw new Error("AUTH_REQUIRED");
  }

  if (!res.ok) {
    const errText = await res.text();
    let msg = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(errText) as { error?: string };
      if (parsed.error) msg = parsed.error;
    } catch {
      if (errText) msg = errText;
    }
    throw new Error(msg);
  }

  if (!res.body) {
    throw new Error("Empty response stream");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const raw = line.slice(5).trim();
        if (!raw || raw === "[DONE]") continue;
        try {
          const event = JSON.parse(raw) as StreamEvent;
          onEvent(event);
        } catch {
          // Ignore malformed keepalive lines
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function saveComparisonRun(
  payload: SaveRunPayload,
): Promise<{ run: SavedRun; shareUrl: string }> {
  const res = await fetch("/api/runs", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (res.status === 401) throw new Error("AUTH_REQUIRED");
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `Failed to save comparison (${res.status})`);
  }
  return (await res.json()) as { run: SavedRun; shareUrl: string };
}

export async function listComparisonRuns(): Promise<RunSummary[]> {
  const res = await fetch("/api/runs", { credentials: "same-origin" });
  if (res.status === 401) throw new Error("AUTH_REQUIRED");
  if (!res.ok) throw new Error(`Failed to load history (${res.status})`);
  const data = (await res.json()) as { runs: RunSummary[] };
  return data.runs;
}

export async function fetchRunById(id: string): Promise<SavedRun> {
  const res = await fetch(`/api/runs/${encodeURIComponent(id)}`, { credentials: "same-origin" });
  if (!res.ok) {
    throw new Error(res.status === 404 ? "Shared comparison not found." : `HTTP ${res.status}`);
  }
  const data = (await res.json()) as { run: SavedRun };
  return data.run;
}

export async function deleteComparisonRun(id: string): Promise<void> {
  const res = await fetch(`/api/runs/${encodeURIComponent(id)}`, {
    method: "DELETE",
    credentials: "same-origin",
  });
  if (res.status === 401) throw new Error("AUTH_REQUIRED");
  if (!res.ok) throw new Error(`Failed to delete run (${res.status})`);
}
