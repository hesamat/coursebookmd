import { describe, it, expect } from "vitest";
import {
  computeSectionNumbers,
  computeSectionNumbersForSections,
  computeCoursebookSectionNumbers,
  extractHeadingsFromMarkdown,
} from "../core/section-numbering.js";

/** Helper to create a fake heading element with a given tag name. */
function makeHeading(tagName) {
  const el = { tagName };
  return el;
}

describe("section-numbering", () => {
  describe("computeSectionNumbers", () => {
    it("numbers a single h1", () => {
      const headings = [makeHeading("H1")];
      expect(computeSectionNumbers(headings)).toEqual(["1"]);
    });

    it("numbers sequential h1s", () => {
      const headings = [makeHeading("H1"), makeHeading("H1"), makeHeading("H1")];
      expect(computeSectionNumbers(headings)).toEqual(["1", "2", "3"]);
    });

    it("numbers h2 under h1", () => {
      const headings = [makeHeading("H1"), makeHeading("H2"), makeHeading("H2")];
      expect(computeSectionNumbers(headings)).toEqual(["1", "1.1", "1.2"]);
    });

    it("numbers h3 under h2 under h1", () => {
      const headings = [
        makeHeading("H1"),
        makeHeading("H2"),
        makeHeading("H3"),
        makeHeading("H3"),
      ];
      expect(computeSectionNumbers(headings)).toEqual(["1", "1.1", "1.1.1", "1.1.2"]);
    });

    it("resets h2 counter when h1 increments", () => {
      const headings = [
        makeHeading("H1"),
        makeHeading("H2"),
        makeHeading("H2"),
        makeHeading("H1"),
        makeHeading("H2"),
      ];
      expect(computeSectionNumbers(headings)).toEqual(["1", "1.1", "1.2", "2", "2.1"]);
    });

    it("resets h3 counter when h2 increments", () => {
      const headings = [
        makeHeading("H1"),
        makeHeading("H2"),
        makeHeading("H3"),
        makeHeading("H2"),
        makeHeading("H3"),
      ];
      expect(computeSectionNumbers(headings)).toEqual([
        "1",
        "1.1",
        "1.1.1",
        "1.2",
        "1.2.1",
      ]);
    });

    it("resets both h2 and h3 counters when h1 increments", () => {
      const headings = [
        makeHeading("H1"),
        makeHeading("H2"),
        makeHeading("H3"),
        makeHeading("H1"),
        makeHeading("H2"),
        makeHeading("H3"),
      ];
      expect(computeSectionNumbers(headings)).toEqual([
        "1",
        "1.1",
        "1.1.1",
        "2",
        "2.1",
        "2.1.1",
      ]);
    });

    it("handles h2 without preceding h1", () => {
      const headings = [makeHeading("H2"), makeHeading("H2")];
      expect(computeSectionNumbers(headings)).toEqual(["0.1", "0.2"]);
    });

    it("handles h3 without preceding h1 or h2", () => {
      const headings = [makeHeading("H3")];
      expect(computeSectionNumbers(headings)).toEqual(["0.0.1"]);
    });

    it("returns empty string for unsupported heading levels (h4+)", () => {
      const headings = [makeHeading("H1"), makeHeading("H4"), makeHeading("H2")];
      expect(computeSectionNumbers(headings)).toEqual(["1", "", "1.1"]);
    });

    it("returns empty array for empty input", () => {
      expect(computeSectionNumbers([])).toEqual([]);
    });

    it("handles a complex realistic document structure", () => {
      const headings = [
        makeHeading("H1"), // 1
        makeHeading("H2"), // 1.1
        makeHeading("H3"), // 1.1.1
        makeHeading("H2"), // 1.2
        makeHeading("H3"), // 1.2.1
        makeHeading("H3"), // 1.2.2
        makeHeading("H1"), // 2
        makeHeading("H2"), // 2.1
        makeHeading("H1"), // 3
        makeHeading("H2"), // 3.1
        makeHeading("H2"), // 3.2
        makeHeading("H3"), // 3.2.1
      ];
      expect(computeSectionNumbers(headings)).toEqual([
        "1",
        "1.1",
        "1.1.1",
        "1.2",
        "1.2.1",
        "1.2.2",
        "2",
        "2.1",
        "3",
        "3.1",
        "3.2",
        "3.2.1",
      ]);
    });

    it("output length matches input length", () => {
      const headings = [
        makeHeading("H1"),
        makeHeading("H2"),
        makeHeading("H3"),
        makeHeading("H4"),
        makeHeading("H1"),
      ];
      const numbers = computeSectionNumbers(headings);
      expect(numbers).toHaveLength(headings.length);
    });
  });

  describe("computeSectionNumbersForSections", () => {
    it("numbers a single section starting at 1", () => {
      const sections = [[makeHeading("H1"), makeHeading("H2")]];
      expect(computeSectionNumbersForSections(sections)).toEqual([["1", "1.1"]]);
    });

    it("skips the first section and continues across chapters", () => {
      const sections = [
        [makeHeading("H1"), makeHeading("H2")], // landing page
        [makeHeading("H1"), makeHeading("H2")], // chapter 1
        [makeHeading("H1")], // chapter 2
      ];
      expect(computeSectionNumbersForSections(sections)).toEqual([
        ["", ""],
        ["1", "1.1"],
        ["2"],
      ]);
    });

    it("continues h1 counter across chapters", () => {
      const sections = [
        [makeHeading("H1")], // landing
        [makeHeading("H1"), makeHeading("H1")], // chapter 1
        [makeHeading("H1")], // chapter 2
      ];
      expect(computeSectionNumbersForSections(sections)).toEqual([
        [""],
        ["1", "2"],
        ["3"],
      ]);
    });
  });

  describe("extractHeadingsFromMarkdown", () => {
    it("extracts h1, h2, and h3 headings", () => {
      const markdown = "# Title\n\n## Section\n\n### Subsection";
      const headings = extractHeadingsFromMarkdown(markdown);
      expect(headings).toEqual([
        { level: 1, title: "Title", tagName: "H1" },
        { level: 2, title: "Section", tagName: "H2" },
        { level: 3, title: "Subsection", tagName: "H3" },
      ]);
    });

    it("ignores headings inside code fences", () => {
      const markdown = "# Real\n\n```markdown\n# Inside code\n```";
      const headings = extractHeadingsFromMarkdown(markdown);
      expect(headings).toHaveLength(1);
      expect(headings[0].title).toBe("Real");
    });

    it("strips inline HTML from titles", () => {
      const markdown = "# Title with <em>HTML</em>";
      const headings = extractHeadingsFromMarkdown(markdown);
      expect(headings[0].title).toBe("Title with HTML");
    });
  });

  describe("computeSectionNumbersForSections with skipIndexes", () => {
    it("leaves a skipped section unnumbered without advancing the counter", () => {
      const sections = [
        [makeHeading("H1")], // landing (skipped in coursebook mode)
        [makeHeading("H1")], // chapter 1
        [makeHeading("H1")], // extra — skipped
        [makeHeading("H1")], // chapter 2
      ];
      expect(
        computeSectionNumbersForSections(sections, {
          skipFirst: true,
          skipIndexes: [2],
        }),
      ).toEqual([[""], ["1"], [""], ["2"]]);
    });

    it("keeps sub-heading numbers consistent around a skipped section", () => {
      const sections = [
        [makeHeading("H1")],
        [makeHeading("H1"), makeHeading("H2")],
        [makeHeading("H1")], // extra — skipped
        [makeHeading("H1"), makeHeading("H2")],
      ];
      expect(
        computeSectionNumbersForSections(sections, {
          skipFirst: true,
          skipIndexes: [2],
        }),
      ).toEqual([[""], ["1", "1.1"], [""], ["2", "2.1"]]);
    });

    it("behaves identically to before when skipIndexes is absent", () => {
      const sections = [[makeHeading("H1")], [makeHeading("H1")]];
      expect(computeSectionNumbersForSections(sections)).toEqual([[""], ["1"]]);
    });
  });

  describe("computeCoursebookSectionNumbers", () => {
    it("skips the landing page and extras while preserving chapter numbering", () => {
      const sections = [
        [makeHeading("H1")],
        [makeHeading("H1"), makeHeading("H2")],
        [makeHeading("H1")],
        [makeHeading("H1"), makeHeading("H2")],
      ];
      const chapters = [{ kind: "chapter" }, { kind: "extra" }, { kind: "chapter" }];
      expect(computeCoursebookSectionNumbers(sections, chapters)).toEqual([
        [""],
        ["1", "1.1"],
        [""],
        ["2", "2.1"],
      ]);
    });

    it("numbers a 00- prequel as chapter 0 without advancing chapter 1", () => {
      const sections = [
        [makeHeading("H1")], // landing/overview — unnumbered
        [makeHeading("H1"), makeHeading("H2"), makeHeading("H3"), makeHeading("H2")], // 00- prequel
        [makeHeading("H1"), makeHeading("H2")], // chapter 1
      ];
      const chapters = [
        { kind: "prequel", ordinal: 0 },
        { kind: "chapter", ordinal: 1 },
      ];
      expect(computeCoursebookSectionNumbers(sections, chapters)).toEqual([
        [""],
        ["0", "0.1", "0.1.1", "0.2"],
        ["1", "1.1"],
      ]);
    });

    it("leaves a zero-chapter coursebook unnumbered", () => {
      expect(
        computeCoursebookSectionNumbers([[makeHeading("H1"), makeHeading("H2")]], []),
      ).toEqual([["", ""]]);
    });
  });
});
