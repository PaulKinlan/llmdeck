import "./styles/main.css";
import { estimateCostUsd, formatCostUsd, formatDuration } from "../shared/cost.js";
import { CURATED_MODELS, PRESET_PROMPTS, PROVIDER_META, PROVIDER_ORDER } from "../shared/models.js";
import type {
  ChatMessage,
  JudgeVerdict,
  ModelsResponse,
  ProviderId,
  ReasoningEffort,
  RunSummary,
  SavedColumnResponse,
  SavedRun,
  SaveRunPayload,
  StreamEvent,
  TokenUsage,
  TurnMetrics,
} from "../shared/types.js";
import {
  consumeSSEPost,
  deleteComparisonRun,
  fetchAuthStatus,
  fetchModels,
  fetchRunById,
  listComparisonRuns,
  loginWithToken,
  logoutSession,
  saveComparisonRun,
} from "./lib/api.js";
import { buildComparisonMarkdown, downloadJsonFile, type ExportSnapshot } from "./lib/export.js";
import { getProviderIcon, ICONS } from "./lib/icons.js";
import { bindCodeCopyDelegation, renderSafeMarkdown } from "./lib/markdown.js";

type ColumnStatus = "idle" | "connecting" | "thinking" | "streaming" | "complete" | "error" | "aborted";

interface ColumnState {
  id: string;
  provider: ProviderId;
  model: string;
  customModel: boolean;
  temperature: number;
  maxTokens: number;
  reasoningEffort: ReasoningEffort;
  showParams: boolean;
  messages: ChatMessage[];
  status: ColumnStatus;
  errorMessage: string | null;
  activeUserPrompt: string | null;
  activeText: string;
  activeThinking: string;
  activeStartedAt: number | null;
  activeFirstTokenAt: number | null;
  activeMetrics: TurnMetrics | null;
  abortController: AbortController | null;
  renderScheduled: boolean;
}

interface AppState {
  authRequired: boolean;
  authenticated: boolean;
  readOnlyRun: SavedRun | null;
  modelsData: ModelsResponse | null;
  liveModels: Partial<Record<ProviderId, string[]>>;
  columns: ColumnState[];
  systemPrompt: string;
  turns: string[];
  judge: JudgeVerdict | null;
  judgeAbortController: AbortController | null;
  lastSavedRun: { run: SavedRun; shareUrl: string } | null;
  expandedColumnId: string | null;
  activeMobileColId: string | null;
}

const state: AppState = {
  authRequired: false,
  authenticated: false,
  readOnlyRun: null,
  modelsData: null,
  liveModels: {},
  columns: [],
  systemPrompt: "",
  turns: [],
  judge: null,
  judgeAbortController: null,
  lastSavedRun: null,
  expandedColumnId: null,
  activeMobileColId: null,
};

let nextColSeq = 1;
const cardRefs = new Map<string, HTMLElement>();

// =============================================================================
// DOM HELPERS
// =============================================================================

function byId<T = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element #${id}`);
  return el as unknown as T;
}

function announce(text: string): void {
  const el = document.getElementById("sr-status");
  if (!el) return;
  el.textContent = "";
  requestAnimationFrame(() => {
    el.textContent = text;
  });
}

function showToast(message: string, durationMs = 2800): void {
  const container = byId<HTMLDivElement>("toast-container");
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, durationMs);
}

