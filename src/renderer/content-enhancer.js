/**
 * ContentEnhancer
 * Enhances rendered HTML with Shiki syntax highlighting, KaTeX math,
 * D2 diagrams, and raw SVG diagrams.
 *
 * Shiki produces <pre><code> with inline styles — no theme CSS needed.
 * D2 and SVG code fences are converted to diagram containers before Shiki
 * sees them, then rendered to inline SVG.
 * The theme is chosen based on the active document theme (light/dark).
 */
import { codeToHtml } from "shiki";
import { normalizeCodeLanguage } from "../core/utils.js";
import { icon, iconFromNode } from "../core/icon.js";
import { ADMONITION_EXTRA_ICONS } from "./admonition-icons.js";
import { sanitizeSvg } from "./markdown-renderer.js";
import {
  createEditButton,
  createRunButton,
  currentCodeSource,
  enterEditMode,
  ensureInputPanel,
  ensureStagePanel,
  exitEditMode,
  hasStdinSeed,
  isEditing,
  isRunnableCodeBlock,
  isStageCodeBlock,
  schedulePythonWarm,
  setEditHighlighter,
} from "./code-run-ui.js";

const SHIKI_THEMES = {
  light: "github-light",
  dark: "github-dark",
};

// Languages Shiki should load. Shiki uses WASM-based TextMate grammars.
// These are bundled at build time by the shiki package.
const SHIKI_LANGS = [
  "javascript",
  "typescript",
  "python",
  "bash",
  "json",
  "yaml",
  "markdown",
  "html",
  "css",
  "sql",
  "rust",
  "go",
  "java",
  "ruby",
  "php",
  "swift",
  "kotlin",
  "c",
  "cpp",
  "docker",
  "diff",
  "shell",
  "powershell",
];

// Diagram code-fence languages and their container classes.
const DIAGRAM_TYPES = [
  { lang: "d2", className: "d2-diagram" },
  { lang: "svg", className: "svg-diagram" },
];

// D2 theme ID. 0 is the default light "Neutral" theme.
const D2_THEME_LIGHT = 0;

const COPY_BUTTON_TIMEOUT_MS = 2000;

let d2Instance = null;
let d2SaltCounter = 0;

// ---- Shiki ----

/**
 * Get the current document theme (light/dark).
 * @returns {"light"|"dark"}
 */
function getCurrentTheme() {
  return document.documentElement.getAttribute("data-theme") === "dark"
    ? "dark"
    : "light";
}

/**
 * Highlight a single code block using Shiki.
 * Returns the highlighted HTML string, or null if highlighting fails.
 * @param {string} code - The raw source code.
 * @param {string} lang - The language identifier.
 * @param {"light"|"dark"} theme - Which Shiki theme to use.
 * @param {object} [opts]
 * @param {boolean} [opts.dualTheme] - Bake both themes as CSS variables so a
 *   `[data-theme="dark"]` CSS override can switch colors without
 *   re-highlighting. Used by the standalone HTML export.
 * @returns {Promise<string|null>}
 */
async function highlightCode(code, lang, theme, { dualTheme = false } = {}) {
  try {
    const normalized = normalizeCodeLanguage(lang);
    // Shiki uses different names for some languages
    const shikiLang = SHIKI_LANGS.includes(normalized) ? normalized : "text";
    if (dualTheme) {
      return await codeToHtml(code, {
        lang: shikiLang,
        themes: { light: SHIKI_THEMES.light, dark: SHIKI_THEMES.dark },
        defaultColor: "light",
      });
    }
    return await codeToHtml(code, {
      lang: shikiLang,
      theme: SHIKI_THEMES[theme],
    });
  } catch {
    return null;
  }
}

// Edit-mode overlay highlighting: code-run-ui stays Shiki-free so the
// export runtime bundle doesn't grow, and the app injects the tokenizer here.
// The exported viewer has no Shiki and keeps plain-text editing.
setEditHighlighter((source, lang) =>
  highlightCode(source, lang, getCurrentTheme(), { dualTheme: false }),
);

/**
 * Replace all <pre><code> blocks in rootEl with Shiki-highlighted HTML.
 * Diagram code blocks are skipped (they were converted to divs earlier).
 *
 * On first pass, the original source and language are stored as
 * data-source / data-lang attributes on the <pre> so that re-highlighting
 * (on theme switch) can recover them without parsing token spans.
 * @param {HTMLElement} rootEl
 * @param {object} [opts]
 * @param {boolean} [opts.dualTheme] - Bake light and dark theme colors as CSS
 *   variables (see highlightCode), so the dark theme re-skins them in CSS.
 */
