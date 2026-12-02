// ---------------------------------------------------------------------------
// HTML → Markdown for Resources. The HTML is untrusted and
// is read as data only: no DOM, no rendering, nothing run, no URL fetched.
// Scripts, styles, templates, frames, SVG and forms are dropped with their
// content; headings, paragraphs, lists, tables, line breaks and https links
// are kept. Text is entity-decoded, then Markdown-escaped where it could start
// markup (so "<b>" written as text stays text: "\<b\>"). Works in a Worker and
// in Node.
// ---------------------------------------------------------------------------

export const HTML_MARKDOWN_LIMITS = { inputBytes: 25 * 1024 * 1024, outputChars: 2 * 1024 * 1024 } as const;

const DROP = ["script", "style", "template", "noscript", "iframe", "object", "embed", "svg", "math", "canvas", "form", "select", "textarea", "button", "head", "title"];
/** DROP elements that never have a closing tag. */
const VOID_DROP = new Set(["embed"]);
/** DROP elements whose content is raw text: with no closing tag they run to the end of the input. */
const RAW_TEXT_DROP = new Set(["script", "style", "textarea", "title", "iframe", "noscript"]);
const BLOCK = new Set(["p", "div", "section", "article", "header", "footer", "main", "aside", "nav", "figure", "figcaption", "blockquote", "address", "details", "summary", "dl", "dt", "dd", "hr", "pre"]);

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ensp: " ", emsp: " ", thinsp: " ",
  mdash: "—", ndash: "–", hellip: "…", middot: "·", bull: "•", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”",
  times: "×", divide: "÷", minus: "−", plusmn: "±", deg: "°", ge: "≥", le: "≤", ne: "≠", asymp: "≈",
  rarr: "→", larr: "←", uarr: "↑", darr: "↓", harr: "↔", trade: "™", copy: "©", reg: "®",
  euro: "€", pound: "£", yen: "¥", cent: "¢", sect: "§", para: "¶", frac12: "½", frac14: "¼", frac34: "¾",
  laquo: "«", raquo: "»", prime: "′", Prime: "″", check: "✓", hairsp: " ", zwj: "", zwnj: "",
};

