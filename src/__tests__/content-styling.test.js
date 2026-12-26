import { describe, it, expect } from "vitest";
import { renderMarkdown, sanitizeHtml } from "../renderer/markdown-renderer.js";
import { __test } from "../renderer/content-enhancer.js";

const {
  enhanceBlockquotes,
  addFigureCaptions,
  numberFigureCaptions,
  labelTryItYourselfPrompts,
  setTableHeaderScopes,
} = __test;

function container(html) {
  const el = document.createElement("div");
  el.innerHTML = html;
  return el;
}

describe("content styling — markdown rendering", () => {
  describe("mandatory headings", () => {
    it("tags ## Mandatory: Title with class mandatory", () => {
      const html = renderMarkdown("## Mandatory: Submit your lab");
      expect(html).toContain('<h2 class="mandatory" data-src-line="1">');
    });

    it("preserves the full title text", () => {
      const html = renderMarkdown("## Mandatory: Submit your lab");
      expect(html).toContain("Mandatory: Submit your lab");
    });

    it("does not tag regular headings", () => {
      const html = renderMarkdown("## Optional reading");
      expect(html).not.toContain('class="mandatory"');
    });
  });

  describe("fences", () => {
    it("does not treat `command` as a special fence language", () => {
      const html = renderMarkdown("```command\nnpm install\n```");
      expect(html).not.toContain('class="command"');
      expect(html).toContain("language-command");
    });

    it("preserves character references in fence metadata", () => {
      const html = renderMarkdown('```d2 caption="Fish &quot; chips"\nx -> y\n```');
      expect(html).toContain('data-info="d2 caption=&quot;Fish &amp;quot; chips&quot;"');
    });
  });

  describe("tables", () => {
    const table = "| a | b |\n| --- | --- |\n| 1 | 2 |";

    it("wraps a table in a horizontal scroll container", () => {
      const el = container(renderMarkdown(table));
      const wrapper = el.querySelector(".table-scroll");
      expect(wrapper).not.toBeNull();
      expect(wrapper.querySelector("table")).not.toBeNull();
      // The wrapper is the top-level block, so the editor's in-place
      // reconciliation sees the same shape as a fresh render.
      expect(el.firstElementChild.classList.contains("table-scroll")).toBe(true);
    });

    it("keeps the source line on the table itself", () => {
      const el = container(renderMarkdown(table));
      expect(el.querySelector("table").getAttribute("data-src-line")).toBe("1");
    });

    it("does not double-wrap a table", () => {
      const el = container(renderMarkdown(table));
      expect(el.querySelectorAll(".table-scroll")).toHaveLength(1);
      expect(el.querySelector(".table-scroll .table-scroll")).toBeNull();
    });

    it("renders a Table: line directly before a table as its caption", () => {
      const el = container(
        renderMarkdown(
          "Table: **Escape** sequences\n\n| Sequence | Meaning |\n| --- | --- |\n| `\\n` | Newline |",
        ),
      );
      const table = el.querySelector("table");
      const caption = table.querySelector(":scope > caption");
      expect(caption).not.toBeNull();
      expect(caption.innerHTML).toBe("<strong>Escape</strong> sequences");
      expect(el.querySelector("p")).toBeNull();
      expect(table.getAttribute("data-src-line")).toBe("3");
    });

    it("accepts the : caption prefix as well", () => {
      const el = container(
        renderMarkdown(": Caption text\n\n| a | b |\n| --- | --- |\n| 1 | 2 |"),
      );
      expect(el.querySelector("table > caption").textContent).toBe("Caption text");
    });

    it("keeps a rendered caption through sanitization", () => {
      const html = sanitizeHtml(
        renderMarkdown("Table: Safe caption\n\n| a | b |\n| --- | --- |\n| 1 | 2 |"),
      );
      expect(html).toContain("<caption>Safe caption</caption>");
    });

    it("leaves tables without a caption marker unchanged", () => {
      const el = container(
        renderMarkdown("A note before the table.\n\n| a | b |\n| --- | --- |\n| 1 | 2 |"),
      );
      expect(el.querySelector("table caption")).toBeNull();
      expect(el.querySelector("p").textContent).toBe("A note before the table.");
    });
  });
});