async function highlightCodeBlocks(rootEl, { dualTheme = false } = {}) {
  const theme = getCurrentTheme();

  // Select all <pre> that contain a <code> child.
  // This catches both raw markdown-it output and already-highlighted Shiki blocks.
  const pres = Array.from(rootEl.querySelectorAll("pre"));

  for (const pre of pres) {
    const codeEl = pre.querySelector(":scope > code");
    if (!codeEl) continue;

    // Skip diagram blocks (they've been converted to divs by now, but guard anyway)
    if (pre.closest(".d2-diagram, .svg-diagram")) continue;
    // The edit overlay's token layer is a generated <pre> managed by
    // code-run-ui; processing it would restyle it as a code block and bolt
    // copy chrome into the middle of the editor.
    if (pre.closest(".code-edit-highlight")) continue;

    // Check if this pre was already highlighted by Shiki (has data-source)
    const hasData = pre.hasAttribute("data-source");
    let source, lang;

    if (hasData) {
      // Re-highlight: recover source and lang from data attributes
      source = pre.getAttribute("data-source") || "";
      lang = pre.getAttribute("data-lang") || "text";
    } else {
      // First pass: extract from the raw <code> element
      const className = codeEl.className || "";
      const match = className.match(/(?:lang|language)-(\S+)/);
      lang = match ? match[1] : "text";
      source = codeEl.textContent || "";
    }

    if (source.trim() === "") continue;

    // Terminal-style fences (bash/shell/sh) get the "$" prompt via the
    // command class, but follow the app theme like every other block.
    const normalized = normalizeCodeLanguage(lang);
    const isCommand = normalized === "bash";

    const highlighted = await highlightCode(source, lang, theme, { dualTheme });
    if (!highlighted) continue;

    // Parse the Shiki HTML and replace the <pre>
    const temp = document.createElement("template");
    temp.innerHTML = highlighted;
    const newPre = temp.content.querySelector("pre");
    if (newPre) {
      // Store source and lang for future re-highlighting
      newPre.setAttribute("data-source", source);
      newPre.setAttribute("data-lang", lang);

      // Tag terminal command blocks for CSS prompt styling
      if (isCommand) newPre.classList.add("command");

      // Preserve any data attributes from the original pre (except class)
      for (const attr of Array.from(pre.attributes)) {
        if (
          attr.name === "class" ||
          attr.name === "data-source" ||
          attr.name === "data-lang"
        ) {
          continue;
        }
        if (!newPre.hasAttribute(attr.name)) {
          newPre.setAttribute(attr.name, attr.value);
        }
      }

      // Preserve the copy, run, and edit buttons if they exist. The output
      // panel lives outside the pre, so it survives the swap on its own.
      // An open editor moves too: its draft re-opens on the new pre.
      const existingCopyBtn = pre.querySelector(".code-copy-button");
      const existingRunBtn = pre.querySelector(".code-run-button");
      const existingEditBtn = pre.querySelector(".code-edit-button");
      // The provided-input strip lives inside the card (first child);
      // carry it over so its lines/state survive a theme re-highlight.
      const existingInputPanel = pre.querySelector(":scope > .code-input-panel");
      const editingDraft = isEditing(pre) ? currentCodeSource(pre) : null;
      // Close the old session so its pending highlight timer dies with the
      // replaced pre; the draft re-opens on the new one below.
      if (editingDraft !== null) exitEditMode(pre);
      pre.replaceWith(newPre);
      if (existingInputPanel) newPre.prepend(existingInputPanel);
      if (existingCopyBtn) {
        newPre.classList.add("has-copy-button");
        newPre.appendChild(existingCopyBtn);
      }
      if (existingRunBtn) {
        newPre.classList.add("has-run-button");
        newPre.appendChild(existingRunBtn);
      }
      if (existingEditBtn) {
        newPre.classList.add("has-edit-button");
        newPre.appendChild(existingEditBtn);
      }
      if (editingDraft !== null) {
        enterEditMode(newPre, { initialValue: editingDraft });
      }
    }
  }
}

// ---- Copy button helpers ----

/**
 * Copy what the reader sees: the live draft while the block is in edit
 * mode, the fence source otherwise. The highlighted DOM is a
 * token-decorated rendering of the code, so pasted code must come from the
 * untouched data-source copy.
 */
function codeSourceText(codeEl) {
  const pre = codeEl.closest("pre");
  return (pre && currentCodeSource(pre)) || codeEl.textContent || "";
}

async function copyTextToClipboard(text) {
  if (
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function" &&
    window.isSecureContext
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to execCommand
    }
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "readonly");
  textarea.setAttribute("aria-hidden", "true");
  textarea.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
  document.body.appendChild(textarea);
  textarea.select();

  let success = false;
  try {
    success = document.execCommand("copy");
  } catch {
    // non-fatal
  }

  document.body.removeChild(textarea);
  return success;
}

function setCopyButtonIcon(button, iconName) {
  const oldSvg = button.querySelector("svg");
  if (oldSvg) oldSvg.remove();
  const newIcon = icon(iconName, { size: "sm" });
  if (newIcon) button.appendChild(newIcon);
}

function resetCopyButton(button) {
  button.classList.remove("is-copied", "is-copy-failed");
  button.setAttribute("aria-label", "Copy code to clipboard");
  button.setAttribute("title", "Copy");
  setCopyButtonIcon(button, "copy");
}

async function onCopyButtonClick(button, _label, codeEl) {
  const text = codeSourceText(codeEl);
  let success;
  try {
    success = await copyTextToClipboard(text);
  } catch {
    success = false;
  }

  if (success) {
    button.classList.add("is-copied");
    button.setAttribute("aria-label", "Copied");
    button.setAttribute("title", "Copied");
    setCopyButtonIcon(button, "clipboard-check");
  } else {
    button.classList.add("is-copy-failed");
    button.setAttribute("aria-label", "Copy failed");
    button.setAttribute("title", "Copy failed");
    setCopyButtonIcon(button, "clipboard-x");
  }

  // Clear any pending reset so rapid clicks don't race each other
  if (button._copyResetTimer) clearTimeout(button._copyResetTimer);
  button._copyResetTimer = setTimeout(
    () => resetCopyButton(button),
    COPY_BUTTON_TIMEOUT_MS,
  );
}

function createCopyButton() {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "code-copy-button";
  button.setAttribute("aria-label", "Copy code to clipboard");
  button.setAttribute("title", "Copy");

  const copyIcon = icon("copy", { size: "sm" });
  if (copyIcon) button.appendChild(copyIcon);

  button.addEventListener("click", (e) => {
    e.preventDefault();
    // Resolve at click time: the re-highlight swap moves this button onto a
    // fresh <pre>, so the code element it was created for may be detached.
    const pre = button.closest("pre");
    const codeEl = pre?.querySelector(":scope > code");
    if (!codeEl) return;
    onCopyButtonClick(button, null, codeEl);
  });
  return button;
}

// Pure DOM transforms exported for unit testing.
export const __test = {
  enhanceBlockquotes,
  addFigureCaptions,
  addDiagramCaptions,
  numberFigureCaptions,
  labelTryItYourselfPrompts,
  classifyTableImages,
  setTableHeaderScopes,
  convertDiagramCodeBlocks,
  normalizeDiagramHeight,
};

