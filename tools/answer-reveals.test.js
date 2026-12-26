import { describe, it, expect, beforeEach } from "vitest";
import { relocateAnswerReveals } from "./answer-reveals.mjs";

function buildDocument() {
  document.body.innerHTML = `
    <div id="content">
      <section class="coursebook-section" id="s1">
        <h1>Chapter One</h1>
        <p>Prompt one.</p>
        <details class="answer-reveal" data-answer-label="4.2 Arithmetic Operators">
          <summary>Show answer</summary>
          <p>First answer.</p>
          <ul><li>kept item</li></ul>
        </details>
        <details>
          <summary>Ordinary disclosure</summary>
          <p>Ordinary body.</p>
        </details>
        <p>Prompt two.</p>
        <details class="answer-reveal">
          <summary>Exercise 1</summary>
          <p>Second answer.</p>
        </details>
      </section>
      <section class="coursebook-section" id="s2">
        <h1>Chapter Two</h1>
        <p>No answers here.</p>
      </section>
      <section class="coursebook-section" id="s3">
        <h1>Chapter Three</h1>
        <details class="answer-reveal">
          <summary>Show answer</summary>
          <p>Third answer.</p>
        </details>
      </section>
    </div>
  `;
  return document;
}

describe("relocateAnswerReveals (PDF preparation)", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("moves reveals to the end of their own section, preserving order", () => {
    const doc = buildDocument();
    expect(relocateAnswerReveals(doc)).toBe(3);

    const s1 = doc.querySelector("#s1");
    const group = s1.querySelector(":scope > .pdf-answers");
    expect(group).not.toBeNull();
    // The group is the section's last element child.
    expect(s1.lastElementChild).toBe(group);
    expect(group.querySelector(".pdf-answers-title").textContent).toBe("Answers");

    const blocks = [...group.querySelectorAll(".pdf-answer-block")];
    expect(blocks).toHaveLength(2);
    expect(blocks[0].querySelector(".pdf-answer-label").textContent).toBe(
      "Answer: 4.2 Arithmetic Operators",
    );
    expect(blocks[0].textContent).toContain("First answer.");
    expect(blocks[0].textContent).toContain("kept item");
    // Custom summary text is the fallback label.
    expect(blocks[1].querySelector(".pdf-answer-label").textContent).toBe(
      "Answer: Exercise 1",
    );
    expect(blocks[1].textContent).toContain("Second answer.");

    // No answer-reveal disclosures remain anywhere.
    expect(doc.querySelectorAll("details.answer-reveal")).toHaveLength(0);
    // Converted blocks carry no disclosure affordance.
    for (const block of blocks) {
      expect(block.querySelector("summary")).toBeNull();
      expect(block.querySelector("details")).toBeNull();
    }
  });

  it("leaves ordinary disclosures inline and untouched", () => {
    const doc = buildDocument();
    relocateAnswerReveals(doc);

    const s1 = doc.querySelector("#s1");
    const ordinary = s1.querySelector(":scope > details:not(.answer-reveal)");
    expect(ordinary).not.toBeNull();
    expect(ordinary.querySelector("summary").textContent).toBe("Ordinary disclosure");
    expect(ordinary.textContent).toContain("Ordinary body.");
    // Still ahead of the collected answers group, in its inline spot.
    expect(
      ordinary.compareDocumentPosition(s1.querySelector(".pdf-answers")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("adds no answers heading to sections without reveals", () => {
    const doc = buildDocument();
    relocateAnswerReveals(doc);
    expect(doc.querySelector("#s2 .pdf-answers")).toBeNull();
    expect(doc.querySelector("#s2").textContent).toContain("No answers here.");
  });

  it("groups each chapter's answers separately (no leaking across chapters)", () => {
    const doc = buildDocument();
    relocateAnswerReveals(doc);

    const s3Group = doc.querySelector("#s3 .pdf-answers");
    expect(s3Group).not.toBeNull();
    const blocks = s3Group.querySelectorAll(".pdf-answer-block");
    expect(blocks).toHaveLength(1);
    expect(blocks[0].textContent).toContain("Third answer.");
    // Generic "Show answer" summary falls back to plain "Answer".
    expect(blocks[0].querySelector(".pdf-answer-label").textContent).toBe("Answer");
    // Chapter one's answers did not leak into chapter three.
    expect(s3Group.textContent).not.toContain("First answer.");
    expect(doc.querySelector("#s1 .pdf-answers").textContent).not.toContain(
      "Third answer.",
    );
  });

  it("does not double an already-prefixed data label", () => {
    document.body.innerHTML = `
      <div id="content"><section class="coursebook-section">
        <details class="answer-reveal" data-answer-label="Answer: 9.1 Foo">
          <summary>Show answer</summary><p>Body.</p>
        </details>
      </section></div>`;
    relocateAnswerReveals(document);
    expect(document.querySelector(".pdf-answer-label").textContent).toBe(
      "Answer: 9.1 Foo",
    );
  });

  it("uses the paired Try It Yourself prompt label for the answer card", () => {
    document.body.innerHTML = `
      <div id="content"><section class="coursebook-section">
        <details class="answer-reveal" data-prompt-label="Try It Yourself 2.1 — From Folder to Program" data-answer-label="From Folder to Program">
          <summary>Show answer</summary><p>Body.</p>
        </details>
      </section></div>`;
    relocateAnswerReveals(document);
    expect(document.querySelector(".pdf-answer-label").textContent).toBe(
      "Try It Yourself 2.1 — From Folder to Program",
    );
  });

  it("falls back to plain Answer when there is no label or summary", () => {
    document.body.innerHTML = `
      <div id="content"><section class="coursebook-section">
        <details class="answer-reveal"><p>Bare body.</p></details>
      </section></div>`;
    expect(relocateAnswerReveals(document)).toBe(1);
    expect(document.querySelector(".pdf-answer-label").textContent).toBe("Answer");
    expect(document.querySelector(".pdf-answer-block").textContent).toContain(
      "Bare body.",
    );
  });

  it("is a no-op without reveals and idempotent when re-run", () => {
    document.body.innerHTML = `
      <div id="content"><section class="coursebook-section">
        <p>Plain.</p><details><summary>X</summary><p>Y</p></details>
      </section></div>`;
    expect(relocateAnswerReveals(document)).toBe(0);
    expect(document.querySelector(".pdf-answers")).toBeNull();

    const doc = buildDocument();
    relocateAnswerReveals(doc);
    expect(relocateAnswerReveals(doc)).toBe(0);
    expect(doc.querySelectorAll(".pdf-answers-title")).toHaveLength(2);
    expect(doc.querySelectorAll(".pdf-answer-block")).toHaveLength(3);
  });

  it("places answers before a trailing References section", () => {
    document.body.innerHTML = `
      <div id="content"><section class="coursebook-section">
        <h1>Chapter Four</h1>
        <p>Prompt.</p>
        <details class="answer-reveal" data-answer-label="4.2 Arithmetic Operators">
          <summary>Show answer</summary>
          <p>The answer.</p>
        </details>
        <h2><span class="heading-number">4.9</span> References</h2>
        <ul><li>Some citation.</li></ul>
      </section></div>`;
    expect(relocateAnswerReveals(document)).toBe(1);

    const section = document.querySelector(".coursebook-section");
    const group = section.querySelector(":scope > .pdf-answers");
    const heading = section.querySelector("h2");
    expect(group).not.toBeNull();
    // Answers come first, References (with its list) after them.
    expect(
      group.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(section.lastElementChild.textContent).toContain("Some citation.");
    expect(section.querySelector(".pdf-answer-block").textContent).toContain(
      "The answer.",
    );
  });

  it("matches a numbered References and Further Reading heading", () => {
    document.body.innerHTML = `
      <div id="content"><section class="coursebook-section">
        <h1>Chapter</h1>
        <details class="answer-reveal"><summary>Show answer</summary><p>A.</p></details>
        <h2><span class="heading-number">9.1</span> References and Further Reading</h2>
        <p>Cited.</p>
      </section></div>`;
    relocateAnswerReveals(document);
    const group = document.querySelector(".pdf-answers");
    const heading = document.querySelector("h2");
    expect(
      group.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("matches a References heading numbered with a trailing dot", () => {
    document.body.innerHTML = `
      <div id="content"><section class="coursebook-section">
        <h1>Chapter</h1>
        <details class="answer-reveal"><summary>Show answer</summary><p>A.</p></details>
        <h2><span class="heading-number">4.9.</span> References</h2>
        <p>Cited.</p>
      </section></div>`;
    relocateAnswerReveals(document);
    const group = document.querySelector(".pdf-answers");
    const heading = document.querySelector("h2");
    expect(
      group.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("matches a singular, colon-carrying References heading", () => {
    document.body.innerHTML = `
      <div id="content"><section class="coursebook-section">
        <h1>Chapter</h1>
        <details class="answer-reveal"><summary>Show answer</summary><p>A.</p></details>
        <h3>Reference:</h3>
        <p>Cited.</p>
      </section></div>`;
    relocateAnswerReveals(document);
    const group = document.querySelector(".pdf-answers");
    const heading = document.querySelector("h3");
    expect(
      group.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("ignores headings that merely mention references", () => {
    document.body.innerHTML = `
      <div id="content"><section class="coursebook-section">
        <h1>Chapter</h1>
        <details class="answer-reveal"><summary>Show answer</summary><p>A.</p></details>
        <h2>References to the Python Docs</h2>
        <p>About references.</p>
      </section></div>`;
    relocateAnswerReveals(document);
    const section = document.querySelector(".coursebook-section");
    // No exact References section: the group stays at the very end.
    expect(section.lastElementChild).toBe(section.querySelector(".pdf-answers"));
  });

  it("places answers before the nested References wrapper of the exported page", () => {
    document.body.innerHTML = `
      <div id="content">
        <section class="coursebook-section" id="ch">
          <section>
            <h1><span class="heading-number">4 </span>Operators</h1>
            <p>Prompt.</p>
            <details class="answer-reveal" data-answer-label="4.2 Operators">
              <summary>Show answer</summary>
              <p>The answer.</p>
            </details>
          </section>
          <section>
            <h2><span class="heading-number">4.1 </span>Precedence</h2>
            <p>Subsection content.</p>
          </section>
          <section id="refs-wrapper">
            <h2><span class="heading-number">4.9 </span>References and Further Reading</h2>
            <ul><li>Citation.</li></ul>
          </section>
        </section>
      </div>`;
    expect(relocateAnswerReveals(document)).toBe(1);

    const chapter = document.querySelector("#ch");
    const group = chapter.querySelector(":scope > .pdf-answers");
    const refsWrapper = document.querySelector("#refs-wrapper");
    expect(group).not.toBeNull();
    // Direct child of the chapter section, immediately before the whole
    // References wrapper (not nested inside it before the h2).
    expect(group.nextElementSibling).toBe(refsWrapper);
    expect(chapter.lastElementChild).toBe(refsWrapper);
    expect(refsWrapper.querySelector(".pdf-answers")).toBeNull();
  });

  it("ignores a mid-chapter References heading and appends at the end", () => {
    document.body.innerHTML = `
      <div id="content"><section class="coursebook-section">
        <h1>Chapter</h1>
        <details class="answer-reveal"><summary>Show answer</summary><p>A.</p></details>
        <h2>References and Further Reading</h2>
        <p>Mid-chapter references.</p>
        <h2>Summary</h2>
        <p>Closing section.</p>
      </section></div>`;
    relocateAnswerReveals(document);
    const section = document.querySelector(".coursebook-section");
    // The References heading is not the trailing heading, so the group
    // goes at the very end (after Summary), not before References.
    expect(section.lastElementChild).toBe(section.querySelector(".pdf-answers"));
    expect(section.querySelector(".pdf-answers").textContent).not.toContain(
      "Mid-chapter references.",
    );
  });

  it("does not treat headings inside disclosures as the trailing References section", () => {
    document.body.innerHTML = `
      <div id="content"><section class="coursebook-section">
        <h1>Chapter</h1>
        <details class="answer-reveal" data-answer-label="1.1 Q">
          <summary>Show answer</summary>
          <h2>References</h2>
          <p>Cited inside the answer.</p>
        </details>
      </section></div>`;
    relocateAnswerReveals(document);
    const section = document.querySelector(".coursebook-section");
    const group = section.querySelector(".pdf-answers");
    expect(section.lastElementChild).toBe(group);
    // The reveal's own heading moved into the answer block as content.
    expect(group.querySelector(".pdf-answer-block h2").textContent).toBe("References");
  });

  it("preserves a disclosure id on the relocated answer block", () => {
    document.body.innerHTML = `
      <div id="content"><section class="coursebook-section">
        <h1>Chapter</h1>
        <p>See <a href="#answer-1">the answer</a>.</p>
        <details class="answer-reveal" id="answer-1">
          <summary>Show answer</summary>
          <p>Body.</p>
        </details>
      </section></div>`;
    expect(relocateAnswerReveals(document)).toBe(1);
    const block = document.querySelector(".pdf-answer-block");
    expect(block.id).toBe("answer-1");
    expect(document.getElementById("answer-1")).toBe(block);
  });

  it("handles label and generic-summary variants", () => {
    document.body.innerHTML = `
      <div id="content">
        <section class="coursebook-section" id="a">
          <h1>A</h1>
          <details class="answer-reveal" data-answer-label="Answer">
            <summary>Show answer</summary><p>x</p>
          </details>
        </section>
        <section class="coursebook-section" id="b">
          <h1>B</h1>
          <details class="answer-reveal" data-answer-label="answer - 4.2">
            <summary>Show answer</summary><p>x</p>
          </details>
        </section>
        <section class="coursebook-section" id="c">
          <h1>C</h1>
          <details class="answer-reveal">
            <summary>Show the answer</summary><p>x</p>
          </details>
        </section>
        <section class="coursebook-section" id="d">
          <h1>D</h1>
          <details class="answer-reveal">
            <summary>Show answer:</summary><p>x</p>
          </details>
        </section>
        <section class="coursebook-section" id="e">
          <h1>E</h1>
          <details class="answer-reveal">
            <summary>Question 5</summary><p>x</p>
          </details>
        </section>
      </div>`;
    expect(relocateAnswerReveals(document)).toBe(5);
    const labelOf = (id) =>
      document.querySelector(`#${id} .pdf-answer-label`).textContent;
    expect(labelOf("a")).toBe("Answer");
    expect(labelOf("b")).toBe("answer - 4.2");
    expect(labelOf("c")).toBe("Answer");
    expect(labelOf("d")).toBe("Answer");
    expect(labelOf("e")).toBe("Answer: Question 5");
  });
});