describe("content styling — DOM enhancers", () => {
  describe("enhanceBlockquotes", () => {
    it("keeps a bold label without attributes a plain blockquote", () => {
      const el = container(
        "<blockquote><p><strong>Warning:</strong> hot surface</p></blockquote>",
      );
      enhanceBlockquotes(el);
      const bq = el.querySelector("blockquote");
      expect(bq.classList.contains("admonition")).toBe(false);
      expect(bq.querySelector(".admonition-title")).toBeNull();
    });

    it("builds a callout from a labeled blockquote with attributes", () => {
      const el = container(
        "<blockquote><p><strong>Heads up (icon=flame, color=amber):</strong> hot surface</p></blockquote>",
      );
      enhanceBlockquotes(el);
      const bq = el.querySelector("blockquote");
      expect(bq.classList.contains("admonition")).toBe(true);
      expect(bq.classList.contains("admonition-custom")).toBe(true);
      expect(bq.style.getPropertyValue("--admonition-color")).toBe(
        "var(--admonition-warning)",
      );
      const title = bq.querySelector(".admonition-title");
      expect(title).not.toBeNull();
      expect(title.querySelector("svg")).not.toBeNull();
      expect(title.querySelector(".admonition-title-text").textContent).toBe("Heads Up");
      // The strong label is consumed by the title; body text stays below it.
      expect(bq.querySelector("p").textContent).toBe(" hot surface");
    });

    it("falls back to defaults for unknown attributes", () => {
      const el = container(
        "<blockquote><p><strong>Tip (icon=nope-nope, color=magenta, bogus=1):</strong> x</p></blockquote>",
      );
      enhanceBlockquotes(el);
      const bq = el.querySelector("blockquote");
      expect(bq.classList.contains("admonition-custom")).toBe(true);
      expect(bq.style.getPropertyValue("--admonition-color")).toBe("");
      // Unknown icon names render no icon rather than a wrong one.
      expect(bq.querySelector(".admonition-title svg")).toBeNull();
    });

    it("tags a Quote blockquote with the quote icon and serif styling hook", () => {
      const el = container(
        "<blockquote><p><strong>Quote:</strong> stay curious</p></blockquote>",
      );
      enhanceBlockquotes(el);
      const bq = el.querySelector("blockquote");
      expect(bq.classList.contains("admonition")).toBe(true);
      expect(bq.classList.contains("admonition-quote")).toBe(true);
      expect(bq.querySelector(".admonition-title-text").textContent).toBe("Quote");
      expect(bq.querySelector(".admonition-title svg")).not.toBeNull();
      expect(bq.querySelector("p").textContent).toBe(" stay curious");
    });

    it("marks an em-dash paragraph in a Quote as the attribution", () => {
      const el = container(
        "<blockquote><p><strong>Quote:</strong> stay curious</p><p>— Ada Lovelace</p></blockquote>",
      );
      enhanceBlockquotes(el);
      const paragraphs = el.querySelectorAll("p");
      expect(paragraphs[0].classList.contains("admonition-cite")).toBe(false);
      expect(paragraphs[1].classList.contains("admonition-cite")).toBe(true);
    });

    it("marks an italic-only paragraph in a Quote as the attribution", () => {
      const el = container(
        "<blockquote><p><strong>Quote:</strong> stay curious</p><p><em>Marie Curie</em></p></blockquote>",
      );
      enhanceBlockquotes(el);
      const paragraphs = el.querySelectorAll("p");
      expect(paragraphs[1].classList.contains("admonition-cite")).toBe(true);
    });

    it("renders a by= attribution line for Quote callouts", () => {
      const el = container(
        '<blockquote><p><strong>Quote (by="Ada Lovelace"):</strong> x</p></blockquote>',
      );
      enhanceBlockquotes(el);
      const cite = el.querySelector(".admonition-cite");
      expect(cite).not.toBeNull();
      expect(cite.textContent).toBe("— Ada Lovelace");
    });

    it("does not mark attributions outside Quote callouts", () => {
      const el = container(
        "<blockquote><p><strong>Note (icon=bell):</strong> remember</p><p>— someone</p></blockquote>",
      );
      enhanceBlockquotes(el);
      expect(el.querySelector(".admonition-cite")).toBeNull();
    });

    it("drops the first paragraph when the label is all it held", () => {
      const el = container("<blockquote><p><strong>Quote:</strong></p></blockquote>");
      enhanceBlockquotes(el);
      const bq = el.querySelector("blockquote");
      expect(bq.querySelector("p")).toBeNull();
      expect(bq.querySelector(".admonition-title")).not.toBeNull();
    });

    it("ignores plain blockquotes", () => {
      const el = container("<blockquote><p>just a quote</p></blockquote>");
      enhanceBlockquotes(el);
      expect(el.querySelector("blockquote").classList.contains("admonition")).toBe(false);
    });

    it("is idempotent", () => {
      const el = container(
        "<blockquote><p><strong>Heads up (icon=flame):</strong> x</p></blockquote>",
      );
      enhanceBlockquotes(el);
      enhanceBlockquotes(el);
      const titles = el.querySelectorAll(".admonition-title");
      expect(titles.length).toBe(1);
    });
  });

  describe("addFigureCaptions", () => {
    it("wraps a standalone image with alt in a figure and numbers it", () => {
      const el = container('<p><img alt="Diagram" src="a.png"></p>');
      addFigureCaptions(el);
      const fig = el.querySelector("figure.figure");
      expect(fig).not.toBeNull();
      const cap = el.querySelector(".figure-caption");
      expect(cap.textContent).toBe("Figure 1. Diagram");
    });

    it("numbers figures sequentially across the root", () => {
      const el = container(
        '<p><img alt="First" src="a.png"></p><p><img alt="Second" src="b.png"></p>',
      );
      addFigureCaptions(el);
      const caps = el.querySelectorAll(".figure-caption");
      expect(caps[0].textContent).toBe("Figure 1. First");
      expect(caps[1].textContent).toBe("Figure 2. Second");
    });

    it("leaves inline images (mixed with text) alone", () => {
      const el = container('<p>See <img alt="x" src="a.png"> here.</p>');
      addFigureCaptions(el);
      expect(el.querySelector("figure")).toBeNull();
    });

    it("ignores images with empty alt", () => {
      const el = container('<p><img alt="" src="a.png"></p>');
      addFigureCaptions(el);
      expect(el.querySelector("figure")).toBeNull();
    });

    it("uses the source alt in the caption without repeating it on the image", () => {
      const el = container('<p><img alt="Diagram of the flow" src="a.png"></p>');
      addFigureCaptions(el);
      const img = el.querySelector("figure img");
      const caption = el.querySelector(".figure-caption");
      expect(caption.textContent).toBe("Figure 1. Diagram of the flow");
      expect(img.getAttribute("alt")).toBe("");
      // Renumbering must keep the caption after the image alt was cleared.
      numberFigureCaptions(el);
      expect(caption.textContent).toBe("Figure 1. Diagram of the flow");
    });
  });
});