/** Table-cell images at or below this natural size are symbols, not photos. */
const TABLE_SYMBOL_MAX_PX = 256;

/**
 * Give Markdown table headers an explicit association with their column (or
 * row, for a body header) so screen readers and tagged PDF can identify the
 * header cells without guessing.
 * @param {ParentNode} rootEl
 */
function setTableHeaderScopes(rootEl) {
  const tables = rootEl.matches?.("table")
    ? [rootEl]
    : Array.from(rootEl.querySelectorAll("table"));
  for (const table of tables) {
    const firstRow = table.rows?.[0] ?? table.querySelector("tr");
    for (const th of table.querySelectorAll("th")) {
      if (th.hasAttribute("scope")) continue;
      if (th.closest("thead")) {
        th.setAttribute("scope", "col");
        continue;
      }
      const row = th.closest("tr");
      if (!row) continue;
      const cells = Array.from(row.cells ?? row.children).filter(
        (cell) => cell.tagName === "TH" || cell.tagName === "TD",
      );
      if (cells.length === 0) continue;
      // A first row made entirely of header cells (e.g. raw HTML where
      // browsers insert the wrapper tbody) is a column-heading row.
      if (row === firstRow && cells.every((cell) => cell.tagName === "TH")) {
        th.setAttribute("scope", "col");
        continue;
      }
      // Header cells sharing a row with data cells are row headers.
      if (cells.some((cell) => cell.tagName === "TD")) {
        th.setAttribute("scope", "row");
      }
      // Ambiguous all-header rows outside thead are left unset.
    }
  }
}

/**
 * The table-image CSS turns every cell image into a full-width, cover-cropped
 * photo thumbnail so rows of photos line up. Small symbol/glyph artwork
 * (flowchart markers and the like) becomes abstract bars under that
 * treatment, so tag it with `table-img-symbol` for the CSS to render at its
 * natural size instead. Local coursebooks rewrite image srcs to blob URLs
 * after this pass, which reloads the image — hence the load listener.
 * @param {ParentNode} rootEl
 */
function classifyTableImages(rootEl) {
  const imgs = rootEl.querySelectorAll("table th img, table td img");
  for (const img of imgs) {
    const classify = () => {
      // SVGs are line-art at any intrinsic size; small rasters are symbols.
      // dataset.localAsset preserves the source path after the local-asset
      // pass swaps it for a filename-less blob URL, and the export inlines
      // images as data URIs that no longer carry a .svg name.
      const source = img.dataset.localAsset || img.currentSrc || img.src || "";
      const isSvg =
        source.startsWith("data:image/svg") || source.split(/[?#]/)[0].endsWith(".svg");
      const small =
        img.naturalWidth > 0 &&
        img.naturalHeight > 0 &&
        img.naturalWidth <= TABLE_SYMBOL_MAX_PX &&
        img.naturalHeight <= TABLE_SYMBOL_MAX_PX;
      img.classList.toggle("table-img-symbol", isSvg || small);
    };
    if (img.complete) classify();
    img.addEventListener("load", classify);
  }
}

function addCopyButtonsToCodeBlocks(rootEl) {
  if (!rootEl) return;
  const pres = rootEl.querySelectorAll("pre");
  for (const pre of pres) {
    if (pre.querySelector(".code-copy-button")) continue;
    const codeEl = pre.querySelector(":scope > code");
    if (!codeEl) continue;
    // Skip diagram blocks (they've been converted to divs by now)
    if (pre.closest(".d2-diagram, .svg-diagram")) continue;
    // Token layers inside an open editor are chrome-free visuals; a copy
    // button appended there renders in the middle of the editing surface.
    if (pre.closest(".code-edit-highlight")) continue;
    if ((codeEl.textContent || "").trim() === "") continue;
    pre.classList.add("has-copy-button");
    pre.appendChild(createCopyButton());
    // Runnable blocks (python/javascript) also get run and edit buttons.
    // Seeded blocks are fixed worked examples: no edit button, because
    // the author's example input is paired with the pristine code.
    if (isRunnableCodeBlock(pre)) {
      pre.classList.add("has-run-button");
      if (!pre.querySelector(".code-run-button")) {
        pre.appendChild(createRunButton());
      }
      if (!hasStdinSeed(pre)) {
        pre.classList.add("has-edit-button");
        if (!pre.querySelector(".code-edit-button")) {
          pre.appendChild(createEditButton(pre));
        }
      }
    }
    // Seeded blocks show their provided-input panel up front, like the
    // turtle stage below; unseeded input blocks reveal it on first Run.
    if (hasStdinSeed(pre) && isRunnableCodeBlock(pre)) ensureInputPanel(pre);
    // Turtle stage blocks also get their drawing surface under the code.
    if (isStageCodeBlock(pre)) ensureStagePanel(pre);
  }
}

// ---- Callout blockquotes ----
// A blockquote whose first paragraph starts with a bold label carrying
// parenthetical attributes — `**Heads up (icon=flame, color=amber):**` —
// becomes a callout. Plain bold labels stay regular blockquotes. `**Quote:**`
// is the one built-in: it keeps its serif voice and attribution handling.

const QUOTE_LABEL = "quote";

// Authors pick a hue with a named preset via the label, e.g.
// `**Heads up (color=teal):**`. Presets point at CSS variables so both themes
// keep tuned values.
const ADMONITION_COLOR_PRESETS = Object.freeze({
  blue: "var(--admonition-note)",
  amber: "var(--admonition-warning)",
  green: "var(--admonition-tip)",
  red: "var(--admonition-caution)",
  pink: "var(--admonition-fun-fact)",
  violet: "var(--admonition-violet)",
  teal: "var(--admonition-teal)",
  gray: "var(--content-color-slate)",
});

const ADMONITION_LABEL_RE = /^([a-z][a-z ]*?)\s*(?:\(([^)]*)\))?:?$/i;

// Attr tokens are key=value pairs; quoted values keep spaces (`by="Ada Lovelace"`).
const ADMONITION_ATTR_RE = /([a-zA-Z]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s,]+))/g;

