import { describe, it, expect } from "vitest";
import { __test } from "../renderer/coursebook-exporter.js";

const { deduplicateIds } = __test;

function container(html) {
  const el = document.createElement("div");
  el.innerHTML = html;
  return el;
}

describe("exporter deduplicateIds", () => {
  it("renames a caption whose id collides with a heading and updates the label", () => {
    const first = container('<h2 id="figure-caption-1">Authored heading</h2>');
    const second = container(
      '<figure class="figure"><div class="d2-diagram"><svg></svg></div>' +
        '<figcaption class="figure-caption" id="figure-caption-1">Figure 1. Flow</figcaption></figure>',
    );
    second.querySelector("svg").setAttribute("aria-labelledby", "figure-caption-1");
    deduplicateIds([{ container: first }, { container: second }], ["overview"]);
    const caption = second.querySelector(".figure-caption");
    expect(first.querySelector("h2").id).toBe("figure-caption-1");
    expect(caption.id).not.toBe("figure-caption-1");
    expect(second.querySelector("svg").getAttribute("aria-labelledby")).toBe(caption.id);
  });

  it("updates describedby when a diagram description id changes", () => {
    const el = container(
      '<h2 id="figure-caption-1-description">Heading</h2>' +
        '<figure class="figure"><div class="d2-diagram"><svg></svg></div>' +
        '<figcaption class="figure-caption" id="figure-caption-1">Caption</figcaption>' +
        '<p class="diagram-description" id="figure-caption-1-description">Desc</p></figure>',
    );
    el.querySelector("svg").setAttribute("aria-labelledby", "figure-caption-1");
    el.querySelector("svg").setAttribute(
      "aria-describedby",
      "figure-caption-1-description",
    );
    deduplicateIds([{ container: el }], []);
    const description = el.querySelector(".diagram-description");
    expect(el.querySelector("h2").id).toBe("figure-caption-1-description");
    expect(description.id).not.toBe("figure-caption-1-description");
    expect(el.querySelector("svg").getAttribute("aria-describedby")).toBe(description.id);
  });
});