function escapeAttr(val: string): string {
  return val
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function getEffectiveTheme(): "light" | "dark" {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === "light" || explicit === "dark") return explicit;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function applyTheme(theme: "light" | "dark"): void {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.setAttribute("content", theme);
  localStorage.setItem("llmdeck-color-scheme", theme);
  updateThemeButton();
}

function updateThemeButton(): void {
  const btn = byId<HTMLButtonElement>("btn-theme-toggle");
  const current = getEffectiveTheme();
  btn.innerHTML = current === "dark" ? ICONS.sun : ICONS.moon;
  const nextLabel = current === "dark" ? "Switch to light theme" : "Switch to dark theme";
  btn.setAttribute("aria-label", nextLabel);
  btn.title = nextLabel;
}

function openDialog(id: string): void {
  const dlg = byId<HTMLDialogElement>(id);
  if (!dlg.open) dlg.showModal();
}

function closeDialog(id: string): void {
  const dlg = byId<HTMLDialogElement>(id);
  if (dlg.open) dlg.close();
}

function getModelDisplayName(provider: ProviderId, modelId: string): string {
  const list = state.modelsData?.providers[provider]?.models ?? CURATED_MODELS[provider] ?? [];
  return list.find((m) => m.id === modelId)?.name ?? modelId;
}

function getProviderModelOptions(provider: ProviderId): {
  curated: Array<{ id: string; name: string; badge?: string }>;
  liveOnly: string[];
} {
  const curated = (state.modelsData?.providers[provider]?.models ?? CURATED_MODELS[provider] ?? []).map((m) => ({
    id: m.id,
    name: m.name,
    badge: m.badge,
  }));
  const curatedIds = new Set(curated.map((m) => m.id));
  const live = state.liveModels[provider] ?? [];
  const liveOnly = live.filter((id) => !curatedIds.has(id));
  return { curated, liveOnly };
}

function isAnyStreaming(): boolean {
  return state.columns.some(
    (c) => c.status === "connecting" || c.status === "thinking" || c.status === "streaming",
  );
}

function computeTokensPerSec(outputTokens: number | null, ttftMs: number | null, totalMs: number): number | null {
  if (!outputTokens || outputTokens <= 0 || totalMs <= 0) return null;
  const genMs = ttftMs !== null && totalMs > ttftMs + 50 ? totalMs - ttftMs : totalMs;
  if (genMs <= 0) return null;
  return Number((outputTokens / (genMs / 1000)).toFixed(1));
}

function getLatestTurnStats(col: ColumnState): {
  content: string;
  reasoning: string;
  metrics: TurnMetrics | null;
  error: string | null;
} {
  if (col.activeUserPrompt !== null) {
    return {
      content: col.activeText,
      reasoning: col.activeThinking,
      metrics: col.activeMetrics,
      error: col.errorMessage,
    };
  }
  const last = col.messages[col.messages.length - 1];
  if (last && last.role === "assistant") {
    return {
      content: last.content,
      reasoning: last.reasoning ?? "",
      metrics: last.metrics ?? null,
      error: last.error ?? col.errorMessage,
    };
  }
  return { content: "", reasoning: "", metrics: null, error: col.errorMessage };
}

function findFastestColumnId(): string | null {
  const completed = state.columns
    .map((c) => ({ id: c.id, status: c.status, totalMs: getLatestTurnStats(c).metrics?.totalMs ?? null }))
    .filter((x): x is { id: string; status: ColumnStatus; totalMs: number } => x.status === "complete" && x.totalMs !== null);
  if (completed.length < 2) return null;
  completed.sort((a, b) => a.totalMs - b.totalMs);
  return completed[0].id;
}

// =============================================================================
// COLUMN CREATION & RENDERING
// =============================================================================

function createColumnState(opts: {
  provider: ProviderId;
  model: string;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: ReasoningEffort;
  messages?: ChatMessage[];
  status?: ColumnStatus;
  errorMessage?: string | null;
}): ColumnState {
  const { curated, liveOnly } = getProviderModelOptions(opts.provider);
  const known =
    curated.some((m) => m.id === opts.model) || liveOnly.includes(opts.model);
  return {
    id: `col-${nextColSeq++}`,
    provider: opts.provider,
    model: opts.model,
    customModel: !known,
    temperature: opts.temperature ?? 0.7,
    maxTokens: opts.maxTokens ?? 4096,
    reasoningEffort: opts.reasoningEffort ?? "off",
    showParams: false,
    messages: opts.messages ?? [],
    status: opts.status ?? "idle",
    errorMessage: opts.errorMessage ?? null,
    activeUserPrompt: null,
    activeText: "",
    activeThinking: "",
    activeStartedAt: null,
    activeFirstTokenAt: null,
    activeMetrics: null,
    abortController: null,
    renderScheduled: false,
  };
}

function buildColumnElement(col: ColumnState): HTMLElement {
  const isReadOnly = state.readOnlyRun !== null;
  const card = document.createElement("article");
  card.className = "model-card";
  card.dataset.colId = col.id;
  card.dataset.provider = col.provider;

  card.innerHTML = `
    <div class="card-accent-bar"></div>
    <header class="card-header">
      <div class="card-title-row">
        <div class="card-identity">
          <span class="provider-badge" data-role="provider-badge"></span>
          <div class="card-names">
            <div class="card-model-name" data-role="model-title"></div>
            <div class="card-provider-name">
              <span data-role="provider-label"></span>
              <span class="badge badge-fastest hidden" data-role="fastest-badge">Fastest</span>
            </div>
          </div>
        </div>
        <div class="card-actions">
          <button type="button" class="icon-btn stop-btn hidden" data-action="stop" title="Stop generation" aria-label="Stop generation">${ICONS.stop}</button>
          <button type="button" class="icon-btn ${isReadOnly ? "hidden" : ""}" data-action="regenerate" title="Regenerate response" aria-label="Regenerate response">${ICONS.regenerate}</button>
          <button type="button" class="icon-btn" data-action="copy" title="Copy latest response" aria-label="Copy latest response">${ICONS.copy}</button>
          <button type="button" class="icon-btn" data-action="expand" title="Expand full response" aria-label="Expand full response">${ICONS.expand}</button>
          <button type="button" class="icon-btn ${isReadOnly ? "hidden" : ""}" data-action="duplicate" title="Duplicate column" aria-label="Duplicate column">${ICONS.duplicate}</button>
          <button type="button" class="icon-btn danger ${isReadOnly ? "hidden" : ""}" data-action="remove" title="Remove column" aria-label="Remove column">${ICONS.close}</button>
        </div>
      </div>
      ${isReadOnly ? "" : buildConfigMarkup(col)}
    </header>
    <div class="card-body" data-role="body"></div>
    <footer class="card-footer">
      <div class="footer-status-row">
        <div class="status-group">
          <span class="status-dot" data-role="status-dot" data-state="idle"></span>
          <span data-role="status-text">Ready</span>
        </div>
        <span class="muted-text" data-role="turn-label"></span>
      </div>
      <div class="metrics-strip" data-role="metrics"></div>
    </footer>
  `;

  bindColumnEvents(card, col);
  cardRefs.set(col.id, card);
  updateColumnHeader(col);
  updateColumnBody(col);
  updateColumnFooter(col);
  return card;
}

function buildConfigMarkup(col: ColumnState): string {
  const effortOptions: Array<{ value: ReasoningEffort; label: string }> = [
    { value: "off", label: "Off" },
    { value: "low", label: "Low" },
    { value: "medium", label: "Medium" },
    { value: "high", label: "High" },
  ];
  return `
    <div class="card-config">
      <div class="config-row-2">
        <div class="field-group">
          <label class="field-label" for="prov-${col.id}">Provider</label>
          <select id="prov-${col.id}" class="select-input" data-role="provider-select">
            ${PROVIDER_ORDER.map((pid) => {
              const meta = PROVIDER_META[pid];
              const configured = state.modelsData?.providers[pid]?.configured;
              const suffix = configured === false ? " (no key)" : "";
              return `<option value="${pid}" ${pid === col.provider ? "selected" : ""}>${escapeAttr(meta.shortName + suffix)}</option>`;
            }).join("")}
          </select>
        </div>
        <div class="field-group">
          <label class="field-label" for="mod-${col.id}">Model</label>
          <select id="mod-${col.id}" class="select-input" data-role="model-select"></select>
        </div>
      </div>
      <div class="custom-model-row ${col.customModel ? "" : "hidden"}" data-role="custom-row">
        <label class="sr-only" for="custom-${col.id}">Custom model ID</label>
        <input
          id="custom-${col.id}"
          type="text"
          class="text-input mono"
          data-role="custom-model-input"
          placeholder="Enter exact provider model ID..."
          value="${escapeAttr(col.model)}"
        />
      </div>
      <button type="button" class="params-toggle-btn" data-action="toggle-params" aria-expanded="${String(col.showParams)}">
        ${col.showParams ? "▾ Hide parameters" : `▸ Parameters (temp ${col.temperature.toFixed(1)}, max ${col.maxTokens}${col.reasoningEffort !== "off" ? `, reasoning ${col.reasoningEffort}` : ""})`}
      </button>
      <div class="config-row-3 ${col.showParams ? "" : "hidden"}" data-role="params-row">
        <div class="field-group">
          <div class="slider-header">
            <label class="field-label" for="temp-${col.id}">Temp</label>
            <span class="slider-value" data-role="temp-value">${col.temperature.toFixed(1)}</span>
          </div>
          <input id="temp-${col.id}" type="range" class="range-input" min="0" max="2" step="0.1" value="${col.temperature}" data-role="temp-input" />
        </div>
        <div class="field-group">
          <label class="field-label" for="max-${col.id}">Max Tokens</label>
          <input id="max-${col.id}" type="number" class="text-input mono" min="16" max="32768" step="256" value="${col.maxTokens}" data-role="max-tokens-input" />
        </div>
        <div class="field-group">
          <label class="field-label" for="reason-${col.id}">Reasoning</label>
          <select id="reason-${col.id}" class="select-input" data-role="reasoning-select">
            ${effortOptions
              .map((o) => `<option value="${o.value}" ${o.value === col.reasoningEffort ? "selected" : ""}>${o.label}</option>`)
              .join("")}
          </select>
        </div>
      </div>
    </div>
  `;
}

function populateModelSelect(card: HTMLElement, col: ColumnState): void {
  const select = card.querySelector('[data-role="model-select"]') as HTMLSelectElement | null;
  if (!select) return;
  const { curated, liveOnly } = getProviderModelOptions(col.provider);
  const parts: string[] = [];
  parts.push(
    `<optgroup label="Curated Models">${curated
      .map(
        (m) =>
          `<option value="${escapeAttr(m.id)}" ${!col.customModel && m.id === col.model ? "selected" : ""}>${escapeAttr(m.name)}${m.badge ? ` (${escapeAttr(m.badge)})` : ""}</option>`,
      )
      .join("")}</optgroup>`,
  );
  if (liveOnly.length > 0) {
    parts.push(
      `<optgroup label="Live Probed Models">${liveOnly
        .map(
          (id) =>
            `<option value="${escapeAttr(id)}" ${!col.customModel && id === col.model ? "selected" : ""}>${escapeAttr(id)}</option>`,
        )
        .join("")}</optgroup>`,
    );
  }
  parts.push(`<option value="__custom__" ${col.customModel ? "selected" : ""}>Custom model ID...</option>`);
  select.innerHTML = parts.join("");
}

function bindColumnEvents(card: HTMLElement, col: ColumnState): void {
  populateModelSelect(card, col);

  card.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    const btn = target?.closest<HTMLElement>("[data-action]");
    if (!btn) return;
    const action = btn.dataset.action;

    switch (action) {
      case "stop":
        col.abortController?.abort();
        break;
      case "regenerate":
        void regenerateColumn(col.id);
        break;
      case "copy":
        void copyColumnResponse(col);
        break;
      case "expand":
        openExpandDialog(col);
        break;
      case "duplicate":
        duplicateColumn(col);
        break;
      case "remove":
        removeColumn(col.id);
        break;
      case "toggle-params": {
        col.showParams = !col.showParams;
        const paramsRow = card.querySelector<HTMLElement>('[data-role="params-row"]');
        paramsRow?.classList.toggle("hidden", !col.showParams);
        btn.setAttribute("aria-expanded", String(col.showParams));
        btn.textContent = col.showParams
          ? "▾ Hide parameters"
          : `▸ Parameters (temp ${col.temperature.toFixed(1)}, max ${col.maxTokens}${col.reasoningEffort !== "off" ? `, reasoning ${col.reasoningEffort}` : ""})`;
        break;
      }
    }
  });

  const provSelect = card.querySelector('[data-role="provider-select"]') as HTMLSelectElement | null;
  provSelect?.addEventListener("change", () => {
    col.provider = provSelect.value as ProviderId;
    const defaults = getProviderModelOptions(col.provider).curated;
    col.model = defaults[0]?.id ?? "";
    col.customModel = false;
    card.dataset.provider = col.provider;
    populateModelSelect(card, col);
    const customRow = card.querySelector<HTMLElement>('[data-role="custom-row"]');
    const customInput = card.querySelector<HTMLInputElement>('[data-role="custom-model-input"]');
    customRow?.classList.add("hidden");
    if (customInput) customInput.value = col.model;
    updateColumnHeader(col);
    renderMobileTabs();
  });

  const modelSelect = card.querySelector('[data-role="model-select"]') as HTMLSelectElement | null;
  modelSelect?.addEventListener("change", () => {
    const customRow = card.querySelector<HTMLElement>('[data-role="custom-row"]');
    const customInput = card.querySelector<HTMLInputElement>('[data-role="custom-model-input"]');
    if (modelSelect.value === "__custom__") {
      col.customModel = true;
      customRow?.classList.remove("hidden");
      customInput?.focus();
    } else {
      col.customModel = false;
      col.model = modelSelect.value;
      customRow?.classList.add("hidden");
      if (customInput) customInput.value = col.model;
    }
    updateColumnHeader(col);
    renderMobileTabs();
  });

  const customInput = card.querySelector<HTMLInputElement>('[data-role="custom-model-input"]');
  customInput?.addEventListener("input", () => {
    col.model = customInput.value.trim();
    updateColumnHeader(col);
    renderMobileTabs();
  });

  const tempInput = card.querySelector<HTMLInputElement>('[data-role="temp-input"]');
  const tempVal = card.querySelector<HTMLElement>('[data-role="temp-value"]');
  tempInput?.addEventListener("input", () => {
    col.temperature = Number(tempInput.value);
    if (tempVal) tempVal.textContent = col.temperature.toFixed(1);
  });

  const maxInput = card.querySelector<HTMLInputElement>('[data-role="max-tokens-input"]');
  maxInput?.addEventListener("change", () => {
    const parsed = Math.round(Number(maxInput.value));
    col.maxTokens = Number.isFinite(parsed) ? Math.min(32768, Math.max(16, parsed)) : 4096;
    maxInput.value = String(col.maxTokens);
  });

  const reasonSelect = card.querySelector('[data-role="reasoning-select"]') as HTMLSelectElement | null;
  reasonSelect?.addEventListener("change", () => {
    col.reasoningEffort = reasonSelect.value as ReasoningEffort;
  });
}

