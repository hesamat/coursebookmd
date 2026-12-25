/**
 * Export a coursebook to one or more PDFs from the CLI.
 *
 * Reuses the HTML export flow from tools/export-html.mjs, then prints the
 * standalone document to PDF with headless Chromium. The whole book is the
 * default output; chapters can be split into one PDF each (--split
 * chapters), selected ad hoc (--chapters), or grouped into named outputs
 * with a presets JSON file. Custom groupings (e.g. teaching weeks) cannot
 * be detected from the coursebook itself — that mapping belongs in the
 * presets file.
 *
 * Usage:
 *   node tools/export-pdf.mjs <coursebook.md> [options]
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import {
  PDFArray,
  PDFDocument,
  PDFName,
  beginMarkedContent,
  endMarkedContent,
  rgb,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { exportHtmlFromMarkdown } from "./export-html.mjs";
import { relocateAnswerReveals } from "./answer-reveals.mjs";
import { applyPdfMetadata, writePdfMetadata } from "./pdf-metadata.mjs";

const PDF_SCALE = 0.8;
const PDF_MARGINS = {
  // Trimmed slightly for denser pages while leaving room for the stamped
  // running header (top) and footer (bottom).
  top: "0.75in",
  bottom: "0.7in",
  left: "0in",
  right: "0in",
};

// Running headers/footers are stamped into the top/bottom margin bands.
const PAGE_INSET = 54; // 0.75in horizontal inset for stamped text
const HEADER_FONT_SIZE = 9;
const HEADER_TEXT_COLOR = rgb(0.45, 0.45, 0.45);
const PDF_DEFAULT_ZOOM = 0.8;
// The 42rem reading measure is centered on the page in print, so stamps
// align with the content column: 672 CSS px * 0.75pt/px * scale 0.8.
const CONTENT_MEASURE_PT = 403.2;

const require = createRequire(import.meta.url);

/**
 * Embed the print fonts in the PDF styling so exports are independent of
 * fonts installed on the exporting machine. Fontsource packages ship the
 * WOFF2 subsets and their licenses.
 */
function embeddedFontFace(family, packageName, file, weight, style = "normal") {
  const fontPath = require.resolve(`${packageName}/files/${file}`);
  const data = readFileSync(fontPath).toString("base64");
  return `@font-face {
    font-family: "${family}";
    src: url("data:font/woff2;base64,${data}") format("woff2");
    font-weight: ${weight};
    font-style: ${style};
    font-display: block;
  }`;
}

const PRINT_FONT_FACES = [
  embeddedFontFace(
    "Archivo",
    "@fontsource/archivo",
    "archivo-latin-700-normal.woff2",
    700,
  ),
  embeddedFontFace(
    "Archivo",
    "@fontsource/archivo",
    "archivo-latin-700-italic.woff2",
    700,
    "italic",
  ),
  embeddedFontFace(
    "STIX Two Text",
    "@fontsource/stix-two-text",
    "stix-two-text-latin-400-normal.woff2",
    400,
  ),
  embeddedFontFace(
    "STIX Two Text",
    "@fontsource/stix-two-text",
    "stix-two-text-latin-400-italic.woff2",
    400,
    "italic",
  ),
  embeddedFontFace(
    "STIX Two Text",
    "@fontsource/stix-two-text",
    "stix-two-text-latin-700-normal.woff2",
    700,
  ),
  embeddedFontFace(
    "STIX Two Text",
    "@fontsource/stix-two-text",
    "stix-two-text-latin-700-italic.woff2",
    700,
    "italic",
  ),
  embeddedFontFace(
    "Source Sans 3",
    "@fontsource/source-sans-3",
    "source-sans-3-latin-400-normal.woff2",
    400,
  ),
  embeddedFontFace(
    "Source Sans 3",
    "@fontsource/source-sans-3",
    "source-sans-3-latin-400-italic.woff2",
    400,
    "italic",
  ),
  embeddedFontFace(
    "Source Sans 3",
    "@fontsource/source-sans-3",
    "source-sans-3-latin-700-normal.woff2",
    700,
  ),
  embeddedFontFace(
    "Source Sans 3",
    "@fontsource/source-sans-3",
    "source-sans-3-latin-700-italic.woff2",
    700,
    "italic",
  ),
  embeddedFontFace(
    "Fira Code",
    "@fontsource/fira-code",
    "fira-code-latin-400-normal.woff2",
    400,
  ),
  embeddedFontFace(
    "Fira Code",
    "@fontsource/fira-code",
    "fira-code-latin-700-normal.woff2",
    700,
  ),
].join("\n");

const HEADER_FONT_BYTES = readFileSync(
  new URL("../src/assets/fonts/SourceSans3-Regular.ttf", import.meta.url),
);

/**
 * Print-time CSS injected after the document's own print stylesheet. It
 * only tweaks rendering details (color fidelity, code-block line layout)
 * and adds an opt-in scoping mechanism: adding `pdf-scoped` to <body>
 * hides every section except the marked `pdf-include` ones, so a run can
 * print a subset of chapters without touching the exporter. The document's
 * own `@media print` rules handle everything else (hiding chrome,
 * linearizing sections, avoiding bad page breaks).
 */
