import { formatCostUsd, formatDuration } from "../../shared/cost.js";
import type { JudgeVerdict, SavedColumnResponse } from "../../shared/types.js";

export interface ExportSnapshot {
  title: string;
  systemPrompt: string;
  prompt: string;
  turns: string[];
  judge: JudgeVerdict | null;
  responses: SavedColumnResponse[];
  createdAt: string;
}

export function buildComparisonMarkdown(snapshot: ExportSnapshot): string {
  const lines: string[] = [];
  lines.push(`# LLM Deck Comparison — ${snapshot.title}`);
  lines.push("");
  lines.push(`*Exported ${new Date(snapshot.createdAt).toLocaleString()}*`);
  lines.push("");

  if (snapshot.systemPrompt) {
    lines.push("## System Prompt");
    lines.push("");
    lines.push(snapshot.systemPrompt);
    lines.push("");
  }

  lines.push("## Prompt");
  lines.push("");
  lines.push(snapshot.prompt);
  lines.push("");

  lines.push("## Telemetry Summary");
  lines.push("");
  lines.push("| Model | Provider | TTFT | Total | Speed | Tokens (in/out) | Est. Cost |");
  lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: |");
  for (const r of snapshot.responses) {
    const speed = r.tokensPerSec !== null ? `${r.tokensPerSec.toFixed(1)} tok/s` : "—";
    const tokens =
      r.inputTokens !== null || r.outputTokens !== null
        ? `${r.inputTokens ?? 0} / ${r.outputTokens ?? 0}`
        : "—";
    lines.push(
      `| ${r.modelName} (\`${r.model}\`) | ${r.provider} | ${formatDuration(
        r.ttftMs,
      )} | ${formatDuration(r.totalMs)} | ${speed} | ${tokens} | ${formatCostUsd(
        r.estimatedCostUsd,
        r.provider,
      )} |`,
    );
  }
  lines.push("");

  if (snapshot.judge) {
    lines.push(`## AI Judge Verdict (${snapshot.judge.model})`);
    lines.push("");
    lines.push(snapshot.judge.markdown);
    lines.push("");
  }

  lines.push("## Model Responses");
  lines.push("");
  for (const r of snapshot.responses) {
    lines.push(`### ${r.modelName} (\`${r.provider} / ${r.model}\`)`);
    lines.push("");
    if (r.reasoning) {
      lines.push("<details><summary>Reasoning Trace</summary>");
      lines.push("");
      lines.push(r.reasoning);
      lines.push("");
      lines.push("</details>");
      lines.push("");
    }
    if (r.messages.length > 2) {
      for (const m of r.messages) {
        lines.push(`**${m.role === "user" ? "User" : r.modelName}:**`);
        lines.push("");
        lines.push(m.content);
        lines.push("");
      }
    } else {
      lines.push(r.content || (r.errorMessage ? `> Error: ${r.errorMessage}` : "_No response_"));
      lines.push("");
    }
    lines.push("---");
    lines.push("");
  }

  return lines.join("\n");
}

export function downloadJsonFile(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
