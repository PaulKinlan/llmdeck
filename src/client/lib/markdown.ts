import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdownLang from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import { Marked } from "marked";

hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("ts", typescript);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("js", javascript);
hljs.registerLanguage("python", python);
hljs.registerLanguage("py", python);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("sh", bash);
hljs.registerLanguage("shell", bash);
hljs.registerLanguage("json", json);
hljs.registerLanguage("css", css);
hljs.registerLanguage("html", xml);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("rs", rust);
hljs.registerLanguage("go", go);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("markdown", markdownLang);
hljs.registerLanguage("md", markdownLang);

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const markedInstance = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    code({ text, lang }: { text: string; lang?: string }) {
      const normalizedLang = (lang ?? "").trim().toLowerCase().split(/\s+/)[0] ?? "";
      let highlighted = escapeHtml(text);
      let displayLang = normalizedLang || "text";

      if (normalizedLang && hljs.getLanguage(normalizedLang)) {
        try {
          highlighted = hljs.highlight(text, { language: normalizedLang }).value;
        } catch {
          highlighted = escapeHtml(text);
        }
      } else if (text.length < 15000) {
        try {
          const auto = hljs.highlightAuto(text, [
            "typescript",
            "javascript",
            "python",
            "json",
            "bash",
            "css",
            "html",
            "sql",
          ]);
          if (auto.relevance > 4) {
            highlighted = auto.value;
            if (!normalizedLang && auto.language) displayLang = auto.language;
          }
        } catch {
          // keep escaped plain text
        }
      }

      return `<div class="code-block-wrapper"><div class="code-block-header"><span>${escapeHtml(
        displayLang,
      )}</span><button type="button" class="code-copy-btn" data-copy-code="1">Copy</button></div><pre><code class="hljs language-${escapeHtml(
        displayLang,
      )}">${highlighted}</code></pre></div>`;
    },
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      const safeHref = href && /^https?:\/\/|^mailto:|^#|^\/(?!\/)/i.test(href) ? href : "#";
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      const isExternal = /^https?:\/\//i.test(safeHref);
      const relAttr = isExternal ? ` target="_blank" rel="noopener noreferrer"` : "";
      return `<a href="${escapeHtml(safeHref)}"${titleAttr}${relAttr}>${text}</a>`;
    },
  },
});

const PURIFY_CONFIG = {
  ALLOWED_TAGS: [
    "p",
    "br",
    "strong",
    "b",
    "em",
    "i",
    "del",
    "s",
    "code",
    "pre",
    "blockquote",
    "hr",
    "ul",
    "ol",
    "li",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "a",
    "table",
    "thead",
    "tbody",
    "tr",
    "th",
    "td",
    "div",
    "span",
    "button",
    "details",
    "summary",
    "sup",
    "sub",
  ],
  ALLOWED_ATTR: [
    "href",
    "title",
    "target",
    "rel",
    "class",
    "type",
    "data-copy-code",
    "open",
  ],
  ALLOW_DATA_ATTR: false,
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#|\/(?!\/))/i,
};

/**
 * Renders Markdown to strictly sanitized HTML (XSS-safe).
 */
export function renderSafeMarkdown(markdown: string): string {
  if (!markdown) return "";
  const rawHtml = markedInstance.parse(markdown, { async: false }) as string;
  return DOMPurify.sanitize(rawHtml, PURIFY_CONFIG) as string;
}

/**
 * Event-delegation helper to enable 1-click Copy on all syntax-highlighted code blocks.
 */
export function bindCodeCopyDelegation(root: HTMLElement): void {
  root.addEventListener("click", async (event) => {
    const target = event.target as HTMLElement | null;
    const btn = target?.closest<HTMLButtonElement>("button[data-copy-code]");
    if (!btn) return;
    const wrapper = btn.closest(".code-block-wrapper");
    const codeEl = wrapper?.querySelector("pre code");
    if (!codeEl) return;
    try {
      await navigator.clipboard.writeText(codeEl.textContent ?? "");
      btn.textContent = "Copied!";
      setTimeout(() => {
        btn.textContent = "Copy";
      }, 1500);
    } catch {
      btn.textContent = "Failed";
      setTimeout(() => {
        btn.textContent = "Copy";
      }, 1500);
    }
  });
}
