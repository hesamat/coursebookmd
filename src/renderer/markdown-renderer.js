/**
 * MarkdownRenderer
 * Renders Markdown to HTML using markdown-it with sensible defaults.
 * External links open in a new tab.
 */
import MarkdownIt from "markdown-it";
import DOMPurify from "dompurify";
import { matchDocCard, getActiveDocCards, setActiveDocCards } from "../core/doc-cards.js";

const md = new MarkdownIt({
  html: true,
  linkify: true,
  typographer: true,
});

// Open external links in a new tab
const defaultLinkRender =
  md.renderer.rules.link_open ||
  ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));

md.renderer.rules.link_open = function (tokens, idx, options, env, self) {
  const token = tokens[idx];
  const href = token.attrGet("href") || "";
  if (/^https?:\/\/|^\/\//.test(href)) {
    token.attrSet("target", "_blank");
    token.attrSet("rel", "noopener noreferrer");
  }
  return defaultLinkRender(tokens, idx, options, env, self);
};

// ---- Mandatory headings: `## Mandatory: Title` -> <hN class="mandatory"> ----
// Adds a `mandatory` class to any h1-h6 whose title begins with "Mandatory:".
// The full title text is preserved so TOC/section-numbering stay consistent.
const defaultHeadingOpen =
  md.renderer.rules.heading_open ||
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

md.renderer.rules.heading_open = (tokens, idx, options, env, self) => {
  const open = tokens[idx];
  const inline = tokens[idx + 1];
  const title = inline ? extractInlineText(inline) : "";
  if (/^Mandatory:\s*/.test(title)) {
    open.attrSet("class", "mandatory");
  }
  annotateSourceLine(open);
  return defaultHeadingOpen(tokens, idx, options, env, self);
};

// ---- Source jump annotations ----
// Block elements carry the 1-based source line they start on so the preview
// can map a click back to the editor (see core/source-jump.js). DOMPurify
// keeps data-* attributes, and ContentEnhancer preserves <pre> attributes
// across Shiki highlighting, so the annotations survive the render pipeline.

/** Annotate a block token's opening element with its 1-based source line. */
function annotateSourceLine(token) {
  if (token.map) {
    token.attrSet("data-src-line", String(token.map[0] + 1));
  }
}

const SOURCE_BLOCK_TOKENS = [
  "paragraph_open",
  "bullet_list_open",
  "ordered_list_open",
  "list_item_open",
  "blockquote_open",
];

for (const type of SOURCE_BLOCK_TOKENS) {
  md.renderer.rules[type] = (tokens, idx, options, env, self) => {
    annotateSourceLine(tokens[idx]);
    return self.renderToken(tokens, idx, options);
  };
}

// ---- Tables: scroll inside their own box ----
// A table's columns cannot always fit a narrow viewport, and letting the
// table widen its ancestors drags a horizontal scrollbar across the whole
// page. Wrapping it in a scroll container keeps the table's full column
// layout and confines the scrolling to the table itself. The wrapper is part
// of the rendered markup (not added later by the DOM enhancer) so the live
// preview, the editor's in-place reconciliation, and the standalone export
// all build identical structure.
//
// A single-line paragraph immediately before a table that starts with
// `Table: ` (or `: `) becomes the table's <caption>; tables without one are
// rendered unchanged.
function stripTableCaptionPrefix(inline) {
  const raw = inline.content;
  if (!raw || raw.includes("\n")) return false;
  const match = raw.match(/^((?:Table:\s+|:\s+))(\S.*)$/);
  if (!match) return false;
  let prefixLength = match[1].length;
  for (const child of inline.children || []) {
    if (prefixLength <= 0) break;
    if (child.type !== "text") break;
    const take = Math.min(child.content.length, prefixLength);
    child.content = child.content.slice(take);
    prefixLength -= take;
  }
  inline.content = match[2];
  inline.children = (inline.children || []).filter(
    (child) => child.type !== "text" || child.content !== "",
  );
  return true;
}

function tableCaptionRule(state) {
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type !== "table_open" || i < 3) continue;
    const open = tokens[i - 3];
    const inline = tokens[i - 2];
    const close = tokens[i - 1];
    if (
      open.type !== "paragraph_open" ||
      inline.type !== "inline" ||
      close.type !== "paragraph_close"
    ) {
      continue;
    }
    if (!stripTableCaptionPrefix(inline)) continue;
    tokens[i].meta = { ...(tokens[i].meta || {}), captionInline: inline };
    tokens.splice(i - 3, 3);
    i -= 3;
  }
}

md.core.ruler.push("table_caption", tableCaptionRule);