const PRINT_CSS = `
${PRINT_FONT_FACES}

  html,
  body,
  #content {
    text-rendering: geometricPrecision !important;
    -webkit-font-smoothing: auto !important;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
    font-synthesis: none !important;
  }

  html *,
  body *,
  #content * {
    font-synthesis: none !important;
  }

  #content pre.shiki code {
    display: block !important;
    white-space: normal !important;
  }

  #content pre.shiki .line {
    display: block !important;
    min-height: 1em;
    white-space: pre !important;
  }

  /* Shiki's last line span is empty (the trailing newline of the source).
     On screen it is an inline no-op, but as a min-height block it prints a
     blank row inside every code block. Blank lines mid-block keep their
     min-height; only the trailing one collapses. */
  #content pre.shiki .line:last-child:empty {
    display: none !important;
  }

  /* Textbook-style chapter opener: the number is split out of the heading
     into a small uppercase kicker above the title (see reshapeChapterHeadings).
     Keep margin-inline auto: the reading-measure rule centers this element
     like every other content child. */
  #content {
    --content-measure: 42rem;
    --font-heading: "Archivo", "Source Sans 3", Arial, sans-serif !important;
    --font-serif: "STIX Two Text", Georgia, serif !important;
    --font-sans: "Source Sans 3", Arial, sans-serif !important;
    --font-mono: "Fira Code", Menlo, monospace !important;
    font-family: var(--font-serif) !important;
  }

  /* Print voice: Archivo Bold for headings, STIX Two Text for prose and
     quote text, Source Sans 3 for kickers, labels, tables, and captions,
     and Fira Code for code. */
  #content h1,
  #content h2,
  #content h3,
  #content h4,
  #content h5,
  #content h6,
  #content .chapter-kicker,
  #content .coursebook-section:not(.landing) h1,
  #content .pdf-answers-title {
    font-family: var(--font-heading) !important;
    font-weight: 700 !important;
  }

  #content .pdf-intro,
  #content .pdf-answer-label {
    font-family: var(--font-sans) !important;
  }

  /* Reading-app navigation state must never print: the active-heading
     highlight frame can otherwise appear around page-one headings. */
  #content h1.active::before,
  #content h2.active::before,
  #content h3.active::before {
    display: none !important;
  }

  #content .chapter-kicker {
    font-size: 1rem;
    font-weight: 700;
    -webkit-text-stroke: 0.4px currentColor;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--heading-color, #333);
    margin: 0 auto 0.5em;
    break-after: avoid;
  }

  /* Tighten the title up against the kicker. */
  #content .coursebook-section:not(.landing) h1 {
    line-height: 1.15;
  }

  /* Section headings keep the browser's 0.83em bottom margin, which costs
     most of a line under every h2 on paper. Tighten it for print, and give
     the text a little more air above its rule. */
  #content h2 {
    margin-bottom: 0.5em;
    padding-bottom: 7px;
  }

  /* Cover block for the first page (label/term/institution options): a real
     element in the page flow, so the browser handles all of its spacing and
     the chapter opener starts right after it. */
  #content .pdf-intro {
    max-width: var(--content-measure);
    margin: 0 auto 1.7em;
    padding: 0 0 1em;
    text-align: center;
    border-bottom: 1px solid rgba(52, 34, 25, 0.16);
  }
  #content .pdf-intro-course {
    font-size: 1.875rem;
    font-weight: 700;
    line-height: 1.18;
    letter-spacing: 0.01em;
    color: var(--heading-color, #34221a);
    margin: 0 0 0.45em;
  }
  /* The whole-book export opens with the overview's own H1 immediately
     below the masthead, so do not repeat the course title twice. */
  #content .pdf-intro:not(:has(.pdf-intro-week)) .pdf-intro-course {
    display: none;
  }
  #content .pdf-intro:not(:has(.pdf-intro-week)) {
    margin-bottom: 1.15em;
  }
  #content .pdf-intro-week {
    display: inline-block;
    font-size: 0.875rem;
    font-weight: 700;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: rgba(52, 34, 25, 0.72);
    background: transparent;
    border: 1px solid rgba(52, 34, 25, 0.22);
    border-radius: 999px;
    padding: 3px 12px 2px;
    margin: 0 0 0.75em;
  }
  #content .pdf-intro-meta {
    font-size: 0.875rem;
    font-weight: 700;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--text-muted, #666);
    margin: 0;
  }
  #content .pdf-intro-meta::before,
  #content .pdf-intro-meta::after {
    content: "";
    display: inline-block;
    width: 30px;
    height: 1px;
    margin: 0 10px;
    vertical-align: middle;
    background: rgba(52, 34, 25, 0.22);
  }

  /* Every section starts its own page in print, so its separator border
     would show up as a stray line at the very top of each opener page;
     the running header replaces it. The separator's margin/padding would
     also push the heading well below the header band, so drop those too. */
  body.is-export #content .coursebook-section {
    border-top: 0 !important;
    margin-top: 0 !important;
    padding-top: 0 !important;
  }

  body.pdf-scoped #content .coursebook-section {
    display: none !important;
  }

  body.pdf-scoped #content .coursebook-section.pdf-include {
    display: block !important;
    break-before: page !important;
  }

  body.pdf-scoped #content .coursebook-section.pdf-first {
    break-before: auto !important;
  }

  /* A scoped section is the document's last printed box, and its bottom
     margin can spill onto a trailing blank page; the combined document
     absorbs that margin in the next section's page break. */
  body.pdf-scoped #content .coursebook-section.pdf-last {
    margin-bottom: 0 !important;
    padding-bottom: 0 !important;
    border-bottom: 0 !important;
  }

  /* Compact paper rhythm in a 42rem measure. */
  #content {
    font-size: 17.5px !important;
    line-height: 1.55 !important;
  }

  #content p {
    margin-block: 0.7em !important;
    text-align: justify;
    text-justify: inter-word;
    hyphens: auto;
    -webkit-hyphens: auto;
    hyphenate-limit-chars: 8 4 3;
  }

  /* Keep non-prose blocks ragged-right: justifying callouts, answer panels,
     and list items would stretch their shorter lines and look cramped. */
  #content blockquote p,
  #content .admonition-wrap p,
  #content .pdf-answer-block p,
  #content li p {
    text-align: left !important;
    hyphens: manual !important;
    -webkit-hyphens: manual !important;
  }

  /* Do not hyphenate code tokens or links inside justified prose. */
  #content :not(pre) > code,
  #content a {
    hyphens: none !important;
    -webkit-hyphens: none !important;
  }

  #content a {
    text-decoration: underline !important;
    text-underline-offset: 0.15em;
  }

  #content ul,
  #content ol {
    margin-block: 0.5em !important;
  }

  #content li {
    margin-block: 0.2em !important;
  }

  #content h2 {
    margin-top: 0.85em !important;
    margin-bottom: 0.5em !important;
  }

  #content h3 {
    margin-top: 0.9em !important;
    margin-bottom: 0.45em !important;
  }

  #content h4,
  #content h5,
  #content h6 {
    margin-top: 1em !important;
    margin-bottom: 0.4em !important;
  }

  /* Static heading and UI faces ship true bold files; use 700 directly
     instead of non-standard weights such as 650. */
  #content h2,
  #content h3,
  #content h4,
  #content h5,
  #content h6 {
    font-weight: 700 !important;
  }

  /* The front-matter chapter directory is a navigation list, not reading
     prose: compact its rhythm and keep each week's links together so the
     weeks and the reference row do not spill onto an orphan page. */
  #content .coursebook-section.landing h2#chapters ~ h3 {
    margin-top: 0.6em !important;
    margin-bottom: 0.3em !important;
  }

  #content .coursebook-section.landing h2#chapters ~ ul {
    margin-block: 0.3em !important;
  }

  #content .coursebook-section.landing h2#chapters ~ ul > li {
    margin-block: 0.1em !important;
  }

  /* Reference lists are short link directories. Two compact columns keep the
     chapter's reading list at the end of the chapter. */
  #content .coursebook-section:not(.landing) h2[id^="references-and-further-reading"] {
    margin-top: 0.4em !important;
    margin-bottom: 0.25em !important;
  }

  #content .coursebook-section:not(.landing) h2[id^="references-and-further-reading"] ~ ul {
    columns: 2;
    column-gap: 1.6em;
    margin-block: 0.2em !important;
    font-size: 0.92em;
    line-height: 1.38;
  }

  #content .coursebook-section:not(.landing) h2[id^="references-and-further-reading"] ~ ul > li {
    margin-block: 0.08em !important;
  }

  #content .table-scroll {
    margin: 0.85em auto !important;
  }

  #content table {
    font-family: var(--font-sans) !important;
    font-size: 0.96em !important;
  }

  #content table th,
  #content table td {
    padding: 8px 11px !important;
  }

  #content figure.figure,
  #content .d2-diagram,
  #content .svg-diagram {
    margin-block: 0.9em !important;
  }

  #content .figure-caption {
    font-family: var(--font-sans) !important;
    font-size: 0.88em !important;
    margin-top: 0.5em !important;
  }

  /* Only prose paragraphs may split across pages. Keep rich blocks intact
     (blocks taller than a page still have to fragment). List items may flow
     between their paragraphs and code blocks, while each code block stays
     whole. */
  #content pre,
  #content .table-scroll,
  #content table,
  #content figure.figure,
  #content .d2-diagram,
  #content .svg-diagram,
  #content blockquote,
  #content .admonition-wrap,
  #content .pdf-answer-block,
  #content .katex-display,
  #content tr {
    break-inside: avoid;
  }

  /* Full-book chapter list page numbers. */
  #content .pdf-toc-page {
    float: right;
    color: var(--text-muted, #666);
    font-variant-numeric: tabular-nums;
  }

  #content blockquote {
    margin-block: 0.85em !important;
  }

  /* The callout label overhangs the top rule. The exporter's print styles
     give .admonition-wrap a padding band for that overhang; keep that band
     just large enough to hold the label and zero the frame's own top margin
     so the two do not stack into a large gap. */
  #content .admonition-wrap {
    padding-top: 14px !important;
  }

  #content .admonition-wrap > blockquote,
  #content blockquote.admonition {
    margin-top: 0 !important;
  }

  #content pre {
    /* Code blocks share the reading measure with prose, tables, and figures. */
    max-width: var(--content-measure) !important;
    margin-inline: auto !important;
    margin-block: 1em !important;
    padding: 16px 20px !important;
    /* Reset the screen 0.92em so the nested code size is not squared. */
    font-size: 1em !important;
    line-height: 1.55 !important;
    overflow: visible !important;
  }

  /* Paper cannot scroll horizontally: wrap long code lines inside the
     column instead of clipping them at the right page edge. */
  #content pre code,
  #content pre.shiki .line {
    white-space: pre-wrap !important;
    overflow-wrap: break-word !important;
  }

  /* Wrapped continuations hang two characters past the line's own source
     indentation instead of dropping to column zero and looking like new
     statements or a loss of Python indentation. The export script sets
     --line-pad to the line's leading whitespace plus two characters. */
  #content pre.shiki .line {
    padding-left: var(--line-pad, 2ch);
    text-indent: calc(0ch - var(--line-pad, 2ch));
  }

  /* Language chips are UI chrome; on paper they only add tiny labels and
     reserve a strip above every code block. */
  #content pre[data-lang]:not([data-lang="text"])::after {
    display: none !important;
  }

  #content pre code {
    font-size: 0.9em !important;
  }

  /* On paper, indexed terms are bold where defined; drop the accent dotted
     underline so definitions do not read like hyperlinks. */
  #content .idx {
    text-decoration: none !important;
  }

  /* Shiki makes each source line a block. A ::before prompt on the code
     element therefore lands on a line of its own in print; attach it to
     the first source line instead so it precedes the command. */
  #content pre.command > code::before {
    content: none !important;
  }

  #content pre.command .line:first-child::before {
    content: "$ ";
    color: rgba(var(--color-secondary), 0.9);
    font-weight: 700;
    font-family: var(--font-mono);
  }

  /* Inline code should read as monospace text, not a pill in every line. */
  #content :not(pre) > code {
    font-size: 0.9em !important;
    padding: 0 !important;
    background: transparent !important;
    border-radius: 0 !important;
  }

  /* Answer reveals, relocated to their section's end by
     relocateAnswerReveals: static labelled cards, no disclosure chrome.
     The title is a styled div, not a heading, so it stays out of the PDF
     outline. Frames, fills, and type follow the same warm-graphite print
     palette as callouts and read clearly in grayscale. */
  #content .pdf-answers {
    margin-top: 1.9em;
  }
  #content .pdf-answers-title {
    font-size: 1.35rem;
    line-height: 1.2;
    font-weight: 700;
    color: var(--heading-color, #34221a);
    border-bottom: 1px solid rgba(var(--content-color-slate), 0.18);
    padding-bottom: 5px;
    margin-bottom: 0.8em;
    break-after: avoid;
  }
  #content .pdf-answer-block {
    border: 1px solid rgba(var(--content-color-slate), 0.16);
    border-radius: var(--radius-md, 10px);
    background: rgba(var(--content-color-slate), 0.035);
    margin-bottom: 0.85em;
    padding: 0 14px 12px;
  }
  #content .pdf-answer-label {
    margin: 0 -14px 0.65em;
    padding: 7px 14px;
    font-size: 0.9em;
    line-height: 1.35;
    font-weight: 700;
    color: var(--heading-color, #34221a);
    background: rgba(var(--content-color-slate), 0.065);
    border-bottom: 1px solid rgba(var(--content-color-slate), 0.12);
    border-radius: calc(var(--radius-md, 10px) - 1px)
      calc(var(--radius-md, 10px) - 1px) 0 0;
  }
  #content .pdf-answer-block > :not(.pdf-answer-label) {
    margin-left: 0;
    margin-right: 0;
  }
  #content .pdf-answer-block > .pdf-answer-label + * {
    margin-top: 0 !important;
  }
  #content .pdf-answer-block > :not(.pdf-answer-label):last-child {
    margin-bottom: 0 !important;
  }
`;

