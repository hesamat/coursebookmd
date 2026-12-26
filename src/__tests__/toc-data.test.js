import { describe, it, expect } from "vitest";
import { extractTocItems } from "../core/toc-data.js";

function sectionWithHeadings() {
  const section = document.createElement("section");
  section.innerHTML = `
    <h1 id="overview-title">Course</h1>
    <h2 id="how-to"><span class="heading-number">0.1 </span>How to use this guide</h2>
    <h3 id="first-steps"><span class="heading-number">0.1.1 </span>First Steps</h3>
    <h2 id="chapters"><span class="heading-number">0.2 </span>Chapters</h2>
  `;
  return section;
}

describe("extractTocItems", () => {
  it("extracts H2 and H3 entries by default", () => {
    const items = extractTocItems(sectionWithHeadings());
    expect(items.map((item) => item.level)).toEqual(["h2", "h3", "h2"]);
    expect(items[0]).toEqual({
      id: "how-to",
      text: "How to use this guide",
      number: "0.1",
      level: "h2",
    });
  });

  it("lists only H2 entries when includeH3 is false", () => {
    const items = extractTocItems(sectionWithHeadings(), { includeH3: false });
    expect(items.map((item) => item.level)).toEqual(["h2", "h2"]);
    expect(items.map((item) => item.number)).toEqual(["0.1", "0.2"]);
  });
});
