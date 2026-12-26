import { describe, it, expect } from "vitest";
import { renderMarkdown } from "../renderer/markdown-renderer.js";
import { __test } from "../renderer/content-enhancer.js";

const { addDiagramCaptions, addFigureCaptions, convertDiagramCodeBlocks } = __test;

function container(html) {
  const el = document.createElement("div");
  el.innerHTML = html;
  return el;
}

describe("addDiagramCaptions", () => {
  it("wraps a captioned diagram in a numbered figure", () => {
    const el = container(
      '<div class="d2-diagram" data-source="x -&gt; y" data-caption="My diagram"></div>',
    );
    addDiagramCaptions(el);

    const fig = el.querySelector("figure.figure");
    expect(fig).not.toBeNull();
    const cap = fig.querySelector("figcaption.figure-caption");
    expect(cap).not.toBeNull();
    expect(cap.textContent).toBe("Figure 1. My diagram");
    // Diagram stays inside the figure
    expect(fig.querySelector(".d2-diagram")).not.toBeNull();
  });

  it("numbers diagrams sequentially across the root", () => {
    const el = container(
      '<div class="d2-diagram" data-source="a" data-caption="First"></div>' +
        '<div class="svg-diagram" data-source="b" data-caption="Second"></div>',
    );
    addDiagramCaptions(el);

    const caps = el.querySelectorAll(".figure-caption");
    expect(caps[0].textContent).toBe("Figure 1. First");
    expect(caps[1].textContent).toBe("Figure 2. Second");
  });

  it("numbers image and diagram captions together in document order", () => {
    const el = container(
      '<div class="d2-diagram" data-source="a" data-caption="Diagram"></div>' +
        '<p><img alt="Image" src="image.png"></p>',
    );
    addFigureCaptions(el);
    addDiagramCaptions(el);

    const caps = el.querySelectorAll(".figure-caption");
    expect(caps[0].textContent).toBe("Figure 1. Diagram");
    expect(caps[1].textContent).toBe("Figure 2. Image");
  });

  it("restarts figure numbering in each chapter", () => {
    const el = container(
      '<section class="coursebook-section">' +
        '<p><img alt="First image" src="first.png"></p>' +
        '<div class="d2-diagram" data-source="a" data-caption="First diagram"></div>' +
        "</section>" +
        '<section class="coursebook-section">' +
        '<div class="svg-diagram" data-source="b" data-caption="Second diagram"></div>' +
        "</section>",
    );
    addFigureCaptions(el);
    addDiagramCaptions(el);

    const caps = el.querySelectorAll(".figure-caption");
    expect(Array.from(caps, (caption) => caption.textContent)).toEqual([
      "Figure 1. First image",
      "Figure 2. First diagram",
      "Figure 1. Second diagram",
    ]);
  });

  it("is idempotent", () => {
    const el = container(
      '<div class="d2-diagram" data-source="a" data-caption="Diagram"></div>',
    );
    addDiagramCaptions(el);
    addDiagramCaptions(el);

    expect(el.querySelectorAll("figure.figure")).toHaveLength(1);
    expect(el.querySelector(".figure-caption").textContent).toBe("Figure 1. Diagram");
  });

  it("names diagrams from their generated figure captions", () => {
    const el = container(
      '<div class="d2-diagram" data-source="x" data-caption="Data flow">' +
        '<svg viewBox="0 0 100 50"></svg></div>' +
        '<div class="svg-diagram" data-source="y" data-caption="Second flow">' +
        '<svg viewBox="0 0 100 50"></svg></div>',
    );
    addDiagramCaptions(el);

    const figures = el.querySelectorAll("figure.figure");
    expect(figures).toHaveLength(2);
    figures.forEach((figure) => {
      const caption = figure.querySelector("figcaption.figure-caption");
      const svg = figure.querySelector("svg");
      expect(caption.id).toBeTruthy();
      expect(svg.getAttribute("role")).toBe("img");
      expect(svg.getAttribute("aria-labelledby")).toBe(caption.id);
    });
    expect(figures[0].querySelector("figcaption").id).not.toBe(
      figures[1].querySelector("figcaption").id,
    );
    figures.forEach((figure) => {
      const svg = figure.querySelector("svg");
      expect(svg.hasAttribute("aria-label")).toBe(false);
      expect(svg.querySelector("title")).toBeNull();
      expect(figure.querySelector(".diagram-description")).toBeNull();
    });
  });

  it("associates an optional description without repeating the caption", () => {
    const el = container(
      '<div class="d2-diagram" data-source="x" data-caption="Data flow" ' +
        'data-description="Inputs move left to right through three stages.">' +
        '<svg viewBox="0 0 100 50"></svg></div>',
    );
    addDiagramCaptions(el);

    const figure = el.querySelector("figure.figure");
    const caption = figure.querySelector("figcaption.figure-caption");
    const svg = figure.querySelector("svg");
    const description = figure.querySelector(".diagram-description");
    expect(caption.textContent).toBe("Figure 1. Data flow");
    expect(description).not.toBeNull();
    expect(description.hidden).toBe(true);
    expect(description.textContent).toBe(
      "Inputs move left to right through three stages.",
    );
    expect(description.id).toBeTruthy();
    expect(svg.getAttribute("role")).toBe("img");
    expect(svg.getAttribute("aria-labelledby")).toBe(caption.id);
    expect(svg.getAttribute("aria-describedby")).toBe(description.id);
    expect(svg.hasAttribute("aria-label")).toBe(false);
    expect(svg.querySelector("title")).toBeNull();

    // Re-running the enhancer keeps one description element with the same id.
    addDiagramCaptions(el);
    expect(el.querySelectorAll(".diagram-description")).toHaveLength(1);
    expect(el.querySelector(".diagram-description").id).toBe(description.id);
  });

  it("reads diagram description metadata from the fence info-string", () => {
    const el = container(
      renderMarkdown(
        '```d2 caption="Data flow" description="Inputs move left to right"\na -> b\n```',
      ),
    );
    convertDiagramCodeBlocks(el);
    const diagram = el.querySelector(".d2-diagram");
    expect(diagram.getAttribute("data-caption")).toBe("Data flow");
    expect(diagram.getAttribute("data-description")).toBe("Inputs move left to right");
  });

  it("skips diagrams without a caption", () => {
    const el = container('<div class="d2-diagram" data-source="x"></div>');
    addDiagramCaptions(el);

    expect(el.querySelector("figure")).toBeNull();
  });

  it("avoids ids authored in a detached root when minting captions", () => {
    // Probe the counter so we know the next generated caption id, then
    // pre-author a heading with that id in a detached container.
    const probe = container(
      '<div class="d2-diagram" data-source="p" data-caption="Probe">' +
        '<svg viewBox="0 0 10 5"></svg></div>',
    );
    addDiagramCaptions(probe);
    const lastNumber = Number(
      probe.querySelector(".figure-caption").id.replace(/^figure-caption-/, ""),
    );
    const collisionId = `figure-caption-${lastNumber + 1}`;
    const el = container(
      `<h2 id="${collisionId}">Authored heading</h2>` +
        '<div class="d2-diagram" data-source="x" data-caption="Data flow">' +
        '<svg viewBox="0 0 100 50"></svg></div>',
    );
    addDiagramCaptions(el);
    const caption = el.querySelector(".figure-caption");
    const svg = el.querySelector("svg");
    expect(caption.id).not.toBe(collisionId);
    expect(svg.getAttribute("aria-labelledby")).toBe(caption.id);
  });
});