/**
 * Parse the parenthetical attribute string of a callout label
 * (`icon=flame, color=amber`). Unknown keys and values are ignored so a
 * typo degrades to the neutral defaults instead of breaking the callout.
 * Values may be quoted to keep spaces (`by="Ada Lovelace"`); unquoted values
 * are single tokens.
 * @param {string} [raw] - Text between the parentheses.
 * @returns {{icon?: string, color?: string, by?: string}}
 */
function parseAdmonitionAttrs(raw) {
  const attrs = {};
  if (!raw) return attrs;
  // The typographer turns straight quotes into curly ones before this runs;
  // normalize so quoted values survive (by="Marie Curie").
  const normalized = raw.replace(/[\u201C\u201D]/g, '"').replace(/[\u2018\u2019]/g, "'");
  for (const match of normalized.matchAll(ADMONITION_ATTR_RE)) {
    const key = match[1].toLowerCase();
    const value = (match[2] ?? match[3] ?? match[4] ?? "").trim();
    if (!value) continue;
    if (key === "icon" && /^[a-z][a-z-]{1,39}$/.test(value.toLowerCase())) {
      attrs.icon = value.toLowerCase();
    } else if (key === "color" && ADMONITION_COLOR_PRESETS[value.toLowerCase()]) {
      attrs.color = value.toLowerCase();
    } else if (key === "by" && value.length <= 80) {
      attrs.by = value;
    }
  }
  return attrs;
}

/**
 * Detect callout blockquotes: the first paragraph starts with a bold label
 * that carries parenthetical attributes — `**Heads up (icon=flame,
 * color=amber):**` — choosing a curated icon and a named color preset;
 * unknown values fall back to a neutral look. Labels without attributes stay
 * regular blockquotes. A title row (icon + label) is prepended and the
 * leading strong is consumed by it; remaining content stays in its
 * paragraphs. A `**Quote:**` label is the one built-in callout and keeps the
 * serif voice; it names its author through `by="..."` in the label
 * attributes, or via an em-dash or italic-only author paragraph.
 * @param {HTMLElement} rootEl
 */
function enhanceBlockquotes(rootEl) {
  if (!rootEl) return;
  const blockquotes = rootEl.querySelectorAll("blockquote");
  for (const bq of blockquotes) {
    if (bq.dataset.admonition) continue;
    const firstP = bq.querySelector("p");
    if (!firstP) continue;
    const firstChild = firstP.firstChild;
    if (!firstChild || firstChild.nodeName !== "STRONG") continue;
    const text = (firstChild.textContent || "").trim();
    const match = text.match(ADMONITION_LABEL_RE);
    if (!match) continue;
    // The label words are case-insensitive; the attribute string keeps its
    // original case so by= author names don't lose their capitals.
    const label = match[1].toLowerCase().replace(/\s+/g, " ").trim();
    if (!label) continue;
    const attrs = parseAdmonitionAttrs(match[2]);
    const isQuote = label === QUOTE_LABEL;
    // Callouts are opt-in: without attributes a bold label stays a plain
    // blockquote, so existing books are not silently restyled.
    if (!isQuote && !attrs.icon && !attrs.color) continue;

    const kind = isQuote ? "quote" : "custom";
    bq.classList.add("admonition", `admonition-${kind}`);
    bq.dataset.admonition = kind;
    bq.dataset.admonitionLabel = label;

    const title = document.createElement("div");
    title.className = "admonition-title";
    let titleIcon = null;
    if (attrs.icon) {
      const extra = ADMONITION_EXTRA_ICONS[attrs.icon];
      titleIcon = extra
        ? iconFromNode(extra, { size: "md" })
        : icon(attrs.icon, { size: "md" });
    } else if (isQuote) {
      titleIcon = icon("quote", { size: "md" });
    }
    if (titleIcon) title.appendChild(titleIcon);
    const titleText = document.createElement("span");
    titleText.className = "admonition-title-text";
    titleText.textContent = label
      .split(" ")
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ");
    title.appendChild(titleText);
    bq.insertBefore(title, bq.firstChild);

    if (attrs.color) {
      bq.style.setProperty("--admonition-color", ADMONITION_COLOR_PRESETS[attrs.color]);
    }

    firstChild.remove();
    if (firstP.children.length === 0 && !firstP.textContent.trim()) firstP.remove();

    if (isQuote) {
      // Author line: an em-dash/en-dash/hyphen paragraph, or one wrapped
      // entirely in italics (`> *Marie Curie*`) — both keyboard-friendly.
      for (const p of bq.querySelectorAll("p")) {
        const isDashLine = /^[—–-]\s*\S/.test(p.textContent.trim());
        const isItalicLine =
          p.children.length === 1 &&
          p.firstElementChild.tagName === "EM" &&
          p.textContent.trim() === p.firstElementChild.textContent.trim();
        if (isDashLine || isItalicLine) p.classList.add("admonition-cite");
      }
      if (attrs.by) {
        const cite = document.createElement("p");
        cite.className = "admonition-cite";
        cite.textContent = `— ${attrs.by}`;
        bq.appendChild(cite);
      }
    }

    // The label chip overhangs the frame by half its height, so a callout
    // pushed to a page top would get its label chopped by the page break.
    // The wrapper owns that overhang band; the exporter's print styles give
    // it height and keep the unit whole across breaks. On screen it is an
    // unstyled div the blockquote's margins collapse through.
    const wrap = document.createElement("div");
    wrap.className = "admonition-wrap";
    bq.replaceWith(wrap);
    wrap.appendChild(bq);
  }
}

// ---- Try It Yourself prompt labels ----

function normalizedInlineText(value) {
  return (value || "").trim().replace(/\s+/g, " ");
}

