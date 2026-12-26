import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock the renderer dependencies before importing the module under test
vi.mock("../renderer/markdown-renderer.js", () => ({
  renderMarkdown: vi.fn((md) => {
    const title = md.split("\n")[0].replace("# ", "");
    const term = md.includes("==Zebra==") ? ' <span class="idx">Zebra</span>' : "";
    return `<h1>${title}</h1><p>rendered${term}</p>`;
  }),
  sanitizeHtml: (html) => html,
}));

vi.mock("../renderer/content-enhancer.js", () => ({
  ContentEnhancer: {
    enhance: vi.fn(async (el) => {
      const pres = el.querySelectorAll("pre");
      for (const pre of pres) {
        pre.classList.add("has-copy-button");
      }
      return Promise.resolve();
    }),
    rehighlight: vi.fn(async () => {}),
    labelTryItYourselfPrompts: vi.fn(),
    ensureStylesLoaded: vi.fn(async () => {}),
  },
}));

vi.mock("../core/coursebook-loader.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    loadChapter: vi.fn(async (path) => `# Chapter ${path}\n\nContent for ${path}`),
    getChapterTitle: (md, fallback) => {
      const match = md.match(/^#\s+(.+)$/m);
      return match ? match[1].trim() : fallback;
    },
  };
});

vi.mock("../core/theme-manager.js", () => ({
  ThemeManager: {
    getCurrentTheme: () => "dark",
    getPalette: () => "warm-graphite",
  },
  PALETTES: [
    "espresso",
    "copper",
    "warm-graphite",
    "indigo",
    "blue-slate",
    "forest",
    "burgundy",
    "charcoal",
  ],
  PALETTE_LABELS: {
    espresso: "Espresso",
    copper: "Copper Brown",
    "warm-graphite": "Teal",
    indigo: "Royal Blue",
    "blue-slate": "Ocean Blue",
    forest: "Forest Green",
    burgundy: "Burgundy",
    charcoal: "Charcoal",
  },
}));

import { renderMarkdown } from "../renderer/markdown-renderer.js";
import { ContentEnhancer } from "../renderer/content-enhancer.js";
import {
  exportCoursebookHtml,
  exportSingleHtml,
} from "../renderer/coursebook-exporter.js";
import { buildRegistry } from "../core/doc-cards.js";
import { PYTHON_DOCS_URL } from "../core/python-builtins.js";
import {
  getActiveDocCards,
  resetDocCardsForTests,
  setActiveDocCards,
} from "../core/doc-cards.js";