function usage() {
  console.error(
    [
      "Usage: node tools/export-pdf.mjs <coursebook.md> [options]",
      "",
      "Options:",
      "  -o, --out <file.pdf>    Output path for single-output runs",
      "  --out-dir <dir>         Directory for generated PDFs (default: output/pdf)",
      "  --split chapters        Write one PDF per chapter as <NN>-<chapter-slug>.pdf",
      '  --chapters <spec>       Chapters to include, e.g. "1-3,7" (chapter numbers or section slugs)',
      '  --presets <file.json>   Named outputs: {"term": "Fall 2026", "outputs": [{"name": "...", "chapters": "1-8", "label": "Week 1"}, ...]}',
      '                          (a preset without "chapters" is the whole book; "label" adds it to the first-page intro)',
      '  --label <text>          Intro header label on page 1 of single-output runs (e.g. "Week 3")',
      '  --term <text>           Term shown in the intro header (e.g. "Fall 2026")',
      '  --institution <text>    Institution line above the intro title (e.g. "Example University"); also settable as "institution" in a presets file',
      '  --campus <text>         Campus shown in the intro meta line (e.g. "Main Campus"); also settable as "campus" in a presets file',
      "  --no-index              Don't append a filtered index to PDFs that lack one",
      "  --format letter|a4      Paper size (default: letter)",
      "  --no-header             Skip the running header/footer stamping",
      "  --keep-html             Also keep the intermediate exported HTML in the output directory",
      "  -h, --help              Show this help",
      "",
      "Examples:",
      "  node tools/export-pdf.mjs coursebook.md",
      "  node tools/export-pdf.mjs coursebook.md --split chapters",
      "  node tools/export-pdf.mjs coursebook.md --chapters 1-8 -o week1.pdf",
      "  node tools/export-pdf.mjs coursebook.md --presets weeks.json",
    ].join("\n"),
  );
}