function chapterNumberForScope(scope) {
  const ordinal = normalizedInlineText(scope?.dataset?.chapterOrdinal);
  if (/^\d+$/.test(ordinal)) return ordinal;
  const heading = scope?.querySelector?.("h1");
  const number = normalizedInlineText(
    heading?.querySelector(".heading-number")?.textContent,
  );
  return /^\d+$/.test(number) ? number : "";
}

function answerTitleFor(details) {
  if (!details) return "";
  const label = normalizedInlineText(details.getAttribute("data-answer-label"));
  if (label) {
    return label.replace(/^answer\b[:\s-]*/i, "").trim() || label;
  }
  const summary = normalizedInlineText(
    details.querySelector(":scope > summary")?.textContent,
  );
  if (
    summary &&
    !/^(?:(?:show|reveal|view|see|check)\s+)?(?:the\s+)?answer\s*[.:]?$/i.test(summary)
  ) {
    return summary;
  }
  return "";
}

/**
 * Pair Try It Yourself callouts with their adjacent answer reveal, numbering
 * them per chapter and adding the answer's title to both. The number/title
 * stays in the prompt in every view; answer cards reuse the same label in
 * the PDF answers section.
 * @param {HTMLElement} rootEl
 */
function labelTryItYourselfPrompts(rootEl) {
  if (!rootEl) return;
  const scopes = rootEl.matches?.(".coursebook-section")
    ? [rootEl]
    : Array.from(rootEl.querySelectorAll(".coursebook-section"));
  const targets = scopes.length > 0 ? scopes : [rootEl];

  for (const scope of targets) {
    // Clear labels from any prior pass so a reveal that lost its paired
    // prompt falls back to the normal Answer label instead of keeping stale
    // prompt numbering.
    for (const answer of scope.querySelectorAll("details.answer-reveal")) {
      delete answer.dataset.promptLabel;
    }
    const chapter = chapterNumberForScope(scope);
    let index = 0;
    for (const bq of scope.querySelectorAll("blockquote.admonition")) {
      if (bq.dataset.admonitionLabel !== "try it yourself") continue;
      index++;
      const wrapper = bq.closest(".admonition-wrap") || bq;
      const next = wrapper.nextElementSibling;
      const answer = next?.matches?.("details.answer-reveal") ? next : null;
      const title = answer ? answerTitleFor(answer) : "";
      const number = chapter ? `${chapter}.${index}` : String(index);
      const label = `Try It Yourself ${number}${title ? ` — ${title}` : ""}`;
      const titleText = bq.querySelector(".admonition-title-text");
      if (titleText && titleText.textContent !== label) {
        titleText.textContent = label;
      }
      if (answer && answer.dataset.promptLabel !== label) {
        answer.dataset.promptLabel = label;
      }
    }
  }
}

// ---- Figure captions ----

/**
 * Wrap standalone block images that have an alt text in <figure> with a
 * numbered <figcaption> ("Figure 1.", "Figure 2.", ...). Numbering is
 * sequential within each chapter and resets at every coursebook section.
 *
 * The source Markdown still requires descriptive alt text; the rendered image
 * clears its alt attribute because the generated figcaption carries that same
 * description, so assistive tech announces it once.
 *
 * A "block image" is an <img> that is the sole content of its parent <p>.
 * Inline images (logos, icons, images mixed with text) are left alone.
 * @param {HTMLElement} rootEl
 */
function addFigureCaptions(rootEl) {
  if (!rootEl) return;
  const imgs = rootEl.querySelectorAll("img");
  for (const img of imgs) {
    if (img.closest("figure")) continue; // already wrapped
    const alt = (img.alt || "").trim();
    if (!alt) continue; // no caption text -> not a figure
    const parent = img.parentElement;
    if (!parent || parent.tagName !== "P") continue;
    // Only wrap when the image is the sole non-empty child of the paragraph.
    const siblings = Array.from(parent.childNodes).filter(
      (n) => n.nodeType !== 3 || (n.textContent || "").trim() !== "",
    );
    if (siblings.length !== 1 || siblings[0] !== img) continue;

    const figure = document.createElement("figure");
    figure.className = "figure";
    figure.dataset.generatedCaption = "";
    figure.dataset.captionText = alt;
    // The wrapped <p> may carry a data-src-line source annotation (see
    // markdown-renderer.js); move it to the figure so source jumps resolve.
    if (parent.dataset.srcLine !== undefined) {
      figure.setAttribute("data-src-line", parent.dataset.srcLine);
    }
    parent.replaceWith(figure);
    figure.appendChild(img);
    img.setAttribute("alt", "");
    const caption = document.createElement("figcaption");
    caption.className = "figure-caption";
    figure.appendChild(caption);
  }
  numberFigureCaptions(rootEl);
}

// ---- Diagram captions ----

/**
 * Wrap D2 and SVG diagram containers in <figure> with numbered captions.
 * The caption text comes from the `data-caption` attribute on the diagram div.
 * Numbering is shared with image figures and resets for each chapter.
 *
 * @param {HTMLElement} rootEl
 */
function addDiagramCaptions(rootEl) {
  if (!rootEl) return;
  const diagrams = rootEl.querySelectorAll(".d2-diagram, .svg-diagram");
  for (const diagram of diagrams) {
    if (diagram.closest("figure")) continue;
    const caption = diagram.getAttribute("data-caption");
    if (!caption) continue; // no caption text -> skip
    const figure = document.createElement("figure");
    figure.className = "figure";
    figure.dataset.generatedCaption = "";
    diagram.parentNode.insertBefore(figure, diagram);
    diagram.parentNode.removeChild(diagram);
    figure.appendChild(diagram);
    const captionEl = document.createElement("figcaption");
    captionEl.className = "figure-caption";
    figure.appendChild(captionEl);
  }
  numberFigureCaptions(rootEl);
}

let figureCaptionIdCounter = 0;