md.renderer.rules.table_open = (tokens, idx, options, env, self) => {
  annotateSourceLine(tokens[idx]);
  const caption = tokens[idx].meta?.captionInline;
  const captionHtml = caption
    ? `<caption>${self.renderInline(caption.children ?? [], options, env)}</caption>`
    : "";
  return `<div class="table-scroll">${self.renderToken(tokens, idx, options)}${captionHtml}`;
};

md.renderer.rules.table_close = (tokens, idx, options, _env, self) =>
  `${self.renderToken(tokens, idx, options)}</div>`;

/** Concatenate text content of an inline token's children. */
function extractInlineText(inlineToken) {
  if (!inlineToken || !inlineToken.children) return "";
  let text = "";
  for (const child of inlineToken.children) {
    if (child.type === "text") text += child.content;
  }
  return text;
}

// ---- Indexed terms: `==term==` -> <span class="idx">term</span> ----
// Modeled on markdown-it-ins: opening `==` must not be followed by
// whitespace or another `=`, closing `==` must not be preceded by
// whitespace or followed by another `=`, and the term cannot span lines.
// `==term|alias==` renders only the term; `|`-separated aliases become extra
// index entries (core/indexed-terms.js) pointing at the same occurrence.
// Registered before "emphasis" so `=` (an emphasis-class terminator for the
// text rule) reaches this rule; code spans/fences are tokenized earlier and
// therefore never contain `.idx` markup.
function indexedTermRule(state, silent) {
  const src = state.src;
  const max = state.posMax;
  const pos = state.pos;

  if (src.charCodeAt(pos) !== 0x3d || src.charCodeAt(pos + 1) !== 0x3d) return false;
  if (src.charCodeAt(pos + 2) === 0x3d) return false;

  let close = -1;
  for (let i = pos + 2; i < max - 1; i++) {
    const ch = src.charCodeAt(i);
    if (ch === 0x0a) break; // terms are inline only
    if (ch !== 0x3d || src.charCodeAt(i + 1) !== 0x3d) continue;
    if (src.charCodeAt(i + 2) === 0x3d) {
      i++; // skip past a `===` run so it is not re-detected as a closer
      continue;
    }
    close = i;
    break;
  }
  if (close < 0) return false;

  const contentStart = pos + 2;
  const rawEnd = close;
  if (contentStart >= rawEnd) return false;

  let pipe = -1;
  for (let i = contentStart; i < rawEnd; i++) {
    if (src.charCodeAt(i) === 0x7c) {
      pipe = i;
      break;
    }
  }
  const termEnd = pipe >= 0 ? pipe : rawEnd;
  if (termEnd === contentStart) return false;
  if (/\s/.test(src[contentStart]) || /\s/.test(src[termEnd - 1])) return false;

  let aliasAttr = "";
  if (pipe >= 0) {
    aliasAttr = src
      .slice(pipe + 1, rawEnd)
      .split("|")
      .map((alias) => alias.trim())
      .filter(Boolean)
      .join("|");
  }

  if (!silent) {
    const open = state.push("indexed_term_open", "span", 1);
    open.attrSet("class", "idx");
    if (aliasAttr) open.attrSet("data-idx-alias", aliasAttr);
    const oldPosMax = state.posMax;
    state.pos = contentStart;
    state.posMax = termEnd;
    state.md.inline.tokenize(state);
    state.pos = close + 2;
    state.posMax = oldPosMax;
    state.push("indexed_term_close", "span", -1);
  } else {
    state.pos = close + 2;
  }
  return true;
}

md.inline.ruler.before("emphasis", "indexed_term", indexedTermRule);

// ---- Doc cards: `len` / `len(x)` -> local documentation chips ----
// Runs as a core rule (after inline parsing) rather than a code_inline
// renderer override so it can see whether the span already sits inside a
// link, and because core rules execute inside md.parse() — the chip is part
// of the token stream and carries data-doc-card, the id the hover layer and
// the exported viewer resolve cards by. Only top-level mentions are wrapped;
// code inside an existing link is left alone to avoid nested <a>.
function docCardLinkRule(state) {
  let inHeading = false;
  for (const token of state.tokens) {
    if (token.type === "heading_open") {
      inHeading = true;
      continue;
    }
    if (token.type === "heading_close") {
      inHeading = false;
      continue;
    }
    // Mentions inside headings stay plain code: a chip would make every
    // heading carrying a builtin mention interactive in the content flow.
    if (inHeading || token.type !== "inline" || !token.children) continue;
    const children = token.children;
    let depth = 0;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.type === "link_open") {
        depth++;
      } else if (child.type === "link_close") {
        depth = Math.max(0, depth - 1);
        continue;
      } else if (child.type !== "code_inline" || depth > 0) {
        continue;
      }
      const entry = matchDocCard(child.content);
      if (!entry) continue;
      const open = new state.Token("link_open", "a", 1);
      open.attrSet("href", entry.url);
      open.attrSet("class", "doc-card");
      open.attrSet("data-doc-card", entry.id);
      const close = new state.Token("link_close", "a", -1);
      children.splice(i, 1, open, child, close);
      i += 2;
    }
  }
}

