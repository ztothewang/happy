import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import { Marked } from "marked";
import { memo, useMemo } from "react";
import { codexMarkup } from "./codexMarkup";
import { fileUrl, looksLikePath, usePane } from "./pane";
import { openLightbox } from "./Lightbox";
import { useLinkMenu } from "./linkMenu";

const marked = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    code({ text, lang }) {
      const language = lang && hljs.getLanguage(lang) ? lang : undefined;
      const html = language ? hljs.highlight(text, { language }).value : escapeHtml(text);
      // Shell blocks get a Run button: the command runs in the chat's terminal and its output goes back to the agent.
      const shell = /^(sh|bash|zsh|shell|console|terminal)$/i.test(lang ?? "");
      const cmd = shell ? text.replace(/^\$ /gm, "").trim() : "";
      const run = cmd ? `<button class="run-cmd" data-cmd="${escapeHtml(cmd)}" title="Run in this chat's terminal; the output goes back to the agent">▶ Run</button>` : "";
      return `<pre class="code">${run}<code class="hljs">${html}</code></pre>`;
    },
    image({ href, text }) {
      // Local files (Codex shows its outputs this way) load through Happy's file route; videos get a player.
      const local = /^(\/|~\/|file:\/\/)/.test(href);
      // Linear screenshots only load with your Linear key: Happy fetches those (desktop; the phone gets the link).
      const linear = /^https:\/\/uploads\.linear\.app\//i.test(href) && !(window as { hub?: { isRemote?: boolean } }).hub?.isRemote;
      const src = local ? fileUrl(href.replace(/^file:\/\//, "").replace(/^~\//, "/Users/")) : linear ? `hubfile://linear/${encodeURIComponent(href)}` : href;
      if (/\.(mp4|mov|webm|m4v)$/i.test(href)) return `<video class="md-video" controls preload="metadata" src="${escapeHtml(src)}"></video>`;
      return `<img src="${escapeHtml(src)}" alt="${escapeHtml(text ?? "")}" />`;
    },
    codespan({ text }) {
      // marked passes escaped text; un-escape to test, keep escaped for output.
      const raw = unescapeHtml(text);
      // Agents often put URLs in backticks: still a link.
      if (/^https?:\/\/[^\s<>"'`]+$/i.test(raw)) return `<a href="${escapeHtml(raw).replace(/"/g, "&quot;")}" class="code-link"><code>${text}</code></a>`;
      return looksLikePath(raw)
        ? `<code class="path-link" data-path="${text}">${text}</code>`
        : `<code>${text}</code>`;
    },
  },
});

function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function unescapeHtml(s: string) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

/** Real HTML tags replies use on purpose; anything else in angle brackets is a placeholder. */
const HTML_TAGS = new Set("a b i u s em strong small mark sup sub kbd code pre br hr p div span img video table thead tbody tfoot tr td th ul ol li details summary blockquote h1 h2 h3 h4 h5 h6 del ins abbr".split(" "));

/**
 * Agents write placeholders like <uuid>, <tenant> or <memo uuid> in prose; as raw HTML they'd be stripped (vanish).
 * Escape any angle-bracket "tag" that isn't real HTML, outside code spans and fences.
 */
function keepPlaceholders(text: string): string {
  if (!text.includes("<")) return text;
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, i) => (i % 2 ? part : part.replace(/<(\/?)([a-zA-Z][\w-]*)([^<>]*)>/g, (m, _slash, name: string, _rest, at: number) =>
            // `](</path with spaces.md>)` is a link destination, not a tag.
            HTML_TAGS.has(name.toLowerCase()) || part.slice(Math.max(0, at - 2), at) === "](" ? m : m.replace(/</g, "&lt;").replace(/>/g, "&gt;"),
          )))
    .join("");
}

/** Within this many px of a header cell's right edge, dragging resizes the column. */
const COL_GRIP = 6;
const colEdge = (e: React.PointerEvent): HTMLTableCellElement | null => {
  const th = (e.target as HTMLElement).closest<HTMLTableCellElement>(".md th");
  if (!th || !th.nextElementSibling) return null; // the last column's edge is the table's
  return th.getBoundingClientRect().right - e.clientX <= COL_GRIP ? th : null;
};

/**
 * Drag a header cell's right edge to resize the column: the column grows and its neighbour on the right gives up
 * the same width, so the table keeps its size and never runs past the reply. Double-click the edge to undo.
 */
function resizeColumn(e: React.PointerEvent, th: HTMLTableCellElement) {
  e.preventDefault();
  const table = th.closest("table")!;
  const heads = [...th.parentElement!.children] as HTMLElement[];
  const i = heads.indexOf(th);
  // Freeze every column at its current width, then lay the table out from those widths alone.
  const widths = heads.map((h) => h.getBoundingClientRect().width);
  let cols = table.querySelector("colgroup");
  if (!cols) {
    cols = document.createElement("colgroup");
    for (const _ of heads) cols.appendChild(document.createElement("col"));
    table.prepend(cols);
  }
  const col = [...cols.children] as HTMLElement[];
  const apply = () => widths.forEach((w, k) => (col[k].style.width = `${w}px`));
  table.style.width = `${table.getBoundingClientRect().width}px`;
  table.style.tableLayout = "fixed";
  apply();
  const x0 = e.clientX;
  const [a, b] = [widths[i], widths[i + 1]];
  const MIN = 40;
  const move = (ev: PointerEvent) => {
    const dx = Math.max(MIN - a, Math.min(b - MIN, ev.clientX - x0));
    widths[i] = a + dx;
    widths[i + 1] = b - dx;
    apply();
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    document.body.classList.remove("resizing-col");
  };
  document.body.classList.add("resizing-col");
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

function resetColumns(table: HTMLTableElement) {
  table.querySelector("colgroup")?.remove();
  table.style.width = "";
  table.style.tableLayout = "";
}

export const Markdown = memo(function Markdown({ text, className }: { text: string; className?: string }) {
  const linkMenu = useLinkMenu();
  const pane = usePane();
  const html = useMemo(
    () => DOMPurify.sanitize(marked.parse(keepPlaceholders(codexMarkup(text)), { async: false }) as string, { ADD_ATTR: ["data-path", "data-cmd", "title", "controls", "preload"], ADD_TAGS: ["video"], ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|hubfile):|\/hubfile\/|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i }),
    [text],
  );
  return (
    <div
      className={`md ${className ?? ""}`}
      dangerouslySetInnerHTML={{ __html: html }}
      onPointerMove={(e) => {
        if (e.buttons) return;
        (e.currentTarget as HTMLElement).classList.toggle("col-grip", !!colEdge(e));
      }}
      onPointerLeave={(e) => (e.currentTarget as HTMLElement).classList.remove("col-grip")}
      onPointerDown={(e) => {
        const th = e.button === 0 ? colEdge(e) : null;
        if (th) resizeColumn(e, th);
      }}
      onDoubleClick={(e) => {
        const th = colEdge(e as unknown as React.PointerEvent);
        if (th) resetColumns(th.closest("table")!);
      }}
      onContextMenu={(e) => {
        const href = (e.target as HTMLElement).closest("a")?.getAttribute("href");
        if (href) linkMenu(e, href);
      }}
      onClick={(e) => {
        const el = e.target as HTMLElement;
        const run = el.closest<HTMLElement>(".run-cmd");
        if (run?.dataset.cmd) return pane.runCommand?.(run.dataset.cmd);
        if (el instanceof HTMLImageElement && !el.closest("a")) return openLightbox(el.src);
        const a = el.closest("a");
        if (a) {
          e.preventDefault();
          const href = a.getAttribute("href");
          if (href) pane.openLink(href);
          return;
        }
        const p = el.closest<HTMLElement>(".path-link");
        if (p?.dataset.path) pane.openLink(unescapeHtml(p.dataset.path));
      }}
    />
  );
});

export function highlight(code: string, path: string): string | null {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const lang = EXT_LANG[ext] ?? (hljs.getLanguage(ext) ? ext : undefined);
  if (!lang || code.length > 400_000) return null;
  try {
    return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
}

const EXT_LANG: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  rb: "ruby",
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  php: "php",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  json: "json",
  yml: "yaml",
  yaml: "yaml",
  toml: "ini",
  ini: "ini",
  md: "markdown",
  html: "xml",
  xml: "xml",
  svg: "xml",
  css: "css",
  scss: "scss",
  less: "less",
  sql: "sql",
  diff: "diff",
  patch: "diff",
  dockerfile: "dockerfile",
  makefile: "makefile",
  lua: "lua",
  r: "r",
  pl: "perl",
  graphql: "graphql",
};