function uniqueFigureId(prefix, usedIds) {
  let id;
  do {
    figureCaptionIdCounter += 1;
    id = `${prefix}-${figureCaptionIdCounter}`;
  } while (usedIds?.has(id) || document.getElementById(id));
  usedIds?.add(id);
  return id;
}

function ensureFigureCaptionId(caption, usedIds) {
  if (caption.id) {
    usedIds?.add(caption.id);
    return caption.id;
  }
  caption.id = uniqueFigureId("figure-caption", usedIds);
  return caption.id;
}

function syncDiagramDescription(figure, diagram, svg, captionId, usedIds) {
  const description = (diagram.dataset.description || "").trim();
  let descriptionEl = figure.querySelector(":scope > .diagram-description");
  if (!description) {
    const oldId = descriptionEl?.id;
    descriptionEl?.remove();
    if (oldId && svg.getAttribute("aria-describedby") === oldId) {
      svg.removeAttribute("aria-describedby");
    }
    return;
  }
  if (!descriptionEl) {
    descriptionEl = document.createElement("p");
    descriptionEl.className = "diagram-description";
    descriptionEl.hidden = true;
    figure.appendChild(descriptionEl);
  }
  if (!descriptionEl.id) {
    descriptionEl.id = uniqueFigureId(`${captionId}-description`, usedIds);
  }
  if (descriptionEl.textContent !== description) {
    descriptionEl.textContent = description;
  }
  svg.setAttribute("aria-describedby", descriptionEl.id);
}

function numberFigureCaptions(rootEl) {
  if (!rootEl) return;
  const sections = rootEl.matches?.(".coursebook-section")
    ? [rootEl]
    : Array.from(rootEl.querySelectorAll(".coursebook-section"));
  const scopes = sections.length > 0 ? sections : [rootEl];
  // Detached export containers are not reachable via document.getElementById,
  // so reserve every authored id in the root before minting figure ids.
  const usedIds = new Set(Array.from(rootEl.querySelectorAll("[id]"), (el) => el.id));

  for (const scope of scopes) {
    const figures = scope.querySelectorAll("figure.figure[data-generated-caption]");
    let figureNumber = 0;
    for (const figure of figures) {
      const caption = figure.querySelector(":scope > figcaption.figure-caption");
      const image = figure.querySelector(":scope > img");
      const diagram = figure.querySelector(":scope > .d2-diagram, :scope > .svg-diagram");
      const text = image
        ? (figure.dataset.captionText ?? image.alt ?? "").trim()
        : diagram?.dataset.caption;
      if (!caption || !text) continue;
      figureNumber++;
      caption.textContent = `Figure ${figureNumber}. ${text}`;
      const captionId = ensureFigureCaptionId(caption, usedIds);
      if (diagram) {
        const svg = diagram.querySelector(":scope > svg");
        if (svg) {
          svg.setAttribute("role", "img");
          svg.setAttribute("aria-labelledby", captionId);
          svg.removeAttribute("aria-label");
          syncDiagramDescription(figure, diagram, svg, captionId, usedIds);
        }
      }
    }
  }
}

// ---- KaTeX ----

async function ensureKatex() {
  if (window.renderMathInElement) return;
  await import("katex/dist/katex.min.css");
  const katexMod = await import("katex");
  window.katex = katexMod.default || katexMod;
  const autoRender = await import("katex/contrib/auto-render");
  window.renderMathInElement =
    autoRender.renderMathInElement ||
    autoRender.default?.renderMathInElement ||
    autoRender.default;
}

// ---- Diagrams ----

/**
 * Read a quoted or unquoted attribute from a fence info-string.
 * @param {string} info
 * @param {string} name
 */
function readFenceAttribute(info, name) {
  const match = info.match(new RegExp(`\\b${name}\\s*=\\s*(?:(["'])(.*?)\\1|(\\S+))`));
  if (!match) return "";
  return match[2] !== undefined ? match[2] : match[3];
}

/**
 * Convert D2 and SVG code blocks to diagram containers before Shiki
 * highlighting runs, so they are not rendered as source code.
 * @param {HTMLElement} rootEl
 */
function convertDiagramCodeBlocks(rootEl) {
  for (const { lang, className } of DIAGRAM_TYPES) {
    const nodes = rootEl.querySelectorAll(
      `pre code.language-${lang}, pre code.lang-${lang}`,
    );
    for (const codeEl of nodes) {
      const pre = codeEl.parentElement;
      if (pre?.tagName !== "PRE") continue;
      const source = codeEl.textContent?.trim();
      if (!source) continue;
      // Extract info-string (fence metadata) like caption="...".
      const info = pre.getAttribute("data-info") || "";
      const caption = readFenceAttribute(info, "caption");
      const description = readFenceAttribute(info, "description");
      const div = document.createElement("div");
      div.className = className;
      div.setAttribute("data-source", source);
      if (caption) div.setAttribute("data-caption", caption);
      if (description) div.setAttribute("data-description", description);
      // height=<len> overrides the diagram cap (--diagram-max-height) for
      // this fence; the custom property inherits to the svg. Bare numbers
      // are pixels, other CSS lengths pass through, "none" lifts the cap,
      // and quotes are allowed. Unrecognized values keep the default cap.
      const heightMatch = info.match(
        /(?:^|\s)height\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/,
      );
      if (heightMatch) {
        const value = heightMatch[1] ?? heightMatch[2] ?? heightMatch[3];
        const cap = normalizeDiagramHeight(value);
        if (cap) div.style.setProperty("--diagram-max-height", cap);
      }
      pre.replaceWith(div);
    }
  }
}

/** CSS lengths the fence height= option accepts, plus bare numbers and none. */
const DIAGRAM_HEIGHT_RE =
  /^(?:\d+(?:\.\d+)?(?:px|%|vh|vw|vmin|vmax|em|rem|ch|ex|svh|lvh|dvh)|none)$/;