function parseArgs(argv) {
  const options = {
    input: null,
    out: null,
    outDir: null,
    split: false,
    chapters: null,
    presets: null,
    format: "letter",
    headers: true,
    label: null,
    term: null,
    institution: null,
    campus: null,
    noIndex: false,
    keepHtml: false,
  };

  let i = 0;
  const readValue = () => {
    const value = argv[++i];
    if (!value) {
      usage();
      process.exit(1);
    }
    return value;
  };

  while (i < argv.length) {
    const arg = argv[i];
    if (arg === "-o" || arg === "--out") {
      options.out = readValue(arg);
    } else if (arg === "--out-dir") {
      options.outDir = readValue(arg);
    } else if (arg === "--split") {
      const value = readValue(arg);
      if (value !== "chapters") {
        console.error(`Unknown --split mode: ${value}`);
        process.exit(1);
      }
      options.split = true;
    } else if (arg === "--chapters") {
      options.chapters = readValue(arg);
    } else if (arg === "--presets") {
      options.presets = readValue(arg);
    } else if (arg === "--format") {
      const value = readValue(arg).toLowerCase();
      if (value !== "letter" && value !== "a4") {
        console.error(`Unknown --format: ${value}`);
        process.exit(1);
      }
      options.format = value;
    } else if (arg === "--no-header") {
      options.headers = false;
    } else if (arg === "--label") {
      options.label = readValue(arg);
    } else if (arg === "--term") {
      options.term = readValue(arg);
    } else if (arg === "--institution") {
      options.institution = readValue(arg);
    } else if (arg === "--campus") {
      options.campus = readValue(arg);
    } else if (arg === "--no-index") {
      options.noIndex = true;
    } else if (arg === "--keep-html") {
      options.keepHtml = true;
    } else if (arg === "-h" || arg === "--help") {
      usage();
      process.exit(0);
    } else if (arg.startsWith("-")) {
      usage();
      process.exit(1);
    } else if (options.input === null) {
      options.input = arg;
    } else {
      usage();
      process.exit(1);
    }
    i++;
  }

  return options;
}

function parseChapterSpec(spec) {
  const items = [];
  for (const part of spec.split(",")) {
    const token = part.trim();
    if (!token) continue;
    const range = token.match(/^(\d+)-(\d+)$/);
    if (range) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      if (from < 1 || to < from) {
        throw new Error(`Invalid chapter range "${token}" in "${spec}"`);
      }
      items.push({ kind: "range", from, to });
    } else if (/^\d+$/.test(token)) {
      items.push({ kind: "number", value: Number(token) });
    } else {
      items.push({ kind: "slug", value: token });
    }
  }
  if (items.length === 0) {
    throw new Error(`No chapters found in "${spec}"`);
  }
  return items;
}

function describeSections(structure) {
  return structure
    .map((section) => `  ${section.number ? `${section.number}. ` : "   "}${section.id}`)
    .join("\n");
}

function resolveWanted(structure, items) {
  const chapters = structure.filter((section) => section.isChapter);
  const available = describeSections(structure);
  const wanted = new Set();

  const addChapter = (number) => {
    const section = chapters.find((chapter) => chapter.number === number);
    if (!section) {
      throw new Error(
        `Chapter ${number} is out of range (this coursebook has ${chapters.length} chapter(s)). ` +
          `Available sections:\n${available}`,
      );
    }
    wanted.add(section.id);
  };

  for (const item of items) {
    if (item.kind === "slug") {
      if (!structure.some((section) => section.id === item.value)) {
        throw new Error(
          `Unknown section "${item.value}". Available sections:\n${available}`,
        );
      }
      wanted.add(item.value);
    } else if (item.kind === "number") {
      addChapter(item.value);
    } else {
      for (let n = item.from; n <= item.to; n++) {
        addChapter(n);
      }
    }
  }

  return [...wanted];
}

async function loadPresets(presetsPath) {
  let parsed;
  try {
    parsed = JSON.parse(await fs.readFile(presetsPath, "utf8"));
  } catch (error) {
    throw new Error(`Could not read presets file ${presetsPath}: ${error.message}`);
  }

  const entries = Array.isArray(parsed) ? parsed : parsed?.outputs;
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error(
      `Presets file ${presetsPath} must be a non-empty array or { "outputs": [...] }`,
    );
  }

  return {
    term:
      typeof parsed?.term === "string" && parsed.term.trim() ? parsed.term.trim() : null,
    institution:
      typeof parsed?.institution === "string" && parsed.institution.trim()
        ? parsed.institution.trim()
        : null,
    campus:
      typeof parsed?.campus === "string" && parsed.campus.trim()
        ? parsed.campus.trim()
        : null,
    entries: entries.map((entry, index) => {
      if (
        !entry ||
        typeof entry !== "object" ||
        typeof entry.name !== "string" ||
        !entry.name.trim()
      ) {
        throw new Error(
          `Preset #${index + 1} in ${presetsPath} needs a non-empty "name"`,
        );
      }
      if (
        entry.chapters !== undefined &&
        (typeof entry.chapters !== "string" || !entry.chapters.trim())
      ) {
        throw new Error(
          `Preset "${entry.name}" has an empty "chapters"; omit the field for the whole book`,
        );
      }
      if (
        entry.label !== undefined &&
        (typeof entry.label !== "string" || !entry.label.trim())
      ) {
        throw new Error(
          `Preset "${entry.name}" has an empty "label"; omit it to skip the intro`,
        );
      }
      return {
        name: entry.name,
        chapters: entry.chapters ?? null,
        label: entry.label?.trim() ?? null,
      };
    }),
  };
}

