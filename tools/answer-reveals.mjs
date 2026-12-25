/**
 * PDF-only answer-reveal relocation.
 *
 * Authors mark in-chapter answers as `<details class="answer-reveal">`.
 * In the app and exported HTML they behave like any other disclosure
 * (inline, collapsed). For PDF, each reveal is moved out of its inline
 * position to the end of its enclosing coursebook section — before a
 * trailing References heading when the chapter has one — converted to
 * a static labelled block under a generated "Answers" heading, with
 * source order preserved. Ordinary `<details>` are untouched.
 *
 * `relocateAnswerReveals` must stay self-contained (no imports, no
 * module-scope references): `tools/export-pdf.mjs` hands the function
 * itself to `page.evaluate`, which serializes its source into the
 * printed page, where the default `document` resolves to the page's
 * document. Tests call it directly with a jsdom document.
 */

export function relocateAnswerReveals(doc = document) {
  function normalizedText(text) {
    return (text || "").trim().replace(/\s+/g, " ");
  }

  function answerLabel(details, summary) {
    const attr = normalizedText(details.getAttribute("data-answer-label"));
    if (attr) {
      return /^answer\b\s*:/i.test(attr) ? attr : `Answer: ${attr}`;
    }
    const summaryText = summary ? normalizedText(summary.textContent) : "";
    // "Show answer" (and kin) is the generic control name, not a label.
    if (summaryText && !/^(show|reveal)?\s*answer$/i.test(summaryText)) {
      return `Answer: ${summaryText}`;
    }
    return "Answer";
  }

  const reveals = [...doc.querySelectorAll("details.answer-reveal")];
  if (reveals.length === 0) return 0;

  // Group by enclosing section, preserving document order within and
  // across groups. Reveals outside any section (not expected in a
  // coursebook export) collect at the end of #content instead.
  const byHost = new Map();
  for (const details of reveals) {
    const host =
      details.closest(".coursebook-section") || doc.querySelector("#content") || doc.body;
    if (!host) continue;
    if (!byHost.has(host)) byHost.set(host, []);
    byHost.get(host).push(details);
  }

  let relocated = 0;
  for (const [host, list] of byHost) {
    // Answers go before a trailing References section when the chapter
    // has one: an h2+ heading titled "References" (optionally numbered,
    // e.g. "4.9 References", carrying a trailing colon, or in longer
    // forms like "References and Further Reading"). Captured before
    // the moves below; re-checked against the host afterwards in case
    // the heading itself was inside a relocated reveal.
    const referencesHeading = [...host.querySelectorAll("h2, h3, h4, h5, h6")].find(
      (heading) =>
        /^(?:[\d.]+\s+)?(?:references?(?:\s+(?:and|&)\s+further\s+reading|\s+list)?|further\s+reading|bibliography)\.?:?$/i.test(
          normalizedText(heading.textContent),
        ),
    );

    const group = doc.createElement("div");
    group.className = "pdf-answers";

    const title = doc.createElement("div");
    title.className = "pdf-answers-title";
    title.textContent = "Answers";
    group.appendChild(title);

    for (const details of list) {
      const summary = details.querySelector(":scope > summary");
      const block = doc.createElement("div");
      block.className = "pdf-answer-block";

      const label = doc.createElement("div");
      label.className = "pdf-answer-label";
      label.textContent = answerLabel(details, summary);
      block.appendChild(label);

      // Move the answer content (everything but the summary control)
      // into the static block, then drop the emptied disclosure.
      for (const child of [...details.childNodes]) {
        if (child.nodeType === 1 && child.tagName === "SUMMARY") continue;
        block.appendChild(child);
      }
      group.appendChild(block);
      details.remove();
      relocated++;
    }

    if (
      referencesHeading &&
      host.contains(referencesHeading) &&
      referencesHeading.parentNode
    ) {
      referencesHeading.parentNode.insertBefore(group, referencesHeading);
    } else {
      host.appendChild(group);
    }
  }
  return relocated;
}