/**
 * Normalize a fence height= value to a max-height for --diagram-max-height:
 * bare numbers become pixels, "none" passes through, anything unrecognized
 * returns null so the diagram keeps the default cap (a bogus custom property
 * would make max-height resolve to unset, i.e. no cap at all).
 * @param {string} value
 * @returns {string|null}
 */
function normalizeDiagramHeight(value) {
  if (/^\d+(\.\d+)?$/.test(value)) return `${value}px`;
  return DIAGRAM_HEIGHT_RE.test(value) ? value : null;
}

/**
 * Show a rendering error inside a diagram container.
 * @param {HTMLElement} el
 * @param {Error} error
 */
function showDiagramError(el, error) {
  el.textContent = "";
  const alert = document.createElement("div");
  alert.className = "diagram-error";
  alert.textContent = error.message || "Diagram rendering failed";
  el.appendChild(alert);
}

/**
 * Give a rendered diagram's root svg its natural size as width/height
 * attributes. D2's outer wrapper carries only a viewBox, and a viewBox-only
 * svg has no intrinsic size, so it stretches to the container's full width
 * and blows up small diagrams; with explicit dimensions the CSS max-width
 * only ever downscales. D2 nests the themed svg inside the wrapper — making
 * it fill the wrapper keeps the pair scaling as one unit (media-zoom moves
 * the inner svg into its overlay and sizes it there itself).
 * @param {HTMLElement} el
 */
function normalizeDiagramSvg(el) {
  const svg = el.querySelector(":scope > svg");
  if (!svg) return;
  const [, , w, h] = (svg.getAttribute("viewBox") || "").split(/[\s,]+/).map(Number);
  if (!svg.getAttribute("width") && w > 0 && h > 0) {
    svg.setAttribute("width", String(w));
    svg.setAttribute("height", String(h));
  }
  // Only D2 nests a wrapper (its themed svg is classed d2-svg); a raw svg
  // fence may nest svgs intentionally and keeps the author's dimensions.
  const nested = svg.querySelector(":scope > svg.d2-svg");
  if (nested) {
    nested.setAttribute("width", "100%");
    nested.setAttribute("height", "100%");
  }
}

async function ensureD2() {
  if (d2Instance) return d2Instance;
  const mod = await import("@d2lang/d2");
  const D2 = mod.D2;
  d2Instance = new D2();
  return d2Instance;
}

/**
 * D2 hides connection-line segments behind shapes and labels with a
 * luminosity mask on every connection path (one white canvas rect plus one
 * black rect per hidden area). Browsers render that fine, but print-to-PDF
 * turns the masks into soft-mask transparency, which PDF readers support
 * least consistently — readers that fail it erase the lines entirely.
 * Rewriting each mask as an even-odd clipPath hides the same areas with
 * pure geometry: clipping is core PDF, so the diagram prints as vectors
 * everywhere and the gaps behind labels survive. D2 always emits plain
 * rects here; anything else falls back to dropping the mask.
 * @param {HTMLElement} el
 */