function safeName(name) {
  const cleaned = name
    .replace(/[\\/:*?"<>|]/g, "-")
    .trim()
    .replace(/\.pdf$/i, "");
  if (!cleaned) {
    throw new Error(`Preset name "${name}" produces an empty file name`);
  }
  return cleaned;
}

function buildOutputs(options, presets, structure, outDir, meta) {
  const defaultStem = path.basename(options.input).replace(/\.md$/i, "");
  const term = options.term ?? meta?.term ?? null;
  const institution = options.institution ?? meta?.institution ?? null;
  const campus = options.campus ?? meta?.campus ?? null;

  if (presets) {
    return presets.map((preset) => ({
      name: preset.name,
      file: path.join(outDir, `${safeName(preset.name)}.pdf`),
      wanted: preset.chapters
        ? resolveWanted(structure, parseChapterSpec(preset.chapters))
        : null,
      intro: { label: preset.label, term, institution, campus },
    }));
  }

  if (options.split) {
    const chapters = structure.filter((section) => section.isChapter);
    if (chapters.length === 0) {
      throw new Error("This coursebook has no chapters to split");
    }
    const width = Math.max(2, String(chapters.length).length);
    return chapters.map((section) => ({
      name: section.title,
      file: path.join(
        outDir,
        `${String(section.number).padStart(width, "0")}-${section.id}.pdf`,
      ),
      wanted: [section.id],
      intro: { label: null, term, institution, campus },
    }));
  }

  return [
    {
      name: options.out ? path.basename(options.out) : defaultStem,
      file: options.out
        ? path.resolve(options.out)
        : path.join(outDir, `${defaultStem}.pdf`),
      wanted: options.chapters
        ? resolveWanted(structure, parseChapterSpec(options.chapters))
        : null,
      intro: { label: options.label, term, institution, campus },
    },
  ];
}

/**
 * Week PDFs normally exclude the coursebook's index section, which leaves
 * the dotted-underline indexed terms dangling. This appends a filtered copy
 * of the index containing only entries whose occurrences land in the
 * sections included in this output — section numbers are global, so the
 * references still resolve. Runs after scoping; the clone is removed again
 * after printing. Returns true when a clone was appended.
 */
function appendFilteredIndex(page) {
  return page.evaluate(() => {
    const original = document.querySelector("#content .coursebook-section.index-section");
    if (
      !original ||
      original.classList.contains("pdf-include") ||
      original.classList.contains("pdf-index-clone")
    ) {
      return false;
    }

    // The index section is display:none here, but its links carry data-target
    // ids for each occurrence, so membership is checked against the ids of
    // spans living inside included sections.
    const includedSpanIds = new Set(
      [...document.querySelectorAll(".pdf-include .idx[id]")].map((el) => el.id),
    );

    const clone = original.cloneNode(true);
    clone.removeAttribute("id");
    clone.classList.add("pdf-index-clone");
    let keptItems = 0;
    for (const item of [...clone.querySelectorAll("li.index-item")]) {
      const links = [...item.querySelectorAll("a.idx-link")];
      const keptLinks = links.filter((link) =>
        includedSpanIds.has(link.getAttribute("data-target")),
      );
      // Occurrence links are comma-separated by span.idx-sep elements;
      // drop the separator next to every removed link so no stray commas
      // are left behind.
      const occurrences = item.querySelector(".index-occurrences");
      for (const link of links) {
        if (keptLinks.includes(link)) continue;
        const prev = link.previousElementSibling;
        if (prev && prev.classList.contains("idx-sep")) prev.remove();
        link.remove();
      }
      if (occurrences) {
        while (
          occurrences.firstElementChild &&
          occurrences.firstElementChild.classList.contains("idx-sep")
        ) {
          occurrences.firstElementChild.remove();
        }
      }
      if (keptLinks.length > 0) {
        keptItems++;
      } else {
        item.remove();
      }
    }
    if (keptItems === 0) return false;

    clone.classList.add("pdf-include");
    document
      .querySelectorAll("#content .pdf-last")
      .forEach((el) => el.classList.remove("pdf-last"));
    clone.classList.add("pdf-last");
    document.querySelector("#content").appendChild(clone);
    return true;
  });
}

/**
 * Cover block for the first page: a real element at the top of the first
 * included section, in normal page flow — the browser handles all of its
 * spacing, so no margin math is involved. Removed again after printing.
 */
function injectIntroBlock(page, courseTitle, intro) {
  return page.evaluate(
    ([course, intro]) => {
      const host = document.querySelector("#content .coursebook-section.pdf-first");
      if (!host) return false;
      const block = document.createElement("header");
      block.className = "pdf-intro";
      const add = (className, text) => {
        const line = document.createElement("div");
        line.className = className;
        line.textContent = text;
        block.appendChild(line);
      };
      add("pdf-intro-course", course);
      if (intro.label) add("pdf-intro-week", intro.label);
      const meta = [intro.institution, intro.campus, intro.term]
        .filter(Boolean)
        .join(" · ");
      if (meta) add("pdf-intro-meta", meta);
      host.prepend(block);
      return true;
    },
    [courseTitle, intro],
  );
}

/**
 * Textbook-style chapter openers: move the leading number out of each
 * chapter heading into an uppercase kicker element rendered above the
 * title ("CHAPTER 11" / "Working with Strings"). Runs once per loaded
 * page; the printed outline picks up the reshaped heading text, which
 * findSectionStartPages matches against section.title.
 */
function reshapeChapterHeadings(page) {
  return page.evaluate(() => {
    let reshaped = 0;
    for (const section of document.querySelectorAll("#content .coursebook-section")) {
      if (section.dataset.sectionKind !== "chapter") continue;
      const heading = section.querySelector("h1");
      if (!heading) continue;
      const ordinal = section.dataset.chapterOrdinal;
      const number = heading.querySelector(":scope > .heading-number");
      if (!ordinal || number?.textContent.trim() !== ordinal) continue;
      const kicker = document.createElement("div");
      kicker.className = "chapter-kicker";
      kicker.textContent = `Chapter ${ordinal}`;
      heading.parentNode.insertBefore(kicker, heading);
      number.remove();
      reshaped++;
    }
    return reshaped;
  });
}

function readStructure(page) {
  return page.evaluate(() => {
    return [...document.querySelectorAll("#content .coursebook-section")].map(
      (element) => {
        const kind = element.dataset.sectionKind;
        const landing = kind === "overview";
        const isChapter = kind === "chapter";
        const number = isChapter ? Number(element.dataset.chapterOrdinal) : null;
        const title = (
          element.querySelector("h1, h2, h3")?.textContent ?? element.id
        ).trim();
        return {
          id: element.id,
          isChapter,
          landing,
          number,
          // Printed heading text (number lives in the kicker) and the full
          // label used for running headers.
          title,
          label: number ? `${number} ${title}` : title,
        };
      },
    );
  });
}

function addLandingTocPageNumbers(page, sections) {
  return page.evaluate(
    (ids) => {
      const wanted = new Set(ids);
      let added = 0;
      const links = document.querySelectorAll(
        '#content .coursebook-section.landing h2#chapters ~ ul a[href^="#"]',
      );
      for (const link of links) {
        const target = decodeURIComponent(link.getAttribute("href").slice(1));
        if (!wanted.has(target)) continue;
        const item = link.closest("li");
        if (!item || item.querySelector(":scope > .pdf-toc-page")) continue;
        const pageNumber = document.createElement("span");
        pageNumber.className = "pdf-toc-page";
        pageNumber.dataset.tocTarget = target;
        pageNumber.textContent = "000";
        item.appendChild(pageNumber);
        added++;
      }
      return added;
    },
    sections.map((section) => section.id),
  );
}

function updateTocPageNumbers(page, scopeSelector, pageNumbers) {
  return page.evaluate(
    ([selector, numbers]) => {
      const scope = document.querySelector(selector);
      if (!scope) return 0;
      let updated = 0;
      for (const element of scope.querySelectorAll(".pdf-toc-page[data-toc-target]")) {
        const target = element.dataset.tocTarget;
        if (Object.hasOwn(numbers, target)) {
          element.textContent = String(numbers[target]);
          updated++;
        }
      }
      return updated;
    },
    [scopeSelector, pageNumbers],
  );
}

async function readSectionStarts(pdfPath, titles) {
  const doc = await PDFDocument.load(await fs.readFile(pdfPath));
  return findSectionStartPages(doc, titles);
}

async function applyScopeAndSettle(page, wantedIds) {
  return page.evaluate(async (wantedList) => {
    const wanted = wantedList ? new Set(wantedList) : null;
    // Always scope: every output prints through this path, which keeps the
    // trailing-blank fix (pdf-last) active for whole-book runs too and makes
    // the measured per-section layout identical to the final print.
    document.body.classList.add("pdf-scoped");

    let first = true;
    let last = null;
    for (const section of document.querySelectorAll("#content .coursebook-section")) {
      const include = !wanted || wanted.has(section.id);
      section.classList.toggle("pdf-include", include);
      section.classList.remove("pdf-first");
      section.classList.remove("pdf-last");
      if (include) {
        if (first) {
          section.classList.add("pdf-first");
          first = false;
        }
        last = section;
      }
    }
    last?.classList.add("pdf-last");

    await document.fonts.ready;
    await Promise.all(
      [...document.images].map((image) =>
        image.complete
          ? Promise.resolve()
          : new Promise((resolve) => {
              image.addEventListener("load", resolve, { once: true });
              image.addEventListener("error", resolve, { once: true });
            }),
      ),
    );

    return wanted
      ? wanted.size
      : document.querySelectorAll("#content .coursebook-section").length;
  }, wantedIds);
}

function pdfOptions(format) {
  return {
    format: format === "a4" ? "A4" : "Letter",
    scale: PDF_SCALE,
    margin: PDF_MARGINS,
    printBackground: true,
    preferCSSPageSize: false,
    displayHeaderFooter: false,
    tagged: true,
    outline: true,
  };
}

async function printToPdf(page, outputPath, format) {
  await page.pdf({ path: outputPath, ...pdfOptions(format) });
}

function readCourseTitle(page) {
  return page.evaluate(() => {
    const landing = document.querySelector(
      '#content .coursebook-section[data-section-kind="overview"] h1',
    );
    return (landing?.textContent ?? document.title).trim();
  });
}

// Section headings carry their number in the text ("11 Working with
// Strings"); the landing page would just duplicate the course title.
function headerLabel(section) {
  return section.landing ? "" : section.label;
}

// pdf-lib's standard fonts are WinAnsi-encoded; keep the stamp text ASCII-safe.
function sanitizePdfText(text) {
  return (
    text
      .replace(/[\u2013\u2014]/g, "-")
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/\u2026/g, "...")
      .replace(/\u00a0/g, " ")
      // Keep the middle dot: WinAnsi can encode it and it joins label and term.
      .replace(/[^\x20-\x7E\u00B7]/g, "")
      .trim()
  );
}

function decodeOutlineTitle(value) {
  try {
    if (typeof value.decodeText === "function") return value.decodeText();
    if (typeof value.asString === "function") return value.asString();
  } catch {
    // Unreadable title: treat as missing.
  }
  return null;
}

function outlineItemPageIndex(doc, item, pageIndexByRef) {
  let dest = item.get(PDFName.of("Dest"));
  if (!dest) {
    const action = doc.context.lookup(item.get(PDFName.of("A")));
    dest = action ? action.get(PDFName.of("D")) : null;
  }
  if (dest instanceof PDFName) {
    const dests = doc.context.lookup(doc.catalog.get(PDFName.of("Dests")));
    if (!dests) return null;
    dest = dests.entries().find(([key]) => String(key) === String(dest))?.[1] ?? null;
  }
  if (!(dest instanceof PDFArray)) return null;
  const pageRef = dest.get(0);
  return pageIndexByRef.get(String(pageRef)) ?? null;
}

/**
 * Flatten the document outline into [{ title, pageIndex }] in document
 * order. Chromium writes one entry per heading, each anchored to its page.
 */
function readOutlineEntries(doc, pageIndexByRef) {
  try {
    const outlines = doc.context.lookup(doc.catalog.get(PDFName.of("Outlines")));
    if (!outlines) return null;
    const entries = [];
    const walk = (dict) => {
      if (!dict) return;
      let item = doc.context.lookup(dict.get(PDFName.of("First")));
      while (item) {
        const title = decodeOutlineTitle(item.get(PDFName.of("Title")));
        const pageIndex = outlineItemPageIndex(doc, item, pageIndexByRef);
        if (title && pageIndex !== null) entries.push({ title, pageIndex });
        walk(item);
        const next = item.get(PDFName.of("Next"));
        item = next ? doc.context.lookup(next) : null;
      }
    };
    walk(outlines);
    return entries.length > 0 ? entries : null;
  } catch {
    return null;
  }
}

/**
 * Locate each section's first page by matching its heading text against the
 * printed document's outline. Returns an index per section, or null when the
 * outline is missing or any section cannot be placed in order.
 */
function findSectionStartPages(doc, titles) {
  const pageIndexByRef = new Map(
    doc.getPages().map((page, index) => [String(page.ref), index]),
  );
  const entries = readOutlineEntries(doc, pageIndexByRef);
  if (!entries) return null;

  const starts = [];
  const squashWhitespace = (value) => value.replace(/\s+/g, "");
  let cursor = 0;
  for (const title of titles) {
    const target = title.trim();
    // Chromium's tagged-PDF outline can corrupt a heading title by repeating
    // it ("Image CreditsImage Credits") or dropping a space ("CommandLine")
    // when a print-time font substitution relayouts the heading, so fall back
    // to a prefix match or a whitespace-insensitive match when no entry equals
    // the section title.
    let found = -1;
    for (let i = cursor; i < entries.length; i++) {
      if (entries[i].title.trim() === target) {
        found = i;
        break;
      }
    }
    if (found === -1) {
      const targetSquashed = squashWhitespace(target);
      for (let i = cursor; i < entries.length; i++) {
        if (squashWhitespace(entries[i].title.trim()) === targetSquashed) {
          found = i;
          break;
        }
      }
    }
    if (found === -1) {
      for (let i = cursor; i < entries.length; i++) {
        const candidate = entries[i].title.trim();
        if (candidate.length > target.length && candidate.startsWith(target)) {
          found = i;
          break;
        }
      }
    }
    if (found === -1) return null;
    const pageIndex = entries[found].pageIndex;
    if (starts.length > 0 && pageIndex <= starts[starts.length - 1]) return null;
    starts.push(pageIndex);
    cursor = found + 1;
  }
  if (starts[0] !== 0) return null;
  return starts;
}

/**
 * Stamp page numbers onto every page and a running header onto all pages
 * except the first: the course title on the left, the current section on
 * the right of continuation pages. Page 1 instead opens with the injected
 * cover block, which already carries the course name.
 *
 * Chromium's own header/footer templates cannot vary per page, so section
 * ranges are read from the printed PDF's outline instead. A load/modify/save
 * keeps the bookmarks, link targets, and accessibility tag tree Chromium
 * produced.
 */
async function stampHeaderFooter(pdfPath, { courseTitle, sections, intro }) {
  const bytes = await fs.readFile(pdfPath);
  const doc = await PDFDocument.load(bytes);
  applyPdfMetadata(doc, courseTitle);
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(HEADER_FONT_BYTES, { subset: true });
  const pages = doc.getPages();
  const total = pages.length;

  const starts = findSectionStartPages(
    doc,
    sections.map((section) => section.title),
  );
  if (!starts) {
    console.warn(
      `Skipping header/footer for ${pdfPath}: could not locate every section heading in the PDF outline.`,
    );
    await fs.writeFile(pdfPath, await doc.save());
    return false;
  }

  const ranges = sections.map((section, index) => ({
    label: section.label,
    firstPage: starts[index],
  }));

  const course = sanitizePdfText(courseTitle);
  const courseWidth = font.widthOfTextAtSize(course, HEADER_FONT_SIZE);

  pages.forEach((page, index) => {
    const { width, height } = page.getSize();
    const range = ranges.findLast((entry) => entry.firstPage <= index);
    // Align stamps with the centered content column.
    const inset = Math.max(PAGE_INSET, (width - CONTENT_MEASURE_PT) / 2);

    // Header/footer stamps are decorative pagination content, not part of the
    // tagged book structure Chromium produced.
    page.pushOperators(beginMarkedContent("Artifact"));

    const pageLabel = `Page ${index + 1} of ${total}`;
    page.drawText(pageLabel, {
      x: (width - font.widthOfTextAtSize(pageLabel, HEADER_FONT_SIZE)) / 2,
      y: 36,
      size: HEADER_FONT_SIZE,
      font,
      color: HEADER_TEXT_COLOR,
    });

    // Every page carries the course name — except page 1 when it opens with
    // the intro block, which already shows it prominently.
    if (!(index === 0 && intro)) {
      page.drawText(course, {
        x: inset,
        y: height - 40,
        size: HEADER_FONT_SIZE,
        font,
        color: HEADER_TEXT_COLOR,
      });
    }

    if (index !== range.firstPage) {
      let label = sanitizePdfText(range.label);
      const maxLabelWidth = width - 2 * inset - courseWidth - 24;
      while (label && font.widthOfTextAtSize(label, HEADER_FONT_SIZE) > maxLabelWidth) {
        label = label.slice(0, -1);
      }
      if (label !== range.label) {
        label = label.replace(/[\s-]+$/, "") + "...";
      }

      if (label) {
        page.drawText(label, {
          x: width - inset - font.widthOfTextAtSize(label, HEADER_FONT_SIZE),
          y: height - 40,
          size: HEADER_FONT_SIZE,
          font,
          color: HEADER_TEXT_COLOR,
        });
      }
    }

    page.pushOperators(endMarkedContent());
  });

  // Open at 80% zoom by default (honored by viewers that apply the
  // document's OpenAction, e.g. Acrobat and Firefox).
  doc.catalog.set(
    PDFName.of("OpenAction"),
    doc.context.obj([pages[0].ref, "XYZ", null, null, PDF_DEFAULT_ZOOM]),
  );

  await fs.writeFile(pdfPath, await doc.save());
  return true;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.input) {
    usage();
    process.exit(1);
  }
  if (options.presets && (options.split || options.chapters || options.out)) {
    throw new Error("--presets cannot be combined with --split, --chapters, or --out");
  }
  if (options.split && (options.chapters || options.out)) {
    throw new Error("--split cannot be combined with --chapters or --out");
  }
  if (options.label && (options.presets || options.split)) {
    throw new Error(
      '--label cannot be combined with --presets or --split (set "label" on preset entries instead)',
    );
  }

  const outDir = path.resolve(options.outDir ?? "output/pdf");
  await fs.mkdir(outDir, { recursive: true });

  const loaded = options.presets
    ? await loadPresets(path.resolve(options.presets))
    : null;
  const presets = loaded ? loaded.entries : null;
  const institution = options.institution ?? loaded?.institution ?? null;
  const campus = options.campus ?? loaded?.campus ?? null;

  console.log("Exporting coursebook to HTML...");
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "coursebook-pdf-"));
  const htmlPath = path.join(tempDir, "coursebook.html");
  try {
    await exportHtmlFromMarkdown(options.input, htmlPath);

    console.log("Launching headless Chromium for PDF printing...");
    const browser = await chromium.launch();
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
      colorScheme: "light",
    });
    try {
      await page.goto(pathToFileURL(htmlPath).href, { waitUntil: "load" });
      await page.emulateMedia({ media: "print" });
      await page.addStyleTag({ content: PRINT_CSS });
      // The exported viewer boots dark when the OS prefers dark; the PDF
      // must always be light regardless of the machine running the tool.
      await page.evaluate(() => {
        document.documentElement.dataset.theme = "light";
      });
      // The export's print CSS prints tokens with `var(--shiki-light, ...)`,
      // but Shiki's dual-theme output only bakes the light color inline plus
      // `--shiki-dark*` overrides. Copy the inline light colors into the
      // variables the print rules look up, or code prints monochrome.
      await page.evaluate(() => {
        for (const token of document.querySelectorAll("#content pre.shiki span[style]")) {
          if (token.style.color) {
            token.style.setProperty("--shiki-light", token.style.color);
          }
        }
        for (const block of document.querySelectorAll("#content pre.shiki[style]")) {
          if (block.style.backgroundColor) {
            block.style.setProperty("--shiki-light-bg", block.style.backgroundColor);
          }
        }
      });

      // Give every code line a hanging indent that clears its own source
      // indentation, so wrapped continuations sit two characters further in
      // instead of falling back to the code box's left edge.
      await page.evaluate(() => {
        for (const line of document.querySelectorAll("#content pre.shiki .line")) {
          const leading = (line.textContent.match(/^[ \t]*/) || [""])[0].replace(
            /\t/g,
            "    ",
          ).length;
          line.style.setProperty("--line-pad", `${leading + 2}ch`);
        }
      });

      // Answer reveals print as static blocks collected at their
      // section's end (see tools/answer-reveals.mjs). Runs once on the
      // loaded page like the other prep transforms: relocation moves
      // nodes inside their own section, so per-output scoping below
      // (whole sections shown/hidden) keeps them correct in every
      // output with no duplication. The function is self-contained so
      // Playwright can serialize it into the page.
      const relocatedAnswers = await page.evaluate(relocateAnswerReveals);
      if (relocatedAnswers > 0) {
        console.log(`Relocated ${relocatedAnswers} answer reveal(s) to section ends.`);
      }

      // Remaining disclosures are interactive in the exported HTML, but a
      // PDF cannot expand one — print every disclosure open so its
      // content is included.
      await page.evaluate(() => {
        for (const details of document.querySelectorAll("details")) {
          details.open = true;
        }
      });

      await reshapeChapterHeadings(page);

      const structure = await readStructure(page);
      if (structure.length === 0) {
        throw new Error("The exported document contains no coursebook sections");
      }

      const courseTitle = await readCourseTitle(page);
      const outputs = buildOutputs(options, presets, structure, outDir, {
        term: loaded?.term ?? null,
        institution,
        campus,
      });
      await addLandingTocPageNumbers(page, structure);
      for (const output of outputs) {
        const included = output.wanted
          ? structure.filter((section) => output.wanted.includes(section.id))
          : structure;
        await applyScopeAndSettle(page, output.wanted);
        // With label/term/institution/campus set, page 1 opens with a cover
        // block injected in the page flow; it is removed again before the
        // next output prints.
        const intro =
          options.headers && output.intro
            ? {
                label: output.intro.label,
                term: output.intro.term,
                institution: output.intro.institution,
                campus: output.intro.campus,
              }
            : null;
        const hasIntro = !!(
          intro &&
          (intro.label || intro.term || intro.institution || intro.campus)
        );
        if (hasIntro) {
          await injectIntroBlock(page, courseTitle, intro);
        }
        // Week PDFs exclude the coursebook's index section, which would leave
        // the dotted-underline indexed terms dangling; append a filtered copy
        // so every output is self-contained.
        let appendedIndex = false;
        if (!options.noIndex) {
          appendedIndex = await appendFilteredIndex(page);
        }
        const needsTocNumbers = !output.wanted;
        await printToPdf(page, output.file, options.format);
        if (needsTocNumbers) {
          const starts = await readSectionStarts(
            output.file,
            included.map((section) => section.title),
          );
          if (!starts) {
            console.warn(
              `Skipping chapter-list page numbers for ${output.file}: could not locate every section heading in the PDF outline.`,
            );
          } else {
            const pageNumbers = {};
            included.forEach((section, index) => {
              pageNumbers[section.id] = starts[index] + 1;
            });
            await updateTocPageNumbers(page, ".coursebook-section.landing", pageNumbers);
            await printToPdf(page, output.file, options.format);
          }
        }
        if (hasIntro) {
          await page.evaluate(() =>
            document.querySelector("#content .pdf-intro")?.remove(),
          );
        }
        if (appendedIndex) {
          await page.evaluate(() =>
            document.querySelector("#content .index-section.pdf-index-clone")?.remove(),
          );
        }
        if (options.headers) {
          const stampSections = included.map((section) => ({
            title: section.title,
            label: headerLabel(section),
          }));
          if (appendedIndex) {
            stampSections.push({ title: "Index", label: "Index" });
          }
          await stampHeaderFooter(output.file, {
            courseTitle,
            intro: hasIntro,
            sections: stampSections,
          });
        } else {
          await writePdfMetadata(output.file, courseTitle);
        }
        console.log(`Created ${output.file} from ${included.length} section(s).`);
      }

      if (options.keepHtml) {
        const stem = path.basename(options.input).replace(/\.md$/i, "");
        const keepPath = path.join(outDir, `${stem}.html`);
        await fs.copyFile(htmlPath, keepPath);
        console.log(`Kept intermediate HTML: ${keepPath}`);
      }
    } finally {
      await browser.close();
    }
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
