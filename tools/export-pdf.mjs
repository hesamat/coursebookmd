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
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { PDFArray, PDFDocument, PDFName, StandardFonts, rgb } from "pdf-lib";
import { exportHtmlFromMarkdown } from "./export-html.mjs";
import { relocateAnswerReveals } from "./answer-reveals.mjs";

const PDF_SCALE = 0.8;
const PDF_MARGINS = {
  // The taller top margin reserves a band for the running header, so it
  // clears the content instead of crowding it.
  top: "0.9in",
  bottom: "0.75in",
  left: "0in",
  right: "0in",
};

// Running headers/footers are stamped into the top/bottom margin bands.
const PAGE_INSET = 54; // 0.75in horizontal inset for stamped text
const HEADER_FONT_SIZE = 9;
const HEADER_TEXT_COLOR = rgb(0.45, 0.45, 0.45);
const PDF_DEFAULT_ZOOM = 0.8;
// The reading measure (48rem) is centered on the page in print, so stamps
// align with the content column: 768 CSS px * 0.75pt/px * scale 0.8.
const CONTENT_MEASURE_PT = 460.8;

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
  html,
  body,
  #content {
    text-rendering: geometricPrecision !important;
    -webkit-font-smoothing: auto !important;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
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
  #content .chapter-kicker,
  #content .coursebook-section:not(.landing) h1,
  #content .pdf-intro {
    font-family: "Helvetica Neue", Helvetica, Arial, sans-serif;
  }

  #content .chapter-kicker {
    font-size: 1rem;
    font-weight: 900;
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
    text-align: center;
    margin-bottom: 2em;
  }
  #content .pdf-intro-week {
    font-size: 1.45rem;
    font-weight: 700;
    color: var(--heading-color, inherit);
    margin: 0 0 1.1em;
  }
  #content .pdf-intro-course {
    font-size: 1.875rem;
    font-weight: 700;
    color: var(--heading-color, inherit);
    margin: 0 0 0.35em;
  }
  #content .pdf-intro-meta {
    font-size: 0.9375rem;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--text-muted, #555);
    margin: 0;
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

  /* Answer reveals, relocated to their section's end by
     relocateAnswerReveals: static labelled blocks, no disclosure
     chrome. Near-black/gray styling stays distinct and legible in
     grayscale print. The title is a styled div, not a heading, so it
     stays out of the PDF outline. */
  #content .pdf-answers {
    margin-top: 1.75em;
  }
  #content .pdf-answers-title {
    font-size: 1.25rem;
    font-weight: 700;
    color: #111;
    border-bottom: 2px solid #333;
    padding-bottom: 6px;
    margin-bottom: 0.9em;
    break-after: avoid;
  }
  #content .pdf-answer-block {
    border: 1px solid #444;
    background: #f4f4f4;
    margin-bottom: 1em;
    break-inside: avoid;
  }
  #content .pdf-answer-label {
    font-weight: 700;
    color: #111;
    background: #d9d9d9;
    border-bottom: 1px solid #444;
    padding: 6px 12px;
  }
  #content .pdf-answer-block > :not(.pdf-answer-label) {
    margin-left: 12px;
    margin-right: 12px;
  }
  #content .pdf-answer-label + * {
    margin-top: 0.6em;
  }
  #content .pdf-answer-block > :not(.pdf-answer-label):last-child {
    margin-bottom: 0.6em;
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
  let cursor = 0;
  for (const title of titles) {
    const target = title.trim();
    // Chromium's tagged-PDF outline can corrupt a heading title by repeating
    // it ("Image CreditsImage Credits") when a print-time font substitution
    // relayouts the heading, so fall back to a prefix match when no entry
    // equals the section title.
    let found = -1;
    for (let i = cursor; i < entries.length; i++) {
      if (entries[i].title.trim() === target) {
        found = i;
        break;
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
  const font = await doc.embedFont(StandardFonts.Helvetica);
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

    if (index === range.firstPage) return;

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
        await printToPdf(page, output.file, options.format);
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