function stripConnectionMasks(el) {
  for (const mask of [...el.querySelectorAll("mask")]) {
    const clip = clipPathFromMask(mask);
    // The clip adopts the mask's id, so every mask="url(#id)" reference
    // just needs its attribute renamed.
    if (clip) mask.replaceWith(clip);
    else mask.remove();
  }
  for (const masked of el.querySelectorAll("[mask]")) {
    const reference = masked.getAttribute("mask");
    masked.removeAttribute("mask");
    if (/^url\(#/.test(reference)) {
      masked.setAttribute("clip-path", reference);
    }
  }
}

const SVG_NS = "http://www.w3.org/2000/svg";

function isPlainRect(node) {
  // mask.children only yields elements, so tagName is always present here.
  return node.tagName.toLowerCase() === "rect" && !node.hasAttribute("transform");
}

function rectNumber(rect, name) {
  const value = Number(rect.getAttribute(name) ?? 0);
  return Number.isFinite(value) ? value : null;
}

/**
 * Build a clipPath that hides the mask's black rects: one path holding the
 * white canvas rect and every black rect as subpaths, with the even-odd
 * rule turning the black rects into holes. Returns null for anything but
 * that exact shape.
 * @param {SVGMaskElement} mask
 * @returns {SVGClipPathElement|null}
 */
function clipPathFromMask(mask) {
  const children = [...mask.children];
  const whites = [];
  const blacks = [];
  for (const child of children) {
    if (!isPlainRect(child)) return null;
    const fill = (child.getAttribute("fill") ?? "").toLowerCase();
    if (fill === "white" || fill === "#fff" || fill === "#ffffff") whites.push(child);
    else if (fill === "black" || fill === "#000" || fill === "#000000")
      blacks.push(child);
    else return null;
  }
  if (whites.length !== 1) return null;

  const canvas = whites[0];
  const subpaths = [canvas, ...blacks].map((rect) => {
    const x = rectNumber(rect, "x");
    const y = rectNumber(rect, "y");
    const width = rectNumber(rect, "width");
    const height = rectNumber(rect, "height");
    if (x === null || y === null || width === null || height === null) return null;
    return `M${x} ${y}H${x + width}V${y + height}H${x}Z`;
  });
  if (subpaths.some((subpath) => subpath === null)) return null;

  const clip = document.createElementNS(SVG_NS, "clipPath");
  clip.setAttribute("id", mask.id);
  clip.setAttribute("clipPathUnits", "userSpaceOnUse");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", subpaths.join(""));
  path.setAttribute("clip-rule", "evenodd");
  clip.appendChild(path);
  return clip;
}

async function renderD2Diagrams(rootEl) {
  const blocks = rootEl.querySelectorAll(".d2-diagram");
  if (blocks.length === 0) return;

  const d2 = await ensureD2();
  const isDark = getCurrentTheme() === "dark";

  for (const el of blocks) {
    const source = el.getAttribute("data-source") || "";
    if (!source) continue;

    try {
      // Cache the compiled diagram on the element to avoid re-compiling
      // when the theme changes.
      if (!el._d2Compiled) {
        el._d2Compiled = await d2.compile(source);
      }
      const compiled = el._d2Compiled;
      // Diagrams keep the light theme in both app modes: hand-picked author
      // colors are tuned against a light theme, and light diagrams stay
      // readable on the dark page background. An author can still opt into
      // a dark palette for dark mode with dark-theme-id in the D2 source.
      const requestedTheme = compiled.renderOptions.themeID;
      const requestedDark = compiled.renderOptions.darkThemeID;
      const themeID =
        isDark && requestedDark != null
          ? requestedDark
          : requestedTheme || D2_THEME_LIGHT;
      const renderOptions = {
        ...compiled.renderOptions,
        themeID,
        noXMLTag: true,
        pad: 10,
        salt: `d2-${d2SaltCounter++}`,
      };
      const svg = await d2.render(compiled.diagram, renderOptions);
      // D2 output is trusted compiler-generated SVG. It is not user markup,
      // so we set it directly. See REVIEW.md for the trust boundary.
      el.innerHTML = svg;
      stripConnectionMasks(el);
      normalizeDiagramSvg(el);
      el.setAttribute("data-rendered", "true");
    } catch (e) {
      showDiagramError(el, e);
    }
  }
}

async function renderSvgDiagrams(rootEl) {
  const blocks = rootEl.querySelectorAll(".svg-diagram");
  for (const el of blocks) {
    const source = el.getAttribute("data-source") || "";
    if (!source) continue;

    try {
      const clean = sanitizeSvg(source);
      if (!clean.includes("<svg")) {
        throw new Error("SVG code fence must contain a root <svg> element");
      }
      el.innerHTML = clean;
      normalizeDiagramSvg(el);
      el.setAttribute("data-rendered", "true");
    } catch (e) {
      showDiagramError(el, e);
    }
  }
}

// ---- Main enhancer ----

export class ContentEnhancer {
  static renumberFigureCaptions(rootEl) {
    numberFigureCaptions(rootEl);
  }

  static labelTryItYourselfPrompts(rootEl) {
    labelTryItYourselfPrompts(rootEl);
  }

  /**
   * Enhances rendered content with syntax highlighting, math, and diagrams.
   * @param {HTMLElement} rootEl - The root element containing rendered HTML.
   * @param {object} [opts]
   * @param {boolean} [opts.dualTheme] - Highlight code with light and dark
   *   Shiki themes baked as CSS variables (used by the HTML export).
   */
  static async enhance(rootEl, { dualTheme = false, skipPromptLabels = false } = {}) {
    if (!rootEl) return;

    // KaTeX's CSS+fonts are ~1.3MB inlined in an export, so only load it when
    // the content can possibly contain math. renderMathInElement only ever
    // fires on $ / \( / \[ delimiters, so their absence means it would be a
    // no-op anyway.
    const hasMath = /\$|\\\(|\\\[/.test(rootEl.textContent || "");
    const katexPromise = hasMath ? ensureKatex() : Promise.resolve();

    // 1. Convert D2 and SVG code blocks to diagram containers (before Shiki)
    convertDiagramCodeBlocks(rootEl);

    // 2. Shiki syntax highlighting (async, replaces <pre> blocks)
    await highlightCodeBlocks(rootEl, { dualTheme });

    // 2b. Add copy buttons to code blocks (after highlighting)
    addCopyButtonsToCodeBlocks(rootEl);

    // 2c. If the content has a runnable Python block, start preloading the
    // Pyodide runtime in the background. Production builds only — the dev
    // server (and the e2e suite on it) must never touch the CDN unprompted,
    // and `import.meta.env` would break the export runtime's IIFE bundle.
    if (import.meta.env.PROD) schedulePythonWarm(rootEl);

    // 2c. Admonition blockquotes (Warning/Note/Tip/Caution) and figure
    // captions are DOM transforms independent of Shiki.
    enhanceBlockquotes(rootEl);
    addFigureCaptions(rootEl);

    // 2d. Table-cell symbol images render at natural size (see the function).
    classifyTableImages(rootEl);
    setTableHeaderScopes(rootEl);

    // 3. KaTeX math
    await katexPromise;
    if (hasMath && window.renderMathInElement) {
      try {
        window.renderMathInElement(rootEl, {
          delimiters: [
            { left: "$$", right: "$$", display: true },
            { left: "$", right: "$", display: false },
            { left: "\\(", right: "\\)", display: false },
            { left: "\\[", right: "\\]", display: true },
          ],
          ignoredClasses: ["no-math", "katex-ignore", "d2-diagram", "svg-diagram"],
          throwOnError: false,
        });
      } catch {
        // non-fatal
      }
    }

    // 4. D2 and SVG diagrams (load on demand)
    await renderSvgDiagrams(rootEl);
    await renderD2Diagrams(rootEl);

    // 4b. Wrap captioned diagrams in <figure> with numbered captions.
    addDiagramCaptions(rootEl);

    // 4c. Number Try It Yourself prompts and mirror their titles onto
    // paired answer reveals.
    if (!skipPromptLabels) labelTryItYourselfPrompts(rootEl);
  }

  /**
   * Re-highlight code blocks when the theme changes (light/dark).
   * This is needed because Shiki bakes colors into inline styles.
   * D2 diagrams are also re-rendered with the new theme.
   * @param {HTMLElement} rootEl
   */
  static async rehighlight(rootEl) {
    if (!rootEl) return;
    await highlightCodeBlocks(rootEl);
    addCopyButtonsToCodeBlocks(rootEl);
    await renderD2Diagrams(rootEl);
    addDiagramCaptions(rootEl);
  }

  /**
   * Ensure dynamically-loaded stylesheets (KaTeX) are present
   * in document.styleSheets. Call before extracting CSS for export.
   */
  static async ensureStylesLoaded() {
    await ensureKatex();
  }
}