describe("labelTryItYourselfPrompts", () => {
  function promptSection(chapterNumber, prompts) {
    const items = prompts
      .map(
        ([label, summary]) =>
          "<blockquote><p><strong>Try It Yourself (icon=pencil, color=teal):</strong> Body.</p></blockquote>" +
          `<details class="answer-reveal"${
            label ? ` data-answer-label="${label}"` : ""
          }><summary>${summary}</summary><p>Answer body.</p></details>`,
      )
      .join("");
    return (
      `<section class="coursebook-section"><h1><span class="heading-number">${chapterNumber} </span>Chapter</h1>` +
      items +
      "</section>"
    );
  }

  it("numbers prompts per chapter and mirrors the label onto paired answers", () => {
    const el = container(
      promptSection(2, [
        ["From Folder to Program", "Show answer"],
        ["", "Second Question"],
      ]),
    );
    enhanceBlockquotes(el);
    labelTryItYourselfPrompts(el);

    const titles = Array.from(
      el.querySelectorAll(".admonition-title-text"),
      (title) => title.textContent,
    );
    expect(titles).toEqual([
      "Try It Yourself 2.1 — From Folder to Program",
      "Try It Yourself 2.2 — Second Question",
    ]);
    const answers = el.querySelectorAll("details.answer-reveal");
    expect(answers[0].dataset.promptLabel).toBe(
      "Try It Yourself 2.1 — From Folder to Program",
    );
    expect(answers[1].dataset.promptLabel).toBe("Try It Yourself 2.2 — Second Question");

    // Re-running updates in place without double-prefixing or renumbering.
    labelTryItYourselfPrompts(el);
    expect(el.querySelector(".admonition-title-text").textContent).toBe(
      "Try It Yourself 2.1 — From Folder to Program",
    );
  });

  it("restarts prompt numbering in each chapter", () => {
    const el = container(
      promptSection(2, [["Topic A", "Show answer"]]) +
        promptSection(3, [["Topic B", "Show answer"]]),
    );
    enhanceBlockquotes(el);
    labelTryItYourselfPrompts(el);
    expect(
      Array.from(
        el.querySelectorAll(".admonition-title-text"),
        (title) => title.textContent,
      ),
    ).toEqual(["Try It Yourself 2.1 — Topic A", "Try It Yourself 3.1 — Topic B"]);
  });

  it("clears a stale prompt label when an answer loses its prompt", () => {
    const el = container(promptSection(2, [["Topic A", "Show answer"]]));
    enhanceBlockquotes(el);
    labelTryItYourselfPrompts(el);
    const answer = el.querySelector("details.answer-reveal");
    expect(answer.dataset.promptLabel).toBe("Try It Yourself 2.1 — Topic A");

    el.querySelector(".admonition-wrap").remove();
    labelTryItYourselfPrompts(el);
    expect(answer.dataset.promptLabel).toBeUndefined();
  });

  it("leaves non-Try-It-Yourself callouts untouched", () => {
    const el = container(
      "<blockquote><p><strong>Heads up (icon=flame, color=amber):</strong> Careful.</p></blockquote>",
    );
    enhanceBlockquotes(el);
    labelTryItYourselfPrompts(el);
    expect(el.querySelector(".admonition-title-text").textContent).toBe("Heads Up");
  });
});