md.core.ruler.push("doc_card_links", docCardLinkRule);

// ---- Fenced code: default renderer ----
// The default fence rule renders token attributes on the inner <code>, but
// ContentEnhancer replaces <code> when highlighting while keeping the <pre>
// attributes — so the line annotation is spliced onto the <pre> itself.
const defaultFenceRender =
  md.renderer.rules.fence ||
  ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));

md.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const open = tokens[idx];
  const html = defaultFenceRender(tokens, idx, options, env, self);
  if (!open.map) return html;
  // Preserve the full fence info-string (e.g. `d2 caption="..."`) as a data
  // attribute so ContentEnhancer can extract caption="..." metadata.
  const info = open.info || "";
  let replacement = `<pre data-src-line="${open.map[0] + 1}"`;
  if (info) {
    const escaped = md.utils.escapeHtml(info);
    replacement += ` data-info="${escaped}"`;
  }
  replacement += ">";
  return html.replace("<pre>", replacement);
};

export function renderMarkdown(markdown, { docCards } = {}) {
  if (!docCards) return md.render(markdown);
  // The exporter must render with the exact snapshot it embeds, so it passes
  // the registry in. The swap is synchronous (markdown-it render is), so no
  // concurrent render can interleave between the swap and the restore.
  const previous = getActiveDocCards();
  setActiveDocCards(docCards);
  try {
    return md.render(markdown);
  } finally {
    setActiveDocCards(previous);
  }
}

/**
 * Sanitize rendered HTML while preserving iframes and their standard
 * attributes so embedded videos, maps, and other external content work.
 *
 * Security: iframes with `srcdoc` are dangerous because DOMPurify cannot
 * sanitize the HTML inside `srcdoc`. A `srcdoc` iframe without `sandbox`
 * runs in the parent origin, so user-authored Markdown containing
 * `<iframe srcdoc="<script>...">` can execute JavaScript in the app.
 *
 * We handle this with a DOMPurify hook:
 * 1. If an iframe has `srcdoc` but no `sandbox`, force `sandbox=""`.
 *    This runs the srcdoc in a unique, locked-down origin instead of the
 *    parent's, which neutralizes the XSS while still allowing the content to
 *    render.
 * 2. We do NOT force sandbox on `src` iframes (YouTube, etc.) because an
 *    empty sandbox blocks the embedded site's scripts, breaking normal embeds.
 *    Authors who want sandboxing on `src` iframes can set it explicitly.
 *
 * @param {string} html
 * @returns {string}
 */
export function sanitizeHtml(html) {
  // Register the hook once; DOMPurify keeps a reference and deduplicates
  // hooks by name, so repeated calls are safe.
  DOMPurify.addHook("uponSanitizeElement", (node, data) => {
    if (data.tagName !== "iframe" || node.tagName !== "IFRAME") return;

    const hasSandbox = node.hasAttribute("sandbox");

    // srcdoc in the parent origin is an XSS vector. Sandbox it so it runs
    // in a unique origin instead of stripping the content entirely.
    if (node.hasAttribute("srcdoc") && !hasSandbox) {
      node.setAttribute("sandbox", "");
    }
  });

  const clean = DOMPurify.sanitize(html, {
    ADD_TAGS: ["iframe"],
    ADD_ATTR: [
      "allow",
      "allowfullscreen",
      "frameborder",
      "height",
      "loading",
      "name",
      "referrerpolicy",
      "sandbox",
      "scrolling",
      "srcdoc",
      "src",
      "width",
    ],
  });

  // Remove the hook so it doesn't affect other DOMPurify calls (e.g. tests).
  DOMPurify.removeHook("uponSanitizeElement");

  return clean;
}

/**
 * Sanitize an SVG string while preserving the structure needed for
 * inline diagrams (CSS variables in attributes, inline styles, etc.).
 *
 * This uses DOMPurify's SVG profile and keeps the output as a string for
 * insertion into the DOM. Event handlers, scripts, `<style>` blocks, and
 * dangerous URLs are stripped, but the SVG shape and safe attributes remain.
 *
 * @param {string} svg
 * @returns {string}
 */
export function sanitizeSvg(svg) {
  return DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true },
    ADD_TAGS: ["use"],
    ADD_ATTR: ["xlink:href", "target"],
    FORBID_TAGS: ["style"],
  });
}

export { md };