describe("coursebook-exporter", () => {
  beforeEach(() => {
    // Inject a minimal stylesheet that looks like base.css so
    // extractCssFromDocument has something to find
    const style = document.createElement("style");
    style.dataset.viteDevId = "base.css";
    style.textContent = "body { color: red; }";
    document.head.appendChild(style);

    // The export clones the app's shortcuts sheet from the live document;
    // stub it the way index.html has it (present grid + reading grid).
    const sheet = document.createElement("div");
    sheet.id = "shortcutsSheet";
    sheet.className = "shortcuts-sheet";
    sheet.innerHTML =
      '<div class="shortcuts-sheet__grid" id="shortcutsSheetPresent">' +
      '<div class="shortcuts-sheet__row" data-app-only><span>Edit mode</span></div>' +
      '<div class="shortcuts-sheet__row"><span>Esc exit</span></div>' +
      "</div>" +
      '<div class="shortcuts-sheet__grid hidden" id="shortcutsSheetNormal">' +
      '<div class="shortcuts-sheet__row"><span>Arrows navigate</span></div>' +
      "</div>";
    document.body.appendChild(sheet);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.head.innerHTML = "";
    document.body.innerHTML = "";
  });

  describe("exportSingleHtml", () => {
    it("produces a valid HTML document string", async () => {
      const html = await exportSingleHtml("My Document", "# My Document\n\nHello.");
      expect(html).toContain("<!DOCTYPE html>");
      expect(html).toContain("</html>");
    });

    it("sets the title in the <title> tag", async () => {
      const html = await exportSingleHtml("My Document", "# My Document");
      expect(html).toContain("<title>My Document</title>");
    });

    it("includes data-theme and data-palette on the html element", async () => {
      const html = await exportSingleHtml("Test", "# Test");
      expect(html).toContain('data-theme="dark"');
      expect(html).toContain('data-palette="warm-graphite"');
    });

    it("includes the rendered content", async () => {
      const html = await exportSingleHtml("Test", "# Test");
      expect(html).toContain("rendered");
    });

    it("includes CSS extracted from the document", async () => {
      const html = await exportSingleHtml("Test", "# Test");
      expect(html).toContain("color: red");
    });

    it("uses app shell CSS overrides", async () => {
      const html = await exportSingleHtml("Test", "# Test");
      expect(html).toContain("body.is-export");
      expect(html).toContain(".coursebook-section");
    });

    it("flattens code-block shadows in print", async () => {
      const html = await exportSingleHtml("Test", "# Test");
      expect(html).toMatch(
        /#content pre,\s*#content table,\s*#content blockquote,\s*#content details\s*\{\s*box-shadow:\s*none;/,
      );
    });

    it("inlines the export runtime bundle", async () => {
      const html = await exportSingleHtml("Test", "# Test");
      expect(html).toContain("coursebook-data");
      expect(html).toContain("CoursebookExport");
      expect(html).toContain("code-copy-button");
      expect(html).toContain("writeText");
    });

    it("escapes HTML in the title", async () => {
      const html = await exportSingleHtml("Test & <script>", "# Test");
      expect(html).toContain("&amp;");
      expect(html).toContain("&lt;script&gt;");
    });

    it("wraps content in #content div for scoped styles", async () => {
      const html = await exportSingleHtml("Test", "# Test");
      expect(html).toContain('id="content"');
    });
  });

  describe("exportCoursebookHtml", () => {
    const mockCoursebook = {
      title: "Test Course",
      markdown:
        "# Test Course\n\nWelcome.\n\n- [Intro](chapters/01.md)\n- [Vars](chapters/02.md)",
      chapters: [
        { title: "Intro", path: "chapters/01.md", kind: "chapter", ordinal: 1 },
        { title: "Vars", path: "chapters/02.md", kind: "chapter", ordinal: 2 },
      ],
    };

    it("produces a valid HTML document string", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      expect(html).toContain("<!DOCTYPE html>");
      expect(html).toContain("</html>");
    });

    it("sets the coursebook title in the <title> tag", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      expect(html).toContain("<title>Test Course</title>");
    });

    it("includes an overview section", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      expect(html).toContain('id="overview"');
      expect(html).toContain("Course Overview");
    });

    it("includes a section for each chapter", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      expect(html).toContain('id="intro"');
      expect(html).toContain('id="vars"');
      expect(html).toContain('class="coursebook-section"');
    });

    it("uses app chapter sections instead of export dividers", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      expect(html).not.toContain('class="export-divider"');
      expect(html).toContain('class="coursebook-section"');
    });

    it("includes the app navigation shell", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      expect(html).toContain('class="toc-pane"');
      expect(html).toContain('id="chapterList"');
      expect(html).toContain('id="overview"');
      expect(html).toContain('id="intro"');
      expect(html).toContain('id="vars"');
    });

    it("numbers chapter headings in the content", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      // The mock loadChapter returns "# Chapter chapters/01.md", so the
      // extracted title is "Chapter chapters/01.md" and section numbering
      // prefixes it with the chapter number.
      expect(html).toContain(
        '<span class="heading-number">1 </span>Chapter chapters/01.md',
      );
      expect(html).toContain(
        '<span class="heading-number">2 </span>Chapter chapters/02.md',
      );
    });

    it("exports chapter kind and ordinal with an unnumbered extra", async () => {
      const coursebook = {
        title: "Course",
        markdown: "# Course",
        chapters: [
          { title: "Intro", path: "chapters/01.md", kind: "chapter", ordinal: 1 },
          { title: "Companion", path: "extra.md", kind: "extra", ordinal: null },
          { title: "Vars", path: "chapters/02.md", kind: "chapter", ordinal: 2 },
        ],
      };
      const html = await exportCoursebookHtml(coursebook);
      const config = JSON.parse(
        html.match(
          /<script id="coursebook-data" type="application\/json">([\s\S]*?)<\/script>/,
        )[1],
      );
      expect(config.sections.map(({ kind, ordinal }) => ({ kind, ordinal }))).toEqual([
        { kind: "overview", ordinal: null },
        { kind: "chapter", ordinal: 1 },
        { kind: "extra", ordinal: null },
        { kind: "chapter", ordinal: 2 },
      ]);
      expect(html).toContain('id="companion" class="coursebook-section extra-section"');
      expect(html).toContain('data-section-kind="extra"');
      expect(html).toContain('data-section-kind="chapter" data-chapter-ordinal="2"');
      expect(html).toContain(
        '<span class="heading-number">2 </span>Chapter chapters/02.md',
      );
    });

    it("inlines the export runtime bundle", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      expect(html).toContain("coursebook-data");
      expect(html).toContain("CoursebookExport");
      expect(html).toContain("coursebook-section");
    });

    it("handles a coursebook with no chapters", async () => {
      const emptyCoursebook = {
        title: "Empty Course",
        markdown: "# Empty Course\n\nNo chapters.",
        chapters: [],
      };
      const html = await exportCoursebookHtml(emptyCoursebook);
      expect(html).toContain("<!DOCTYPE html>");
      expect(html).toContain('id="overview"');
      expect(html).toContain("Course Overview");
    });

    it("escapes HTML in chapter titles", async () => {
      const coursebook = {
        title: "Test & Course",
        markdown: "# Test & Course",
        chapters: [{ title: "Chapter <b>", path: "chapters/01.md" }],
      };
      const html = await exportCoursebookHtml(coursebook);
      expect(html).toContain("Test &amp; Course");
    });

    it("rewrites in-content .md chapter links to hash slugs", async () => {
      const coursebook = {
        title: "Course",
        markdown: "# Course\n\n- [Intro](chapters/01.md)\n- [Advanced](chapters/02.md)",
        parentPath: "docs/coursebook.md",
        chapters: [
          {
            title: "Intro",
            path: "chapters/01.md",
            resolvedPath: "docs/chapters/01.md",
          },
          {
            title: "Advanced",
            path: "chapters/02.md",
            resolvedPath: "docs/chapters/02.md",
            markdown: "See [Intro](../chapters/01.md) for background.",
          },
        ],
      };
      renderMarkdown.mockImplementation((md) => {
        const lines = md.split("\n");
        const title = lines[0].replace(/^#\s*/, "");
        const rest = lines.slice(1).join("\n").trim();
        const linkMatch = rest.match(/\[([^\]]+)\]\(([^)]+)\)/);
        const extra = linkMatch ? `<a href="${linkMatch[2]}">${linkMatch[1]}</a>` : "";
        const body = rest.replace(/\[([^\]]+)\]\(([^)]+)\)\s*/, "");
        return `<h1>${title}</h1><p>${body}${extra}</p>`;
      });
      const html = await exportCoursebookHtml(coursebook);
      expect(html).toContain('href="#intro"');
      expect(html).not.toContain('href="../chapters/01.md"');
      expect(html).not.toContain('href="docs/chapters/01.md"');
    });

    it("appends a general index section for ==term== occurrences", async () => {
      renderMarkdown.mockImplementation((md) => {
        const title = md.split("\n")[0].replace(/^#\s*/, "");
        const term = md.includes("==Zebra==") ? ' <span class="idx">Zebra</span>' : "";
        return `<h1>${title}</h1><p>rendered${term}</p>`;
      });
      const coursebook = {
        title: "Course",
        markdown: "# Course\n\nWelcome ==Zebra==.",
        chapters: [{ title: "Intro", path: "chapters/01.md" }],
      };
      const html = await exportCoursebookHtml(coursebook);
      expect(html).toContain('id="index"');
      expect(html).toContain('class="coursebook-section index-section"');
      expect(html).toContain('class="idx-link"');
      expect(html).toContain('data-target="idx-zebra"');
      expect(html).toContain('id="idx-zebra"');
    });

    it("keeps the index section out of the runtime section config", async () => {
      renderMarkdown.mockImplementation((md) => {
        const title = md.split("\n")[0].replace(/^#\s*/, "");
        const term = md.includes("==Zebra==") ? ' <span class="idx">Zebra</span>' : "";
        return `<h1>${title}</h1><p>rendered${term}</p>`;
      });
      const coursebook = {
        title: "Course",
        markdown: "# Course\n\nWelcome ==Zebra==.",
        chapters: [{ title: "Intro", path: "chapters/01.md" }],
      };
      const html = await exportCoursebookHtml(coursebook);
      const config = JSON.parse(
        html.match(
          /<script id="coursebook-data" type="application\/json">([\s\S]*?)<\/script>/,
        )[1],
      );
      const ids = config.sections.map((s) => s.id);
      expect(ids).toEqual(["overview", "intro"]);
      expect(ids).not.toContain("index");
    });

    it("stamps the runtime config with a per-book id for theme persistence", async () => {
      renderMarkdown.mockImplementation((md) => {
        const title = md.split("\n")[0].replace(/^#\s*/, "");
        return `<h1>${title}</h1><p>rendered</p>`;
      });
      const coursebook = {
        title: "COMP 1510 — Course Book",
        markdown: "# COMP 1510 — Course Book",
        chapters: [{ title: "Intro", path: "chapters/01.md" }],
      };
      const html = await exportCoursebookHtml(coursebook);
      const config = JSON.parse(
        html.match(
          /<script id="coursebook-data" type="application\/json">([\s\S]*?)<\/script>/,
        )[1],
      );
      expect(config.bookId).toBe("comp-1510-course-book");
    });

    it("omits the per-book id when the title slugifies to nothing", async () => {
      renderMarkdown.mockImplementation((md) => {
        const title = md.split("\n")[0].replace(/^#\s*/, "");
        return `<h1>${title}</h1><p>rendered</p>`;
      });
      const coursebook = {
        title: "??? !!!",
        markdown: "# ???",
        chapters: [{ title: "Intro", path: "chapters/01.md" }],
      };
      const html = await exportCoursebookHtml(coursebook);
      const config = JSON.parse(
        html.match(
          /<script id="coursebook-data" type="application\/json">([\s\S]*?)<\/script>/,
        )[1],
      );
      expect(config.bookId).toBeUndefined();
    });

    it("omits the index section when there are no terms", async () => {
      renderMarkdown.mockImplementation((md) => {
        const title = md.split("\n")[0].replace(/^#\s*/, "");
        return `<h1>${title}</h1><p>rendered</p>`;
      });
      const html = await exportCoursebookHtml(mockCoursebook);
      expect(html).not.toContain('id="index"');
      expect(html).not.toContain('class="coursebook-section index-section"');
    });
  });

  describe("doc-site export shell", () => {
    const mockCoursebook = {
      title: "Test Course",
      markdown: "# Test Course\n\nWelcome.",
      chapters: [{ title: "Intro", path: "chapters/01.md", kind: "chapter", ordinal: 1 }],
    };

    it("renders a header with the title, a sidebar toggle, and search", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      const header = html.match(/<header class="export-header">([\s\S]*?)<\/header>/)[1];
      expect(header).toContain('<span class="export-header__title">Test Course</span>');
      expect(header).toContain('id="sidebarToggleBtn"');
      expect(header).toContain('id="searchBox"');
      expect(header).toContain('id="searchInput"');
      expect(header).toContain('id="searchResults"');
      // The sidebar keeps only its title; the toggle moved to the header.
      const tocHeader = html.match(/<div class="toc-pane__header">([\s\S]*?)<\/div>/)[1];
      expect(tocHeader).toContain("Contents");
      expect(tocHeader).not.toContain("sidebarToggleBtn");
      // The old in-pane collapse toggle is gone.
      expect(html).not.toContain('id="tocToggleBtn"');
    });

    it("hides the search box and sidebar toggle for no-JS readers", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      const noscript = html.match(/<noscript>([\s\S]*?)<\/noscript>/)[1];
      expect(noscript).toContain("#sidebarToggleBtn");
      expect(noscript).toContain("#searchBox");
    });

    it("neutralizes the app's peek-out chevron for the closed sidebar", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      // The toggle stays in the header when the sidebar closes; layout.css's
      // fixed peek-out handle rules must be overridden.
      expect(html).toContain(
        "body.is-export.sidebar-closed #sidebarToggleBtn {\n      position: static;",
      );
    });

    it("turns the sidebar into a drawer on phones", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      // layout.css hides the whole pane at this width, which would leave the
      // header toggle with nothing to open; the export re-shows it as a
      // drawer that the runtime's existing `sidebar-closed` class drives.
      expect(html).toContain(
        "body.is-export .toc-pane {\n        display: flex;\n        position: fixed;",
      );
      // Narrower than the desktop rail so it leaves the page readable behind.
      expect(html).toContain("width: min(260px, 76vw);");
      expect(html).toContain(
        "body.is-export.sidebar-closed .toc-pane {\n        margin-left: 0;\n        transform: translateX(-101%);",
      );
    });

    it("closes the mobile drawer before the pane is parsed", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      const prePaint = 'document.body.classList.add("sidebar-closed")';
      expect(html).toContain(prePaint);
      // The script must run before the header/pane markup, or the drawer
      // paints open first and only then slides shut.
      expect(html.indexOf(prePaint)).toBeLessThan(
        html.indexOf('<header class="export-header">'),
      );
    });

    it("emits the mobile drawer dismissals with the document", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      const drawerScript = 'var query = window.matchMedia("(max-width: 768px)")';
      // Drawer behavior travels with the exported markup, so re-exporting is
      // enough — it never depends on the separately-built viewer runtime.
      expect(html).toContain(drawerScript);
      expect(html).toContain('closest(".chapter-item, .toc-item")');
      expect(html).toContain("if (pane && pane.contains(event.target)) return;");
      // It must run after the sidebar markup (and its builder) exists.
      expect(html.indexOf(drawerScript)).toBeGreaterThan(
        html.indexOf('<nav id="chapterList"'),
      );
    });

    it("emits the drawer scrim and the mobile extras", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      expect(html).toContain('id="tocScrim"');
      expect(html).toContain("body.is-export:not(.sidebar-closed) .toc-scrim {");
      // Belongs with the markup, like the rest of the drawer behavior.
      expect(html).toContain("revealActive");
      expect(html).toContain("is-scrollable");
    });

    it("exposes the export shell to screen readers", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      // Navigation announcements land here.
      expect(html).toContain(
        'id="srStatus" class="sr-only" role="status" aria-live="polite"',
      );
      expect(html).toContain(".sr-only {");
      // The toggle names its next action and the panel it controls.
      expect(html).toContain('aria-controls="tocPane"');
      // The search input is a combobox driving the results listbox.
      expect(html).toContain('role="combobox"');
      expect(html).toContain('aria-controls="searchResults"');
      expect(html).toContain('aria-autocomplete="list"');
      // A closed drawer leaves the accessibility tree with the pane.
      expect(html).toContain(
        "visibility: hidden;\n        transition:\n          transform 0.22s ease,\n          visibility 0s linear 0.22s;",
      );
      // Focus is handed to what the reader picked when the drawer closes.
      expect(html).toContain("destination.focus({ preventScroll: true })");
    });

    it("keeps the header toggle at its full size when the header is crowded", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      // Without this the toggle is a shrinkable flex item and collapses to
      // the 18px icon width once the fixed search box crowds the header.
      expect(html).toContain(".export-header #sidebarToggleBtn {\n      flex: 0 0 auto;");
      expect(html).toContain(
        ".export-search__input {\n      width: 240px;\n      max-width: 100%;",
      );
    });

    it("renders the floating theme and palette actions", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      expect(html).toContain('class="action-cluster"');
      // The export has no presentation mode.
      expect(html).not.toContain('id="presentBtn"');
      expect(html).toContain('id="themeToggleBtn"');
      expect(html).toContain('id="paletteToggleBtn"');
      expect(html).toContain('id="paletteMenu"');
      // All eight palettes are offered in the picker.
      expect(html.match(/class="export-palette__option/g)).toHaveLength(8);
      for (const palette of [
        "espresso",
        "copper",
        "warm-graphite",
        "indigo",
        "blue-slate",
        "forest",
        "burgundy",
        "charcoal",
      ]) {
        expect(html).toContain(`data-palette="${palette}"`);
      }
      expect(html).not.toContain("theme-toggle-float");
      // The cluster styles are the app's own (controls.css), not export-local.
      expect(html).not.toContain(".export-actions");
    });

    it("clones the reading shortcuts sheet from the app markup", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      // No presentation mode in the export: neither the overlay nor the
      // present-mode grid belongs in the document.
      expect(html).not.toContain('id="overlay"');
      expect(html).not.toContain('id="overlayCurrent"');
      expect(html).not.toContain('id="shortcutsSheetPresent"');
      expect(html).toContain('id="shortcutsSheet"');
      expect(html).toContain('id="shortcutsSheetNormal"');
      // App-only rows (edit mode) are stripped from the clone…
      expect(html).not.toContain("data-app-only");
      expect(html).not.toContain("Edit mode");
      // …and the sheet is cloned closed even if the app had it open.
      const sheet = html.match(/<div[\s\S]*?id="shortcutsSheet"[^>]*>/)[0];
      expect(sheet).toContain("hidden");
    });

    it("marks only the overview section active for no-JS readability", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      expect(html).toContain(
        '<section id="overview" class="coursebook-section landing active" data-section-kind="overview">',
      );
      expect(html).toContain(
        '<section id="intro" class="coursebook-section" data-section-kind="chapter" data-chapter-ordinal="1">',
      );
    });

    it("includes a noscript fallback that reveals every section", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      expect(html).toContain("<noscript>");
      const noscript = html.match(/<noscript>([\s\S]*?)<\/noscript>/)[1];
      expect(noscript).toContain(".coursebook-section");
      expect(noscript).toContain("display: block");
    });

    it("includes meta description, favicon, and generator tags", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      expect(html).toContain('name="description" content="rendered"');
      expect(html).toContain('name="generator" content="CoursebookMD"');
      expect(html).toMatch(/<link rel="icon" href="data:image\/png;base64,/);
    });

    it("truncates long meta descriptions", async () => {
      renderMarkdown.mockImplementation((md) => {
        const title = md.split("\n")[0].replace(/^#\s*/, "");
        const longText = "This overview paragraph keeps going and going "
          .repeat(6)
          .trim();
        return `<h1>${title}</h1><p>${longText}</p>`;
      });
      const html = await exportCoursebookHtml({
        title: "Long",
        markdown: "# Long",
        chapters: [],
      });
      const description = html.match(/<meta name="description" content="([^"]*)"/)[1];
      expect(description.length).toBeLessThanOrEqual(160);
      expect(description.endsWith("…")).toBe(true);
    });

    it("strips data-src-line source-map attributes from serialized content", async () => {
      renderMarkdown.mockImplementation((md) => {
        const title = md.split("\n")[0].replace(/^#\s*/, "");
        return `<h1 data-src-line="1">${title}</h1><p data-src-line="3">rendered</p>`;
      });
      const html = await exportCoursebookHtml(mockCoursebook);
      // The inlined runtime bundle mentions the attribute name (it comes from
      // a shared module); the serialized content must carry no instances.
      expect(html).not.toContain('data-src-line="1"');
      expect(html).not.toContain('data-src-line="3"');
    });

    it("skips KaTeX CSS loading for math-free books", async () => {
      ContentEnhancer.ensureStylesLoaded.mockClear();
      await exportCoursebookHtml(mockCoursebook);
      expect(ContentEnhancer.ensureStylesLoaded).not.toHaveBeenCalled();
    });

    it("loads KaTeX CSS when the book contains rendered math", async () => {
      ContentEnhancer.ensureStylesLoaded.mockClear();
      renderMarkdown.mockImplementation((md) => {
        const title = md.split("\n")[0].replace(/^#\s*/, "");
        return `<h1>${title}</h1><p><span class="katex">$x$</span></p>`;
      });
      await exportCoursebookHtml(mockCoursebook);
      expect(ContentEnhancer.ensureStylesLoaded).toHaveBeenCalledTimes(1);
    });

    it("includes the dark-mode code override in the export CSS", async () => {
      const html = await exportCoursebookHtml(mockCoursebook);
      // All blocks — terminal fences included — follow the theme, matching
      // the app's highlighting behavior.
      expect(html).toMatch(/\[data-theme="dark"\] #content pre\.shiki span/);
      expect(html).not.toContain("pre.shiki:not(.command)");
    });
  });

  describe("doc cards in exports", () => {
    beforeEach(() => {
      // Tests in this file set their own renderer stubs (vi.restoreAllMocks
      // does not restore factory mocks), so this describe provides one that
      // emits a chip and an external link when the fixture asks for them.
      renderMarkdown.mockClear();
      renderMarkdown.mockImplementation((md) => {
        const title = md.split("\n")[0].replace(/^#\s*/, "");
        const chip = md.includes("`len`")
          ? `<a href="${PYTHON_DOCS_URL}#len" class="doc-card" data-doc-card="python:len"><code>len</code></a>`
          : "";
        const body = md
          .slice(md.indexOf("\n"))
          .replace(/`len`/g, "")
          .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>')
          .trim();
        return `<h1>${title}</h1><p>${chip}${body} rendered</p>`;
      });
    });

    const chipCoursebook = {
      title: "Chip Book",
      markdown:
        "# Chip Book\n\nRead about `len`, [len docs](https://docs.python.org/3.14/builtins/functions.html#len) and [Example](https://example.com).",
      chapters: [],
    };

    it("never bakes data-preview onto doc-card chips or registry URLs", async () => {
      const html = await exportCoursebookHtml(chipCoursebook, undefined, {
        [`${PYTHON_DOCS_URL}#len`]: {
          title: "Stale page summary",
          summary: "Old baked junk.",
        },
        "https://example.com": {
          title: "Example",
          summary: "An ordinary baked link.",
        },
      });
      expect(html).toContain('data-doc-card="python:len"');
      // The chip keeps its id and gains no data-preview, the authored link to
      // the same registry URL is skipped too (hover resolves it terminally),
      // and a genuinely external link is still baked.
      const chipTag = html.match(/<a [^>]*data-doc-card[^>]*>/)[0];
      expect(chipTag).not.toContain("data-preview");
      const docsAnchors = [
        ...html.matchAll(/<a [^>]*href="https:\/\/docs\.python\.org[^"]*"[^>]*>/g),
      ].map((m) => m[0]);
      const authored = docsAnchors.filter((tag) => !tag.includes("data-doc-card"));
      expect(authored).toHaveLength(1);
      expect(authored[0]).not.toContain("data-preview");
      expect(html).toContain('data-preview="{&quot;');
    });

    it("embeds the registry snapshot for the exported viewer", async () => {
      const registry = buildRegistry();
      const html = await exportCoursebookHtml(chipCoursebook, undefined, {}, registry);
      expect(html).toContain('"docCards":{');
      expect(html).toContain('"python:len"');
      // Plain JSON, no Map artifacts, and escaped script-safe.
      expect(html).not.toContain('{"entries":Map');
      expect(html).toContain('"docCards":{"entries":');
      // Every section renders with the exact snapshot being embedded.
      for (const [, opts] of renderMarkdown.mock.calls) {
        expect(opts?.docCards).toBe(registry);
      }
    });

    it("defaults to the active registry when the caller passes none", async () => {
      const html = await exportCoursebookHtml(chipCoursebook);
      expect(html).toContain('"docCards":{"entries":');
      expect(html).toContain('"python:len"');
      const active = getActiveDocCards();
      for (const [, opts] of renderMarkdown.mock.calls) {
        expect(opts?.docCards).toBe(active);
      }
    });

    it("embeds a pack-only registry in single-file exports", async () => {
      const html = await exportSingleHtml("Doc", "# Doc\n\nMentions `len`.");
      expect(html).toContain('"docCards":{"entries":');
      expect(html).toContain('"python:len"');
    });

    it("renders and embeds pack-only cards in single-file exports even with a book registry active", async () => {
      setActiveDocCards(
        buildRegistry({
          bookEntries: [{ name: "len", url: "https://example.com/len", summary: "L." }],
        }),
      );
      try {
        const html = await exportSingleHtml("Doc", "# Doc\n\nMentions `len`.");
        expect(html).toContain('"python:len"');
        expect(html).not.toContain('"book:len"');
        for (const [, opts] of renderMarkdown.mock.calls) {
          expect(opts.docCards.entries.every((entry) => entry.group === "python")).toBe(
            true,
          );
        }
      } finally {
        resetDocCardsForTests();
      }
    });

    it("blocks export when the registry has semantic errors", async () => {
      const registry = buildRegistry({
        bookEntries: [
          { name: "COUNT", url: "https://example.com/count", summary: "One." },
          { name: "count", url: "https://example.com/count2", summary: "Two." },
        ],
      });
      expect(registry.errors.length).toBeGreaterThan(0);
      await expect(
        exportCoursebookHtml(chipCoursebook, undefined, {}, registry),
      ).rejects.toThrow(/Doc cards have problems/);
    });
  });
});