function updateColumnHeader(col: ColumnState): void {
  const card = cardRefs.get(col.id);
  if (!card) return;
  const badge = card.querySelector<HTMLElement>('[data-role="provider-badge"]');
  if (badge) badge.innerHTML = getProviderIcon(col.provider);

  const titleEl = card.querySelector<HTMLElement>('[data-role="model-title"]');
  if (titleEl) {
    titleEl.textContent = col.customModel
      ? col.model || "Custom Model"
      : getModelDisplayName(col.provider, col.model);
  }

  const provLabel = card.querySelector<HTMLElement>('[data-role="provider-label"]');
  if (provLabel) provLabel.textContent = PROVIDER_META[col.provider].name;

  const isStreaming =
    col.status === "connecting" || col.status === "thinking" || col.status === "streaming";
  const stopBtn = card.querySelector<HTMLButtonElement>('[data-action="stop"]');
  const regenBtn = card.querySelector<HTMLButtonElement>('[data-action="regenerate"]');
  const removeBtn = card.querySelector<HTMLButtonElement>('[data-action="remove"]');
  const copyBtn = card.querySelector<HTMLButtonElement>('[data-action="copy"]');
  const expandBtn = card.querySelector<HTMLButtonElement>('[data-action="expand"]');

  stopBtn?.classList.toggle("hidden", !isStreaming);
  if (regenBtn && !state.readOnlyRun) {
    regenBtn.disabled = isStreaming || (col.messages.length === 0 && col.activeUserPrompt === null);
  }
  if (removeBtn && !state.readOnlyRun) {
    removeBtn.disabled = state.columns.length <= 1 || isStreaming;
  }
  const hasContent = Boolean(getLatestTurnStats(col).content || getLatestTurnStats(col).reasoning);
  if (copyBtn) copyBtn.disabled = !hasContent;
  if (expandBtn) expandBtn.disabled = !hasContent;

  const fastestId = findFastestColumnId();
  for (const c of state.columns) {
    const cCard = cardRefs.get(c.id);
    const fastBadge = cCard?.querySelector<HTMLElement>('[data-role="fastest-badge"]');
    fastBadge?.classList.toggle("hidden", fastestId !== c.id);
  }
}

function renderTurnAssistantMarkup(opts: {
  reasoning: string;
  content: string;
  error?: string | null;
  isStreaming: boolean;
  isConnecting: boolean;
  isThinking: boolean;
}): string {
  const parts: string[] = [];

  if (opts.reasoning) {
    const label = opts.isThinking ? "Reasoning (live)..." : "Reasoning Trace";
    parts.push(
      `<details class="thinking-block"${opts.isThinking ? " open" : ""}><summary>${label}</summary><div class="thinking-content">${escapeAttr(opts.reasoning)}</div></details>`,
    );
  }

  if (opts.isConnecting && !opts.content && !opts.reasoning) {
    parts.push(
      `<div class="connecting-indicator"><span class="pulse-dots"><span></span><span></span><span></span></span><span>Connecting...</span></div>`,
    );
  } else if (opts.content) {
    const html = renderSafeMarkdown(opts.content);
    parts.push(`<div class="prose${opts.isStreaming ? " streaming-cursor" : ""}">${html}</div>`);
  }

  if (opts.error) {
    parts.push(`<div class="error-box"><strong>Error</strong>${escapeAttr(opts.error)}</div>`);
  }

  return parts.join("");
}