describe("setTableHeaderScopes", () => {
  it("marks column headers and row headers explicitly", () => {
    const el = container(
      "<table><thead><tr><th>Name</th><th>Score</th></tr></thead>" +
        '<tbody><tr><th scope="row">Ada</th><td>100</td></tr></tbody></table>',
    );
    el.querySelector("tbody th").removeAttribute("scope");
    setTableHeaderScopes(el);
    expect(
      Array.from(el.querySelectorAll("thead th"), (th) => th.getAttribute("scope")),
    ).toEqual(["col", "col"]);
    expect(el.querySelector("tbody th").getAttribute("scope")).toBe("row");
  });

  it("keeps header cells that already define a scope", () => {
    const el = container(
      '<table><thead><tr><th scope="colgroup">Group</th></tr></thead>' +
        '<tbody><tr><th scope="rowgroup">Row</th><td>1</td></tr></tbody></table>',
    );
    setTableHeaderScopes(el);
    expect(el.querySelector("thead th").getAttribute("scope")).toBe("colgroup");
    expect(el.querySelector("tbody th").getAttribute("scope")).toBe("rowgroup");
  });

  it("infers column scope for a raw header row outside thead", () => {
    const el = container(
      "<table><tbody><tr><th>Name</th><th>Score</th></tr>" +
        "<tr><td>Ada</td><td>100</td></tr></tbody></table>",
    );
    setTableHeaderScopes(el);
    expect(
      Array.from(el.querySelectorAll("tbody th"), (th) => th.getAttribute("scope")),
    ).toEqual(["col", "col"]);
  });

  it("infers row scope for a body header cell beside data cells", () => {
    const el = container(
      "<table><tbody><tr><td>Ada</td><td>100</td></tr>" +
        "<tr><th>Total</th><td>100</td></tr></tbody></table>",
    );
    setTableHeaderScopes(el);
    expect(el.querySelector("tbody tr:nth-child(2) th").getAttribute("scope")).toBe(
      "row",
    );
  });

  it("leaves ambiguous all-header rows outside thead unscoped", () => {
    const el = container(
      "<table><tbody><tr><th>Name</th><th>Score</th></tr>" +
        "<tr><th>Ada</th><th>100</th></tr></tbody></table>",
    );
    setTableHeaderScopes(el);
    const secondRowHeaders = el.querySelectorAll("tbody tr:nth-child(2) th");
    for (const th of secondRowHeaders) {
      expect(th.hasAttribute("scope")).toBe(false);
    }
  });
});