/** Entities → characters (numeric and the common named ones); unknown entities stay as written. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]{1,8});/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code < 0x110000 && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
    }
    return Object.hasOwn(NAMED, e) ? NAMED[e] : m;
  });
}

/** Characters that could start Markdown or HTML markup are escaped; the text reads the same. */
function escapeText(s: string): string {
  return s.replace(/([\\`*_[\]<>|])/g, "\\$1");
}

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(attrs);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? "") : null;
}

function safeLink(href: string | null): string | null {
  if (!href) return null;
  try {
    const url = new URL(href.trim());
    return url.protocol === "https:" && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}

/** A URL percent-encoded where Markdown would read it as syntax: an unescaped
 *  "(", ")", "[" or "]" could close the "(…)" around it or start a link. */
function markdownHref(href: string): string {
  return href.replace(/[()[\]]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

type Cell = string[];
type Table = { rows: Cell[][]; row: Cell[] | null; cell: Cell | null };

function tableMarkdown(rows: string[][]): string {
  const width = Math.max(...rows.map((r) => r.length));
  if (width === 0) return "";
  const pad = (r: string[]) => [...r, ...Array(width - r.length).fill("")];
  const line = (r: string[]) => `| ${pad(r).map((c) => c || " ").join(" | ")} |`;
  const [head, ...body] = rows;
  return [line(head), `|${Array(width).fill(" --- ").join("|")}|`, ...body.map(line)].join("\n");
}

/** The page's <title>, decoded, or null. */
export function htmlTitle(html: string): string | null {
  const m = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const t = m ? decodeEntities(m[1]).replace(/\s+/g, " ").trim() : "";
  return t ? t.slice(0, 200) : null;
}

/** Comments, CDATA, doctypes/processing instructions and the DROP elements
 *  removed, repeated until nothing changes: one pass can join the pieces of a
 *  nested construct ("<!<!-- x -->-- y -->") into a new one. An unterminated
 *  comment, CDATA, doctype or processing instruction runs to the end of the
 *  input, as the HTML spec reads it.
 *
 *  Each pass is linear, and real documents settle in one or two. Nesting can
 *  need one pass per level ("<".repeat(n) + "<!---->" + "!---->".repeat(n)),
 *  so passes are capped; after the cap, every "<" that could still open a
 *  comment, CDATA, doctype, processing instruction or DROP tag is replaced by a
 *  space. A single character cannot be rejoined into markup, so the result is
 *  fully stripped, and the whole strip stays linear in the input. */
function stripUntilStable(html: string): string {
  let s = html;
  for (let pass = 0, prev = ""; prev !== s; pass++) {
    if (pass === MAX_STRIP_PASSES) return s.replace(LEFTOVER_OPENER, " ");
    prev = s;
    s = s.replace(/<!--[\s\S]*?(?:-->|$)/g, "").replace(/<!\[CDATA\[[\s\S]*?(?:\]\]>|$)/g, "").replace(/<![^>]*(?:>|$)|<\?[^>]*(?:>|$)/g, "");
    for (const tag of DROP) s = dropElements(s, tag);
  }
  return s;
}

const MAX_STRIP_PASSES = 8;
const LEFTOVER_OPENER = new RegExp(`<(?=[!?]|\\/?(?:${DROP.join("|")})\\b)`, "gi");

/** Every `tag` element removed (replaced by a space), in one linear pass.
 *  - A void or self-closing opening tag (`<embed>`, `<svg/>`) is dropped alone.
 *  - Any other opening tag is dropped with everything up to its closing tag.
 *  - With no closing tag after it, a raw-text element (`<script>`, `<style>`,
 *    `<textarea>`, `<title>`…) runs to the end of the input, as a browser reads
 *    it; any other (`<head>`, whose closing tag is optional, `<form>`,
 *    `<select>`…) drops only its opening tag and the rest is read on.
 *  Once no closing tag follows, none follows any later opening tag either, so
 *  the closing tag is never searched for twice. */
function dropElements(s: string, tag: string): string {
  const open = new RegExp(`<${tag}\\b`, "gi");
  const close = new RegExp(`<\\/${tag}\\s*>`, "gi");
  let out = "";
  let pos = 0;
  let closeMayFollow = true;
  for (;;) {
    open.lastIndex = pos;
    const o = open.exec(s);
    if (!o) return out + s.slice(pos);
    out += `${s.slice(pos, o.index)} `;
    const end = s.indexOf(">", o.index);
    if (end < 0) return out;
    if (!VOID_DROP.has(tag) && s[end - 1] !== "/" && closeMayFollow) {
      close.lastIndex = end + 1;
      const c = close.exec(s);
      if (c) {
        pos = c.index + c[0].length;
        continue;
      }
      closeMayFollow = false;
    }
    if (!VOID_DROP.has(tag) && s[end - 1] !== "/" && RAW_TEXT_DROP.has(tag)) return out;
    pos = end + 1;
  }
}

export function htmlToMarkdown(html: string): { markdown: string; truncated: boolean } {
  if (html.length > HTML_MARKDOWN_LIMITS.inputBytes) throw new Error("The HTML is larger than allowed.");
  const s = stripUntilStable(html);

  const out: string[] = [];
  const tables: Table[] = [];
  const lists: ("ul" | "ol")[] = [];
  const counters: number[] = [];
  const links: (string | null)[] = [];
  let inline = "";
  let pre = 0;

  const sink = (): string[] | null => {
    const t = tables[tables.length - 1];
    return t?.cell ?? null;
  };
  const flush = () => {
    const text = pre ? inline : inline.replace(/[ \t\r\n]+/g, " ").trim();
    inline = "";
    if (!text) return;
    const cell = sink();
    if (cell) cell.push(text);
    else out.push(text);
  };
  const block = (marker = "") => {
    flush();
    if (sink()) return;
    if (out.length && out[out.length - 1] !== "\n\n") out.push("\n\n");
    if (marker) out.push(marker);
  };

  // A "<" and a letter with no ">" after it is not a tag: it stays as escaped
  // text, with everything after it. No ">" follows it, so none follows any
  // later "<" either: the rest is taken as text in one step, which keeps this
  // linear (re-scanning to the end from every "<" was quadratic).
  const TOKEN = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)(>|$)|([^<]+)|(<)/g;
  for (const m of s.matchAll(TOKEN)) {
    if (m[2] !== undefined && m[4] === "") {
      inline += escapeText(decodeEntities(s.slice(m.index)));
      break;
    }
    if (m[5] !== undefined || m[6] !== undefined) {
      const raw = decodeEntities(m[5] ?? "<");
      inline += escapeText(raw);
      continue;
    }
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    const attrs = m[3] ?? "";
    if (/^h[1-6]$/.test(tag)) {
      if (closing) block();
      else block(`${"#".repeat(Number(tag[1]))} `);
    } else if (tag === "br") {
      if (sink()) inline += " ";
      else {
        flush();
        out.push("  \n");
      }
    } else if (tag === "ul" || tag === "ol") {
      if (closing) {
        lists.pop();
        counters.pop();
        block();
      } else {
        block();
        lists.push(tag);
        counters.push(0);
      }
    } else if (tag === "li") {
      if (closing) flush();
      else {
        const depth = Math.max(0, lists.length - 1);
        const kind = lists[lists.length - 1] ?? "ul";
        flush();
        if (!sink()) {
          if (out.length && !out[out.length - 1].endsWith("\n")) out.push("\n");
          if (kind === "ol") counters[counters.length - 1] += 1;
          out.push(`${"  ".repeat(depth)}${kind === "ol" ? `${counters[counters.length - 1]}.` : "-"} `);
        }
      }
    } else if (tag === "table") {
      if (closing) {
        flush();
        const t = tables.pop();
        if (t) {
          if (t.row?.length) t.rows.push(t.row);
          const rows = t.rows.map((r) => r.map((c) => c.join(" ").replace(/\s+/g, " ").trim())).filter((r) => r.some(Boolean));
          const md = rows.length ? tableMarkdown(rows) : "";
          const parent = sink();
          if (parent) parent.push(rows.map((r) => r.filter(Boolean).join(" · ")).join(" / "));
          else if (md) {
            block();
            out.push(md, "\n\n");
          }
        }
      } else {
        flush();
        tables.push({ rows: [], row: null, cell: null });
      }
    } else if (tag === "tr") {
      const t = tables[tables.length - 1];
      if (!t) continue;
      flush();
      if (t.row?.length) t.rows.push(t.row);
      t.row = closing ? null : [];
      t.cell = null;
    } else if (tag === "td" || tag === "th") {
      const t = tables[tables.length - 1];
      if (!t) continue;
      flush();
      if (closing) t.cell = null;
      else {
        t.row ??= [];
        t.cell = [];
        t.row.push(t.cell);
        const span = Number(attr(attrs, "colspan") ?? "1");
        for (let i = 1; i < Math.min(Number.isFinite(span) ? span : 1, 20); i++) t.row.push([]);
      }
    } else if (tag === "a") {
      if (closing) {
        const href = links.pop();
        inline += href ? ` (${markdownHref(href)}) ` : " ";
      } else links.push(safeLink(attr(attrs, "href")));
    } else if (tag === "pre") {
      if (closing) {
        pre = Math.max(0, pre - 1);
        block();
      } else {
        block();
        pre += 1;
      }
    } else if (BLOCK.has(tag)) {
      block();
    } else if (tag === "img") {
      const alt = attr(attrs, "alt");
      if (alt) inline += ` [image: ${escapeText(alt)}] `;
    } else if (closing && (tag === "span" || tag === "label" || tag === "small" || tag === "time")) {
      // Inline boxes laid out apart on the page ("Prepared by …</span><span>Data as of …") stay apart as words.
      inline += " ";
    }
  }
  flush();
  let markdown = out
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const truncated = markdown.length > HTML_MARKDOWN_LIMITS.outputChars;
  if (truncated) markdown = `${markdown.slice(0, HTML_MARKDOWN_LIMITS.outputChars)}\n\n… (cut at ${HTML_MARKDOWN_LIMITS.outputChars.toLocaleString("en-US")} characters)`;
  return { markdown, truncated };
}