function updateColumnBody(col: ColumnState): void {
  const card = cardRefs.get(col.id);
  if (!card) return;
  const body = card.querySelector<HTMLElement>('[data-role="body"]');
  if (!body) return;

  const wasNearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 64;

  // Empty state
  if (col.messages.length === 0 && col.activeUserPrompt === null) {
    body.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">${ICONS.chat}</div>
        <p>${escapeAttr(getModelDisplayName(col.provider, col.model))}</p>
        <small>Send a prompt below to compare responses side-by-side.</small>
      </div>
    `;
    return;
  }

  // Build completed turns from messages array
  const blocks: Array<{ user: string; assistant?: ChatMessage }> = [];
  for (let i = 0; i < col.messages.length; i++) {
    const msg = col.messages[i];
    if (msg.role === "user") {
      const next = col.messages[i + 1];
      if (next && next.role === "assistant") {
        blocks.push({ user: msg.content, assistant: next });
        i++;
      } else {
        blocks.push({ user: msg.content });
      }
    }
  }

  const isStreamingActive =
    col.status === "connecting" || col.status === "thinking" || col.status === "streaming";

  // Check if we can incrementally update just the active turn element to preserve <details> open state
  const existingActive = body.querySelector<HTMLElement>('[data-active-turn="1"]');
  const expectedCompletedCount = blocks.length;
  const existingCompletedCount = body.querySelectorAll('[data-completed-turn="1"]').length;

  if (
    col.activeUserPrompt !== null &&
    existingActive &&
    existingCompletedCount === expectedCompletedCount
  ) {
    const assistantWrap = existingActive.querySelector<HTMLElement>('[data-role="active-assistant"]');
    if (assistantWrap) {
      updateActiveAssistantInPlace(assistantWrap, col, isStreamingActive);
      if (wasNearBottom) body.scrollTop = body.scrollHeight;
      return;
    }
  }

  const htmlParts: string[] = [];
  for (const b of blocks) {
    const a = b.assistant;
    htmlParts.push(`
      <div class="turn-block" data-completed-turn="1">
        <div class="turn-user-pill">${escapeAttr(b.user)}</div>
        ${
          a
            ? renderTurnAssistantMarkup({
                reasoning: a.reasoning ?? "",
                content: a.content,
                error: a.error,
                isStreaming: false,
                isConnecting: false,
                isThinking: false,
              })
            : ""
        }
      </div>
    `);
  }

  if (col.activeUserPrompt !== null) {
    htmlParts.push(`
      <div class="turn-block" data-active-turn="1">
        <div class="turn-user-pill">${escapeAttr(col.activeUserPrompt)}</div>
        <div class="turn-block" data-role="active-assistant">
          ${renderTurnAssistantMarkup({
            reasoning: col.activeThinking,
            content: col.activeText,
            error: col.errorMessage,
            isStreaming: col.status === "streaming",
            isConnecting: col.status === "connecting",
            isThinking: col.status === "thinking",
          })}
        </div>
      </div>
    `);
  }

  body.innerHTML = htmlParts.join("");
  if (wasNearBottom || isStreamingActive) {
    body.scrollTop = body.scrollHeight;
  }
}

function updateActiveAssistantInPlace(
  wrap: HTMLElement,
  col: ColumnState,
  isStreamingActive: boolean,
): void {
  // Preserve <details> element if already rendered so user toggle state isn't reset mid-stream
  if (col.activeThinking) {
    let details = wrap.querySelector<HTMLDetailsElement>("details.thinking-block");
    if (!details) {
      details = document.createElement("details");
      details.className = "thinking-block";
      details.open = col.status === "thinking";
      details.innerHTML = `<summary></summary><div class="thinking-content"></div>`;
      wrap.insertBefore(details, wrap.firstChild);
    }
    const summary = details.querySelector("summary");
    const contentEl = details.querySelector<HTMLElement>(".thinking-content");
    if (summary) summary.textContent = col.status === "thinking" ? "Reasoning (live)..." : "Reasoning Trace";
    if (contentEl) {
      contentEl.textContent = col.activeThinking;
      contentEl.scrollTop = contentEl.scrollHeight;
    }
  }

  const connectingEl = wrap.querySelector(".connecting-indicator");
  if (col.status === "connecting" && !col.activeText && !col.activeThinking) {
    if (!connectingEl) {
      const div = document.createElement("div");
      div.className = "connecting-indicator";
      div.innerHTML = `<span class="pulse-dots"><span></span><span></span><span></span></span><span>Connecting...</span>`;
      wrap.appendChild(div);
    }
  } else {
    connectingEl?.remove();
  }

  if (col.activeText) {
    let prose = wrap.querySelector<HTMLElement>(".prose");
    if (!prose) {
      prose = document.createElement("div");
      prose.className = "prose";
      wrap.appendChild(prose);
    }
    prose.classList.toggle("streaming-cursor", isStreamingActive && col.status === "streaming");
    prose.innerHTML = renderSafeMarkdown(col.activeText);
  }

  if (col.errorMessage) {
    let errEl = wrap.querySelector<HTMLElement>(".error-box");
    if (!errEl) {
      errEl = document.createElement("div");
      errEl.className = "error-box";
      wrap.appendChild(errEl);
    }
    errEl.innerHTML = `<strong>Error</strong>${escapeAttr(col.errorMessage)}`;
  }
}

function scheduleStreamRender(col: ColumnState): void {
  if (col.renderScheduled) return;
  col.renderScheduled = true;
  requestAnimationFrame(() => {
    col.renderScheduled = false;
    updateColumnBody(col);
    updateColumnFooter(col);
  });
}

function updateColumnFooter(col: ColumnState): void {
  const card = cardRefs.get(col.id);
  if (!card) return;

  const dot = card.querySelector<HTMLElement>('[data-role="status-dot"]');
  const statusText = card.querySelector<HTMLElement>('[data-role="status-text"]');
  const turnLabel = card.querySelector<HTMLElement>('[data-role="turn-label"]');
  const metricsEl = card.querySelector<HTMLElement>('[data-role="metrics"]');

  if (dot) dot.dataset.state = col.status;

  const labels: Record<ColumnStatus, string> = {
    idle: "Ready",
    connecting: "Connecting...",
    thinking: "Thinking...",
    streaming: "Streaming...",
    complete: "Complete",
    error: "Error",
    aborted: "Aborted",
  };
  if (statusText) statusText.textContent = labels[col.status];

  const turnCount = Math.ceil(col.messages.length / 2) + (col.activeUserPrompt ? 1 : 0);
  if (turnLabel) {
    turnLabel.textContent = turnCount > 1 ? `Turn ${turnCount}` : "";
  }

  if (!metricsEl) return;
  const stats = getLatestTurnStats(col);
  const m = stats.metrics;

  if (!m) {
    if (col.activeStartedAt && (col.status === "thinking" || col.status === "streaming")) {
      const ttft =
        col.activeFirstTokenAt !== null
          ? formatDuration(col.activeFirstTokenAt - col.activeStartedAt)
          : "—";
      metricsEl.innerHTML = `<span class="metric-item"><strong>TTFT</strong> ${ttft}</span>`;
    } else {
      metricsEl.innerHTML = "";
    }
    return;
  }

  const items: string[] = [];
  if (m.ttftMs !== null) {
    items.push(`<span class="metric-item"><strong>TTFT</strong> ${formatDuration(m.ttftMs)}</span>`);
  }
  items.push(`<span class="metric-item"><strong>Total</strong> ${formatDuration(m.totalMs)}</span>`);
  if (m.tokensPerSec !== null) {
    items.push(`<span class="metric-item"><strong>Speed</strong> ${m.tokensPerSec.toFixed(1)} tok/s</span>`);
  }
  if (m.inputTokens !== null || m.outputTokens !== null) {
    const prefix = m.usageEstimated ? "~" : "";
    items.push(
      `<span class="metric-item"><strong>Tokens</strong> ${prefix}${m.inputTokens ?? 0}/${m.outputTokens ?? 0}</span>`,
    );
  }
  const costText = formatCostUsd(m.estimatedCostUsd, col.provider);
  if (costText !== "—") {
    items.push(`<span class="metric-item"><strong>Cost</strong> ${costText}</span>`);
  }
  metricsEl.innerHTML = items.join("");
}

function renderAllColumns(): void {
  const container = byId<HTMLElement>("columns-container");
  container.innerHTML = "";
  cardRefs.clear();
  for (const col of state.columns) {
    container.appendChild(buildColumnElement(col));
  }
  updateDeckMeta();
  renderMobileTabs();
  updateWorkspaceActionStates();
}

function updateDeckMeta(): void {
  const countEl = byId<HTMLElement>("column-count");
  const n = state.columns.length;
  countEl.textContent = `${n} ${n === 1 ? "model" : "models"}`;
  for (const col of state.columns) {
    updateColumnHeader(col);
  }
}

function renderMobileTabs(): void {
  const tabsEl = byId<HTMLElement>("mobile-tabs");
  if (!state.activeMobileColId || !state.columns.some((c) => c.id === state.activeMobileColId)) {
    state.activeMobileColId = state.columns[0]?.id ?? null;
  }

  tabsEl.innerHTML = state.columns
    .map((col) => {
      const active = col.id === state.activeMobileColId;
      const label = col.customModel
        ? col.model || "Custom"
        : getModelDisplayName(col.provider, col.model);
      return `<button type="button" role="tab" aria-selected="${String(active)}" class="mobile-tab ${active ? "active" : ""}" data-mobile-col="${col.id}">${escapeAttr(label)}</button>`;
    })
    .join("");
}

function updateWorkspaceActionStates(): void {
  const streaming = isAnyStreaming();
  const btnStopAll = byId<HTMLButtonElement>("btn-stop-all");
  const btnSend = byId<HTMLButtonElement>("btn-send");
  const sendLabel = byId<HTMLElement>("send-btn-label");
  const turnBadge = byId<HTMLElement>("turn-badge");

  btnStopAll.classList.toggle("hidden", !streaming);
  btnSend.disabled = streaming;

  const turnNum = state.turns.length;
  if (turnNum > 0) {
    turnBadge.textContent = `Turn ${turnNum + 1}`;
    turnBadge.classList.remove("hidden");
    sendLabel.textContent = "Send Follow-up";
  } else {
    turnBadge.classList.add("hidden");
    sendLabel.textContent = "Send to All";
  }

  const completedCount = state.columns.filter((c) => getLatestTurnStats(c).content.trim().length > 0).length;
  const btnJudge = byId<HTMLButtonElement>("btn-judge");
  const btnShare = byId<HTMLButtonElement>("btn-save-share");
  btnJudge.disabled = streaming || completedCount < 2;
  btnShare.disabled = streaming || state.turns.length === 0 || completedCount < 1;

  const sysDot = byId<HTMLElement>("system-prompt-dot");
  sysDot.classList.toggle("hidden", state.systemPrompt.trim().length === 0);
}

// =============================================================================
// COLUMN OPERATIONS
// =============================================================================

function addColumn(opts?: { provider?: ProviderId; model?: string; reasoningEffort?: ReasoningEffort }): void {
  const provider = opts?.provider ?? PROVIDER_ORDER[state.columns.length % PROVIDER_ORDER.length];
  const fallbackModel = getProviderModelOptions(provider).curated[0]?.id ?? "";
  const col = createColumnState({
    provider,
    model: opts?.model ?? fallbackModel,
    reasoningEffort: opts?.reasoningEffort ?? "off",
  });
  state.columns.push(col);
  const container = byId<HTMLElement>("columns-container");
  const card = buildColumnElement(col);
  container.appendChild(card);
  card.scrollIntoView({ behavior: "smooth", inline: "end", block: "nearest" });
  state.activeMobileColId = col.id;
  updateDeckMeta();
  renderMobileTabs();
  updateWorkspaceActionStates();
  announce(`Added ${getModelDisplayName(col.provider, col.model)} column`);
}

function duplicateColumn(source: ColumnState): void {
  const col = createColumnState({
    provider: source.provider,
    model: source.model,
    temperature: source.temperature,
    maxTokens: source.maxTokens,
    reasoningEffort: source.reasoningEffort,
  });
  col.customModel = source.customModel;
  col.showParams = source.showParams;
  const idx = state.columns.findIndex((c) => c.id === source.id);
  state.columns.splice(idx + 1, 0, col);
  renderAllColumns();
  announce(`Duplicated ${getModelDisplayName(col.provider, col.model)}`);
}

function removeColumn(colId: string): void {
  if (state.columns.length <= 1) return;
  const col = state.columns.find((c) => c.id === colId);
  col?.abortController?.abort();
  state.columns = state.columns.filter((c) => c.id !== colId);
  renderAllColumns();
  announce("Removed model column");
}

async function copyColumnResponse(col: ColumnState): Promise<void> {
  const { content } = getLatestTurnStats(col);
  if (!content) return;
  try {
    await navigator.clipboard.writeText(content);
    showToast(`Copied ${getModelDisplayName(col.provider, col.model)} response`);
  } catch {
    showToast("Clipboard write failed");
  }
}

function openExpandDialog(col: ColumnState): void {
  state.expandedColumnId = col.id;
  const { content, reasoning, metrics } = getLatestTurnStats(col);
  byId<HTMLElement>("expand-dialog-title").textContent = getModelDisplayName(col.provider, col.model);

  const metaBits: string[] = [PROVIDER_META[col.provider].name, col.model];
  if (metrics?.totalMs != null) metaBits.push(formatDuration(metrics.totalMs));
  if (metrics?.tokensPerSec != null) metaBits.push(`${metrics.tokensPerSec.toFixed(1)} tok/s`);
  const cost = formatCostUsd(metrics?.estimatedCostUsd ?? null, col.provider);
  if (cost !== "—") metaBits.push(cost);
  byId<HTMLElement>("expand-dialog-meta").textContent = metaBits.join(" · ");

  const body = byId<HTMLElement>("expand-dialog-body");
  body.innerHTML = renderTurnAssistantMarkup({
    reasoning,
    content,
    error: col.errorMessage,
    isStreaming: false,
    isConnecting: false,
    isThinking: false,
  });
  openDialog("expand-dialog");
}

// =============================================================================
// STREAMING EXECUTION
// =============================================================================

async function sendToAll(): Promise<void> {
  if (state.readOnlyRun) return;
  const input = byId<HTMLTextAreaElement>("global-input");
  const prompt = input.value.trim();
  if (!prompt || isAnyStreaming()) return;

  input.value = "";
  autoResizeTextarea(input);
  state.turns.push(prompt);
  state.judge = null;
  byId<HTMLElement>("judge-banner").classList.add("hidden");
  updateWorkspaceActionStates();

  announce(`Sending prompt to ${state.columns.length} models`);
  await Promise.allSettled(state.columns.map((col) => streamColumnTurn(col, prompt)));
  updateDeckMeta();
  updateWorkspaceActionStates();
  announce("All model responses finished");
}

async function regenerateColumn(colId: string): Promise<void> {
  if (state.readOnlyRun) return;
  const col = state.columns.find((c) => c.id === colId);
  if (!col) return;
  if (col.status === "connecting" || col.status === "thinking" || col.status === "streaming") return;

  let promptToRun: string | undefined;
  const last = col.messages[col.messages.length - 1];
  if (last?.role === "assistant") {
    col.messages.pop();
  }
  const lastUser = col.messages[col.messages.length - 1];
  if (lastUser?.role === "user") {
    promptToRun = lastUser.content;
    col.messages.pop();
  } else if (state.turns.length > 0) {
    promptToRun = state.turns[state.turns.length - 1];
  }
  if (!promptToRun) return;

  await streamColumnTurn(col, promptToRun);
  updateDeckMeta();
  updateWorkspaceActionStates();
}

async function streamColumnTurn(col: ColumnState, userPrompt: string): Promise<void> {
  if (!col.model.trim()) {
    col.status = "error";
    col.errorMessage = "Please enter or select a model ID.";
    updateColumnBody(col);
    updateColumnFooter(col);
    return;
  }

  col.abortController?.abort();
  const controller = new AbortController();
  col.abortController = controller;
  col.status = "connecting";
  col.errorMessage = null;
  col.activeUserPrompt = userPrompt;
  col.activeText = "";
  col.activeThinking = "";
  col.activeStartedAt = Date.now();
  col.activeFirstTokenAt = null;
  col.activeMetrics = null;

  updateColumnHeader(col);
  updateColumnBody(col);
  updateColumnFooter(col);
  updateWorkspaceActionStates();

  // Build clean history excluding any previously errored/empty assistant turns
  const historyPayload = col.messages
    .filter((m) => m.content.trim().length > 0)
    .map((m) => ({ role: m.role, content: m.content }));
  historyPayload.push({ role: "user", content: userPrompt });

  const streamResult: {
    error: string | null;
    done: Extract<StreamEvent, { type: "done" }> | null;
    usage: TokenUsage | null;
  } = {
    error: null,
    done: null,
    usage: null,
  };

  try {
    await consumeSSEPost(
      "/api/stream",
      {
        provider: col.provider,
        model: col.model.trim(),
        messages: historyPayload,
        systemPrompt: state.systemPrompt.trim() || undefined,
        temperature: col.temperature,
        maxTokens: col.maxTokens,
        reasoningEffort: col.reasoningEffort,
      },
      controller.signal,
      (event) => {
        switch (event.type) {
          case "start":
            col.activeStartedAt = event.startedAt || Date.now();
            break;
          case "thinking":
            if (col.activeFirstTokenAt === null) col.activeFirstTokenAt = Date.now();
            col.status = "thinking";
            col.activeThinking += event.delta;
            scheduleStreamRender(col);
            break;
          case "text":
            if (col.activeFirstTokenAt === null) col.activeFirstTokenAt = Date.now();
            col.status = "streaming";
            col.activeText += event.delta;
            scheduleStreamRender(col);
            break;
          case "usage":
            streamResult.usage = event.usage;
            break;
          case "done":
            streamResult.done = event;
            if (event.usage) streamResult.usage = event.usage;
            break;
          case "error":
            streamResult.error = event.message;
            break;
        }
      },
    );

    if (streamResult.error) {
      throw new Error(streamResult.error);
    }

    const totalMs =
      streamResult.done?.totalMs ?? (col.activeStartedAt ? Date.now() - col.activeStartedAt : 0);
    const ttftMs =
      streamResult.done?.ttftMs !== undefined
        ? streamResult.done.ttftMs
        : col.activeFirstTokenAt && col.activeStartedAt
          ? col.activeFirstTokenAt - col.activeStartedAt
          : null;
    const inputTokens = streamResult.usage?.inputTokens ?? null;
    const outputTokens = streamResult.usage?.outputTokens ?? null;
    const metrics: TurnMetrics = {
      ttftMs,
      totalMs,
      inputTokens,
      outputTokens,
      reasoningTokens: streamResult.usage?.reasoningTokens ?? null,
      tokensPerSec: computeTokensPerSec(outputTokens, ttftMs, totalMs),
      estimatedCostUsd: estimateCostUsd(col.provider, col.model, inputTokens, outputTokens),
      usageEstimated: streamResult.usage?.estimated,
    };

    col.status = "complete";
    col.activeMetrics = metrics;
    col.messages.push(
      { role: "user", content: userPrompt },
      {
        role: "assistant",
        content: col.activeText,
        reasoning: col.activeThinking || undefined,
        metrics,
      },
    );
    col.activeUserPrompt = null;
    col.activeText = "";
    col.activeThinking = "";
    col.activeMetrics = null;
  } catch (err) {
    if (err instanceof Error && err.message === "AUTH_REQUIRED") {
      col.status = "error";
      col.errorMessage = "Session expired. Please sign in again.";
      promptAuth();
    } else if (controller.signal.aborted) {
      col.status = "aborted";
      const totalMs = col.activeStartedAt ? Date.now() - col.activeStartedAt : 0;
      const metrics: TurnMetrics = {
        ttftMs:
          col.activeFirstTokenAt && col.activeStartedAt
            ? col.activeFirstTokenAt - col.activeStartedAt
            : null,
        totalMs,
        inputTokens: null,
        outputTokens: null,
        tokensPerSec: null,
        estimatedCostUsd: null,
      };
      col.messages.push(
        { role: "user", content: userPrompt },
        {
          role: "assistant",
          content: col.activeText,
          reasoning: col.activeThinking || undefined,
          metrics,
          error: col.activeText ? undefined : "Generation aborted.",
        },
      );
      col.activeUserPrompt = null;
      col.activeText = "";
      col.activeThinking = "";
    } else {
      const message = err instanceof Error ? err.message : String(err);
      col.status = "error";
      col.errorMessage = message;
      col.messages.push(
        { role: "user", content: userPrompt },
        {
          role: "assistant",
          content: col.activeText,
          reasoning: col.activeThinking || undefined,
          error: message,
        },
      );
      col.activeUserPrompt = null;
      col.activeText = "";
      col.activeThinking = "";
    }
  } finally {
    col.abortController = null;
    updateColumnHeader(col);
    updateColumnBody(col);
    updateColumnFooter(col);
    updateWorkspaceActionStates();
  }
}

function stopAllStreams(): void {
  for (const col of state.columns) {
    col.abortController?.abort();
  }
  state.judgeAbortController?.abort();
  announce("Stopped active generations");
}

// =============================================================================
// AI JUDGE
// =============================================================================

function populateJudgePickers(): void {
  const provSelect = byId<HTMLSelectElement>("judge-provider");
  const modSelect = byId<HTMLSelectElement>("judge-model");

  const currentProv = (provSelect.value as ProviderId) || pickDefaultJudgeProvider();
  provSelect.innerHTML = PROVIDER_ORDER.map((pid) => {
    const meta = PROVIDER_META[pid];
    const configured = state.modelsData?.providers[pid]?.configured;
    return `<option value="${pid}" ${pid === currentProv ? "selected" : ""}>${escapeAttr(meta.name)}${configured === false ? " (not configured)" : ""}</option>`;
  }).join("");

  const activeProv = (provSelect.value as ProviderId) || "openai";
  const { curated, liveOnly } = getProviderModelOptions(activeProv);
  const allOptions = [
    ...curated.map((m) => ({ id: m.id, label: m.name })),
    ...liveOnly.map((id) => ({ id, label: id })),
  ];
  const prevModel = modSelect.value;
  modSelect.innerHTML = allOptions
    .map((o) => `<option value="${escapeAttr(o.id)}" ${o.id === prevModel ? "selected" : ""}>${escapeAttr(o.label)}</option>`)
    .join("");
}

function pickDefaultJudgeProvider(): ProviderId {
  const providers = state.modelsData?.providers;
  if (!providers) return "openai";
  for (const pid of ["anthropic", "openai", "google", "workers-ai"] as ProviderId[]) {
    if (providers[pid]?.configured) return pid;
  }
  return "workers-ai";
}

function openJudgeDialog(): void {
  populateJudgePickers();
  const outputEl = byId<HTMLElement>("judge-output");
  const copyBtn = byId<HTMLButtonElement>("btn-judge-copy");
  const runBtn = byId<HTMLButtonElement>("btn-run-judge");

  if (state.readOnlyRun) {
    runBtn.classList.add("hidden");
    byId<HTMLSelectElement>("judge-provider").disabled = true;
    byId<HTMLSelectElement>("judge-model").disabled = true;
  } else {
    runBtn.classList.remove("hidden");
    byId<HTMLSelectElement>("judge-provider").disabled = false;
    byId<HTMLSelectElement>("judge-model").disabled = false;
  }

  if (state.judge) {
    outputEl.innerHTML = renderSafeMarkdown(state.judge.markdown);
    copyBtn.disabled = false;
  } else {
    outputEl.innerHTML =
      '<p class="muted-text">Choose a judge model and click <strong>Run Evaluation</strong> to compare accuracy, depth, clarity, and latency across all columns.</p>';
    copyBtn.disabled = true;
  }
  openDialog("judge-dialog");
}

function updateJudgeBanner(): void {
  const banner = byId<HTMLElement>("judge-banner");
  if (!state.judge) {
    banner.classList.add("hidden");
    return;
  }
  byId<HTMLElement>("judge-banner-model").textContent = `${PROVIDER_META[state.judge.provider].shortName} · ${state.judge.model}`;
  byId<HTMLElement>("judge-banner-preview").innerHTML = renderSafeMarkdown(state.judge.markdown);
  banner.classList.remove("hidden");
}

async function runJudgeEvaluation(): Promise<void> {
  if (state.readOnlyRun) return;
  const provider = byId<HTMLSelectElement>("judge-provider").value as ProviderId;
  const model = byId<HTMLSelectElement>("judge-model").value;
  const prompt = state.turns[state.turns.length - 1] ?? "";
  if (!prompt) return;

  const candidates = state.columns
    .map((col, idx) => {
      const stats = getLatestTurnStats(col);
      if (!stats.content.trim()) return null;
      return {
        label: `Column ${idx + 1}: ${getModelDisplayName(col.provider, col.model)}`,
        provider: col.provider,
        model: col.model,
        content: stats.content,
        ttftMs: stats.metrics?.ttftMs ?? null,
        totalMs: stats.metrics?.totalMs ?? null,
        tokensPerSec: stats.metrics?.tokensPerSec ?? null,
        estimatedCostUsd: stats.metrics?.estimatedCostUsd ?? null,
      };
    })
    .filter((c): c is NonNullable<typeof c> => c !== null);

  if (candidates.length < 2) {
    showToast("Need at least 2 completed model responses to judge.");
    return;
  }

  state.judgeAbortController?.abort();
  const controller = new AbortController();
  state.judgeAbortController = controller;

  const runBtn = byId<HTMLButtonElement>("btn-run-judge");
  const copyBtn = byId<HTMLButtonElement>("btn-judge-copy");
  const outputEl = byId<HTMLElement>("judge-output");
  runBtn.disabled = true;
  runBtn.textContent = "Evaluating...";
  copyBtn.disabled = true;
  outputEl.innerHTML =
    '<div class="connecting-indicator"><span class="pulse-dots"><span></span><span></span><span></span></span><span>Judging responses...</span></div>';

  let markdown = "";
  let scheduled = false;
  const paint = () => {
    outputEl.innerHTML = renderSafeMarkdown(markdown);
    outputEl.scrollTop = outputEl.scrollHeight;
  };

  try {
    let streamErr: string | null = null;
    await consumeSSEPost(
      "/api/judge",
      {
        provider,
        model,
        prompt,
        systemPrompt: state.systemPrompt.trim() || undefined,
        candidates,
      },
      controller.signal,
      (event) => {
        if (event.type === "text") {
          markdown += event.delta;
          if (!scheduled) {
            scheduled = true;
            requestAnimationFrame(() => {
              scheduled = false;
              paint();
            });
          }
        } else if (event.type === "error") {
          streamErr = event.message;
        }
      },
    );

    if (streamErr) throw new Error(streamErr);

    paint();
    state.judge = {
      provider,
      model,
      markdown,
      createdAt: new Date().toISOString(),
    };
    copyBtn.disabled = !markdown;
    updateJudgeBanner();
  } catch (err) {
    if (err instanceof Error && err.message === "AUTH_REQUIRED") {
      promptAuth();
    } else if (!controller.signal.aborted) {
      const msg = err instanceof Error ? err.message : String(err);
      outputEl.innerHTML = `<div class="error-box"><strong>Judge Error</strong>${escapeAttr(msg)}</div>`;
    }
  } finally {
    state.judgeAbortController = null;
    runBtn.disabled = false;
    runBtn.textContent = "Run Evaluation";
  }
}

// =============================================================================
// PERSISTENCE (D1 HISTORY, SHARE LINKS, EXPORT)
// =============================================================================

function buildCurrentSnapshot(): SaveRunPayload & ExportSnapshot {
  const prompt = state.turns[0] ?? "";
  const responses: SavedColumnResponse[] = state.columns.map((col, idx) => {
    const stats = getLatestTurnStats(col);
    const status: "complete" | "error" | "aborted" =
      col.status === "error" ? "error" : col.status === "aborted" ? "aborted" : "complete";
    return {
      columnIndex: idx,
      provider: col.provider,
      model: col.model,
      modelName: getModelDisplayName(col.provider, col.model),
      temperature: col.temperature,
      maxTokens: col.maxTokens,
      reasoningEffort: col.reasoningEffort,
      messages: col.messages,
      content: stats.content,
      reasoning: stats.reasoning,
      ttftMs: stats.metrics?.ttftMs ?? null,
      totalMs: stats.metrics?.totalMs ?? null,
      inputTokens: stats.metrics?.inputTokens ?? null,
      outputTokens: stats.metrics?.outputTokens ?? null,
      tokensPerSec: stats.metrics?.tokensPerSec ?? null,
      estimatedCostUsd: stats.metrics?.estimatedCostUsd ?? null,
      status,
      errorMessage: stats.error,
    };
  });

  const title = prompt.replace(/\s+/g, " ").slice(0, 80) || "Untitled Comparison";
  return {
    title,
    systemPrompt: state.systemPrompt,
    prompt,
    turns: state.turns,
    judge: state.judge,
    responses,
    createdAt: new Date().toISOString(),
  };
}

async function saveAndOpenShareDialog(): Promise<void> {
  const btn = byId<HTMLButtonElement>("btn-save-share");
  btn.disabled = true;
  try {
    const snapshot = buildCurrentSnapshot();
    const saved = await saveComparisonRun(snapshot);
    state.lastSavedRun = saved;

    const urlInput = byId<HTMLInputElement>("share-url-input");
    const openLink = byId<HTMLAnchorElement>("share-open-link");
    urlInput.value = saved.shareUrl;
    openLink.href = saved.shareUrl;
    openDialog("share-dialog");
    showToast("Comparison saved to D1");
  } catch (err) {
    if (err instanceof Error && err.message === "AUTH_REQUIRED") {
      promptAuth();
    } else {
      showToast(err instanceof Error ? err.message : "Failed to save comparison");
    }
  } finally {
    updateWorkspaceActionStates();
  }
}

async function openHistoryDialog(): Promise<void> {
  const listEl = byId<HTMLElement>("history-list");
  listEl.innerHTML = '<p class="muted-text">Loading saved comparisons from D1...</p>';
  openDialog("history-dialog");

  try {
    const runs = await listComparisonRuns();
    renderHistoryList(runs);
  } catch (err) {
    if (err instanceof Error && err.message === "AUTH_REQUIRED") {
      closeDialog("history-dialog");
      promptAuth();
    } else {
      listEl.innerHTML = `<div class="error-box"><strong>Failed to load history</strong>${escapeAttr(err instanceof Error ? err.message : String(err))}</div>`;
    }
  }
}

function renderHistoryList(runs: RunSummary[]): void {
  const listEl = byId<HTMLElement>("history-list");
  if (runs.length === 0) {
    listEl.innerHTML = '<p class="muted-text">No saved comparisons yet. Run a prompt and click Share to save one.</p>';
    return;
  }

  listEl.innerHTML = runs
    .map((r) => {
      const dateStr = new Date(r.createdAt).toLocaleString();
      const modelChips = r.models.map((m) => escapeAttr(m.modelName || m.model)).join(" · ");
      return `
        <div class="history-item" data-run-id="${escapeAttr(r.id)}">
          <div class="history-item-main">
            <div class="history-item-title">${escapeAttr(r.title)}</div>
            <div class="history-item-meta">
              <span>${escapeAttr(dateStr)}</span>
              <span>·</span>
              <span>${modelChips}</span>
              ${r.hasJudge ? '<span class="badge badge-judge">Judged</span>' : ""}
            </div>
          </div>
          <div class="history-item-actions">
            <button type="button" class="btn btn-secondary btn-sm" data-history-action="load" data-run-id="${escapeAttr(r.id)}">Load</button>
            <button type="button" class="btn btn-ghost btn-sm" data-history-action="link" data-run-id="${escapeAttr(r.id)}">Copy Link</button>
            <button type="button" class="btn btn-ghost btn-sm btn-danger-hover" data-history-action="delete" data-run-id="${escapeAttr(r.id)}">Delete</button>
          </div>
        </div>
      `;
    })
    .join("");
}

function applyRunToWorkspace(run: SavedRun, readOnly: boolean): void {
  state.readOnlyRun = readOnly ? run : null;
  state.systemPrompt = run.systemPrompt ?? "";
  state.turns = run.turns?.length ? [...run.turns] : run.prompt ? [run.prompt] : [];
  state.judge = run.judge ?? null;

  const sysInput = byId<HTMLTextAreaElement>("system-prompt-input");
  sysInput.value = state.systemPrompt;
  sysInput.readOnly = readOnly;
  if (readOnly && state.systemPrompt) {
    byId<HTMLElement>("system-prompt-bar").classList.remove("hidden");
  }

  state.columns = run.responses.map((r) => {
    const messages: ChatMessage[] =
      r.messages && r.messages.length > 0
        ? r.messages
        : [
            { role: "user", content: run.prompt },
            {
              role: "assistant",
              content: r.content,
              reasoning: r.reasoning || undefined,
              metrics: {
                ttftMs: r.ttftMs,
                totalMs: r.totalMs ?? 0,
                inputTokens: r.inputTokens,
                outputTokens: r.outputTokens,
                tokensPerSec: r.tokensPerSec,
                estimatedCostUsd: r.estimatedCostUsd,
              },
              error: r.errorMessage ?? undefined,
            },
          ];

    return createColumnState({
      provider: r.provider,
      model: r.model,
      temperature: r.temperature,
      maxTokens: r.maxTokens,
      reasoningEffort: r.reasoningEffort ?? "off",
      messages,
      status: r.status,
      errorMessage: r.errorMessage ?? null,
    });
  });

  renderAllColumns();
  updateJudgeBanner();
  updateWorkspaceActionStates();
}

// =============================================================================
// AUTHENTICATION
// =============================================================================

function promptAuth(): void {
  byId<HTMLElement>("auth-error").classList.add("hidden");
  openDialog("auth-dialog");
  byId<HTMLInputElement>("token-input").focus();
}

function updateSignOutVisibility(): void {
  const btn = byId<HTMLButtonElement>("btn-sign-out");
  btn.innerHTML = ICONS.logout;
  btn.classList.toggle("hidden", !(state.authRequired && state.authenticated));
}

// =============================================================================
// INITIALIZATION & EVENT WIRING
// =============================================================================

function autoResizeTextarea(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
}

function renderPresetChips(): void {
  const row = byId<HTMLElement>("preset-row");
  row.innerHTML = PRESET_PROMPTS.map(
    (p) =>
      `<button type="button" class="chip" data-preset-id="${escapeAttr(p.id)}"><span class="chip-cat">${escapeAttr(p.category)}</span><span>${escapeAttr(p.title)}</span></button>`,
  ).join("");
}

function enterReadOnlyMode(run: SavedRun): void {
  byId<HTMLElement>("shared-title").textContent = run.title;
  byId<HTMLElement>("shared-date").textContent = new Date(run.createdAt).toLocaleString();
  byId<HTMLElement>("shared-banner").classList.remove("hidden");
  byId<HTMLElement>("composer-footer").classList.add("hidden");

  for (const id of [
    "btn-add-column",
    "btn-system-prompt",
    "btn-judge",
    "btn-save-share",
    "btn-refresh-models",
    "btn-clear-all",
  ]) {
    byId<HTMLElement>(id).classList.add("hidden");
  }

  applyRunToWorkspace(run, true);
}

function bindGlobalEvents(): void {
  bindCodeCopyDelegation(document.body);

  // Theme toggle
  updateThemeButton();
  byId<HTMLButtonElement>("btn-theme-toggle").addEventListener("click", () => {
    const next = getEffectiveTheme() === "dark" ? "light" : "dark";
    applyTheme(next);
    announce(`Switched to ${next} theme`);
  });

  // Dialog close buttons + backdrop fallback + auth-dialog cancel guard
  document.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    const closeBtn = target?.closest<HTMLElement>("[data-close-dialog]");
    if (closeBtn?.dataset.closeDialog) {
      closeDialog(closeBtn.dataset.closeDialog);
      return;
    }
    if (target instanceof HTMLDialogElement && target.getAttribute("closedby") === "any") {
      target.close();
    }
  });

  byId<HTMLDialogElement>("auth-dialog").addEventListener("cancel", (e) => {
    if (state.authRequired && !state.authenticated) {
      e.preventDefault();
    }
  });

  // Auth form
  byId<HTMLFormElement>("auth-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const tokenInput = byId<HTMLInputElement>("token-input");
    const errEl = byId<HTMLElement>("auth-error");
    const submitBtn = byId<HTMLButtonElement>("auth-submit-btn");

    const token = tokenInput.value.trim();
    if (!token) return;

    submitBtn.disabled = true;
    submitBtn.textContent = "Verifying...";
    errEl.classList.add("hidden");

    const res = await loginWithToken(token);
    submitBtn.disabled = false;
    submitBtn.textContent = "Unlock Workspace";

    if (res.ok) {
      tokenInput.value = "";
      state.authenticated = true;
      updateSignOutVisibility();
      closeDialog("auth-dialog");
      showToast("Workspace unlocked");
      await refreshModels(true);
    } else {
      errEl.textContent = res.error || "Invalid access token.";
      errEl.classList.remove("hidden");
    }
  });

  // Sign out
  byId<HTMLButtonElement>("btn-sign-out").addEventListener("click", async () => {
    await logoutSession();
    state.authenticated = false;
    updateSignOutVisibility();
    promptAuth();
  });

  // Header workspace actions
  byId<HTMLButtonElement>("btn-add-column").addEventListener("click", () => addColumn());

  byId<HTMLButtonElement>("btn-system-prompt").addEventListener("click", () => {
    const bar = byId<HTMLElement>("system-prompt-bar");
    const btn = byId<HTMLButtonElement>("btn-system-prompt");
    const hidden = bar.classList.toggle("hidden");
    btn.setAttribute("aria-expanded", String(!hidden));
    if (!hidden) byId<HTMLTextAreaElement>("system-prompt-input").focus();
  });

  const sysInput = byId<HTMLTextAreaElement>("system-prompt-input");
  sysInput.addEventListener("input", () => {
    state.systemPrompt = sysInput.value;
    updateWorkspaceActionStates();
  });

  byId<HTMLElement>("system-prompt-bar").addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    const chip = target?.closest<HTMLButtonElement>("[data-sys]");
    if (!chip || state.readOnlyRun) return;
    sysInput.value = chip.dataset.sys ?? "";
    state.systemPrompt = sysInput.value;
    updateWorkspaceActionStates();
  });

  byId<HTMLButtonElement>("btn-clear-all").addEventListener("click", () => {
    if (isAnyStreaming()) stopAllStreams();
    state.turns = [];
    state.judge = null;
    state.lastSavedRun = null;
    byId<HTMLElement>("judge-banner").classList.add("hidden");
    for (const col of state.columns) {
      col.messages = [];
      col.status = "idle";
      col.errorMessage = null;
      col.activeUserPrompt = null;
      col.activeText = "";
      col.activeThinking = "";
      col.activeMetrics = null;
    }
    renderAllColumns();
    showToast("Cleared conversation");
  });

  byId<HTMLButtonElement>("btn-refresh-models").addEventListener("click", () => {
    void refreshModels(true);
  });

  // Mobile tab switcher
  byId<HTMLElement>("mobile-tabs").addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    const tab = target?.closest<HTMLButtonElement>("[data-mobile-col]");
    if (!tab?.dataset.mobileCol) return;
    state.activeMobileColId = tab.dataset.mobileCol;
    renderMobileTabs();
    const card = cardRefs.get(state.activeMobileColId);
    card?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  });

  // Composer & presets
  const globalInput = byId<HTMLTextAreaElement>("global-input");
  globalInput.addEventListener("input", () => autoResizeTextarea(globalInput));
  globalInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void sendToAll();
    }
  });

  byId<HTMLButtonElement>("btn-send").addEventListener("click", () => {
    void sendToAll();
  });

  byId<HTMLButtonElement>("btn-stop-all").addEventListener("click", stopAllStreams);

  byId<HTMLElement>("preset-row").addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    const chip = target?.closest<HTMLButtonElement>("[data-preset-id]");
    if (!chip?.dataset.presetId) return;
    const preset = PRESET_PROMPTS.find((p) => p.id === chip.dataset.presetId);
    if (!preset) return;
    globalInput.value = preset.prompt;
    autoResizeTextarea(globalInput);
    if (preset.systemPrompt) {
      state.systemPrompt = preset.systemPrompt;
      sysInput.value = preset.systemPrompt;
    }
    updateWorkspaceActionStates();
    globalInput.focus();
  });

  // Expand modal copy
  byId<HTMLButtonElement>("btn-expand-copy").addEventListener("click", async () => {
    const col = state.columns.find((c) => c.id === state.expandedColumnId);
    if (col) await copyColumnResponse(col);
  });

  // Judge controls
  byId<HTMLButtonElement>("btn-judge").addEventListener("click", openJudgeDialog);
  byId<HTMLButtonElement>("btn-judge-open").addEventListener("click", openJudgeDialog);
  byId<HTMLButtonElement>("btn-judge-dismiss").addEventListener("click", () => {
    byId<HTMLElement>("judge-banner").classList.add("hidden");
  });
  byId<HTMLSelectElement>("judge-provider").addEventListener("change", populateJudgePickers);
  byId<HTMLButtonElement>("btn-run-judge").addEventListener("click", () => {
    void runJudgeEvaluation();
  });
  byId<HTMLButtonElement>("btn-judge-copy").addEventListener("click", async () => {
    if (!state.judge?.markdown) return;
    await navigator.clipboard.writeText(state.judge.markdown);
    showToast("Copied AI Judge verdict");
  });

  // Share & Export controls
  byId<HTMLButtonElement>("btn-save-share").addEventListener("click", () => {
    void saveAndOpenShareDialog();
  });
  byId<HTMLButtonElement>("btn-copy-share-url").addEventListener("click", async () => {
    const url = byId<HTMLInputElement>("share-url-input").value;
    if (!url) return;
    await navigator.clipboard.writeText(url);
    showToast("Copied public permalink");
  });
  byId<HTMLButtonElement>("btn-export-markdown").addEventListener("click", async () => {
    const md = buildComparisonMarkdown(state.lastSavedRun?.run ?? buildCurrentSnapshot());
    await navigator.clipboard.writeText(md);
    showToast("Copied comparison as Markdown");
  });
  byId<HTMLButtonElement>("btn-export-json").addEventListener("click", () => {
    const snap = state.lastSavedRun?.run ?? buildCurrentSnapshot();
    const id = state.lastSavedRun?.run.id ?? "draft";
    downloadJsonFile(`llmdeck-${id}.json`, snap);
  });

  // Shared read-only export buttons
  byId<HTMLButtonElement>("btn-shared-copy-md").addEventListener("click", async () => {
    if (!state.readOnlyRun) return;
    await navigator.clipboard.writeText(buildComparisonMarkdown(state.readOnlyRun));
    showToast("Copied comparison as Markdown");
  });
  byId<HTMLButtonElement>("btn-shared-export-json").addEventListener("click", () => {
    if (!state.readOnlyRun) return;
    downloadJsonFile(`llmdeck-${state.readOnlyRun.id}.json`, state.readOnlyRun);
  });

  // History dialog actions
  byId<HTMLButtonElement>("btn-history").addEventListener("click", () => {
    void openHistoryDialog();
  });
  byId<HTMLElement>("history-list").addEventListener("click", async (e) => {
    const target = e.target as HTMLElement | null;
    const btn = target?.closest<HTMLButtonElement>("[data-history-action]");
    if (!btn) return;
    const action = btn.dataset.historyAction;
    const runId = btn.dataset.runId;
    if (!action || !runId) return;

    if (action === "link") {
      const url = `${window.location.origin}/r/${runId}`;
      await navigator.clipboard.writeText(url);
      showToast("Copied public permalink");
    } else if (action === "load") {
      try {
        const run = await fetchRunById(runId);
        applyRunToWorkspace(run, false);
        closeDialog("history-dialog");
        showToast("Loaded saved comparison");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to load run");
      }
    } else if (action === "delete") {
      try {
        await deleteComparisonRun(runId);
        btn.closest(".history-item")?.remove();
        showToast("Deleted saved comparison");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to delete run");
      }
    }
  });
}

async function refreshModels(probe: boolean): Promise<void> {
  const btn = byId<HTMLButtonElement>("btn-refresh-models");
  if (probe) btn.disabled = true;
  try {
    const data = await fetchModels(probe);
    state.modelsData = data;
    if (data.liveModels) {
      state.liveModels = data.liveModels;
      showToast("Refreshed live provider models");
    }
    if (data.probeErrors && Object.keys(data.probeErrors).length > 0) {
      const failed = Object.keys(data.probeErrors).join(", ");
      showToast(`Model probe warning: ${failed}`);
    }
    for (const col of state.columns) {
      const card = cardRefs.get(col.id);
      if (card) populateModelSelect(card, col);
    }
  } catch (err) {
    if (err instanceof Error && err.message === "AUTH_REQUIRED") {
      if (probe) promptAuth();
    } else if (probe) {
      showToast(err instanceof Error ? err.message : "Failed to probe models");
    }
  } finally {
    btn.disabled = false;
  }
}

async function init(): Promise<void> {
  bindGlobalEvents();
  renderPresetChips();

  // Check if viewing a public shared permalink `/r/:id`
  const sharedMatch = window.location.pathname.match(/^\/r\/([A-Za-z0-9_-]{8,32})\/?$/);
  if (sharedMatch) {
    try {
      const [modelsRes, run] = await Promise.all([
        fetchModels(false).catch(() => null),
        fetchRunById(sharedMatch[1]),
      ]);
      if (modelsRes) state.modelsData = modelsRes;
      enterReadOnlyMode(run);
    } catch (err) {
      byId<HTMLElement>("columns-container").innerHTML =
        `<div class="error-box" style="margin:auto"><strong>Could not load shared comparison</strong>${escapeAttr(err instanceof Error ? err.message : String(err))}</div>`;
    }
    return;
  }

  // Live workspace initialization
  const [auth, models] = await Promise.all([
    fetchAuthStatus(),
    fetchModels(false).catch(() => null),
  ]);

  state.authRequired = auth.authRequired;
  state.authenticated = auth.authenticated;
  updateSignOutVisibility();

  if (models) {
    state.modelsData = models;
    state.columns = models.defaultColumns.map((dc) =>
      createColumnState({
        provider: dc.provider,
        model: dc.model,
        reasoningEffort: dc.reasoningEffort ?? "off",
      }),
    );
  } else {
    state.columns = [
      createColumnState({ provider: "openai", model: CURATED_MODELS.openai[0].id }),
      createColumnState({ provider: "anthropic", model: CURATED_MODELS.anthropic[0].id }),
      createColumnState({ provider: "google", model: CURATED_MODELS.google[0].id }),
      createColumnState({ provider: "workers-ai", model: CURATED_MODELS["workers-ai"][0].id }),
    ];
  }

  renderAllColumns();

  // Prefill from ?prompt=... URL param if present
  const urlPrompt = new URLSearchParams(window.location.search).get("prompt");
  const globalInput = byId<HTMLTextAreaElement>("global-input");
  if (urlPrompt) {
    globalInput.value = urlPrompt;
    autoResizeTextarea(globalInput);
  }

  if (state.authRequired && !state.authenticated) {
    promptAuth();
  } else {
    globalInput.focus();
  }
}

void init();