describe("classifyTableImages", () => {
  function tableImg(width, height) {
    const el = container('<table><tr><td><img src="photo.png" alt=""></td></tr></table>');
    const img = el.querySelector("img");
    Object.defineProperty(img, "naturalWidth", {
      configurable: true,
      value: width,
    });
    Object.defineProperty(img, "naturalHeight", {
      configurable: true,
      value: height,
    });
    Object.defineProperty(img, "complete", {
      configurable: true,
      value: true,
    });
    return { el, img };
  }

  it("tags small cell images as symbols for natural-size rendering", () => {
    const { el, img } = tableImg(200, 120);
    __test.classifyTableImages(el);
    expect(img.classList.contains("table-img-symbol")).toBe(true);
  });

  it("leaves photo-sized cell images on the thumbnail treatment", () => {
    const { el, img } = tableImg(1600, 900);
    __test.classifyTableImages(el);
    expect(img.classList.contains("table-img-symbol")).toBe(false);
  });

  it("does not classify unloaded images", () => {
    const { el, img } = tableImg(200, 120);
    Object.defineProperty(img, "complete", {
      configurable: true,
      value: false,
    });
    __test.classifyTableImages(el);
    expect(img.classList.contains("table-img-symbol")).toBe(false);
  });

  it("tags svg sources as symbols regardless of natural size", () => {
    const el = container(
      '<table><tr><td><img src="../assets/flow-line.svg" alt=""></td></tr></table>',
    );
    const img = el.querySelector("img");
    Object.defineProperty(img, "naturalWidth", {
      configurable: true,
      value: 640,
    });
    Object.defineProperty(img, "naturalHeight", {
      configurable: true,
      value: 480,
    });
    Object.defineProperty(img, "complete", {
      configurable: true,
      value: true,
    });
    __test.classifyTableImages(el);
    expect(img.classList.contains("table-img-symbol")).toBe(true);
  });

  it("classifies blob-rewritten images through the preserved source path", () => {
    const el = container(
      '<table><tr><td><img src="blob:http://localhost/uuid" alt=""></td></tr></table>',
    );
    const img = el.querySelector("img");
    img.dataset.localAsset = "../assets/flow-io.svg";
    Object.defineProperty(img, "naturalWidth", {
      configurable: true,
      value: 400,
    });
    Object.defineProperty(img, "naturalHeight", {
      configurable: true,
      value: 400,
    });
    Object.defineProperty(img, "complete", {
      configurable: true,
      value: true,
    });
    __test.classifyTableImages(el);
    expect(img.classList.contains("table-img-symbol")).toBe(true);
  });

  it("tags inlined svg data URIs as symbols regardless of natural size", () => {
    const el = container(
      '<table><tr><td><img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4" alt=""></td></tr></table>',
    );
    const img = el.querySelector("img");
    Object.defineProperty(img, "naturalWidth", {
      configurable: true,
      value: 640,
    });
    Object.defineProperty(img, "naturalHeight", {
      configurable: true,
      value: 480,
    });
    Object.defineProperty(img, "complete", {
      configurable: true,
      value: true,
    });
    __test.classifyTableImages(el);
    expect(img.classList.contains("table-img-symbol")).toBe(true);
  });
});
