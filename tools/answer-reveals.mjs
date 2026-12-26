/**
 * PDF-only answer-reveal relocation.
 *
 * Authors mark in-chapter answers as `<details class="answer-reveal">`.
 * In the app and exported HTML they behave like any other disclosure
 * (inline, collapsed). For PDF, each reveal is moved out of its inline
 * position to the end of its enclosing coursebook section — before a
 * trailing References heading when the section has one — converted to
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
    const promptLabel = normalizedText(details.getAttribute("data-prompt-label"));
    if (promptLabel) return promptLabel;
    const attr = normalizedText(details.getAttribute("data-answer-label"));
    if (attr) {
      // A label that already starts with "Answer" is used as authored
      // ("Answer", "answer - 4.2", "Answer: 9.1 Foo") instead of doubled.
      return /^answer\b/i.test(attr) ? attr : `Answer: ${attr}`;
    }
    const summaryText = summary ? normalizedText(summary.textContent) : "";
    // Generic control names ("Show answer", "Show the answer", "Reveal
    // answer:", ...) are not labels.
    if (
      summaryText &&
      !/^(?:(?:show|reveal|view|see|check)\s+)?(?:the\s+)?answer\s*[.:]?$/i.test(
        summaryText,
      )
    ) {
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
    // has one. Only the last top-level heading of the section counts
    // (headings inside disclosures or reveals are body content, not the
    // chapter's trailing section): an h2+ heading titled "References"
    // (optionally numbered, e.g. "4.9 References", carrying a trailing
    // colon, or in longer forms like "References and Further Reading").
    const topLevelHeadings = [...host.querySelectorAll("h1, h2, h3, h4, h5, h6")].filter(
      (heading) => !heading.closest("details"),
    );
    const lastHeading = topLevelHeadings[topLevelHeadings.length - 1];
    const referencesHeading =
      lastHeading &&
      /^H[2-6]$/.test(lastHeading.tagName) &&
      /^(?:[\d.]+\s+)?(?:references?(?:\s+(?:and|&)\s+further\s+reading|\s+list)?|further\s+reading|bibliography)\.?:?$/i.test(
        normalizedText(lastHeading.textContent),
      )
        ? lastHeading
        : null;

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
      if (details.id) block.id = details.id;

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

    // Insert the group before the References block as a whole: the h2
    // lives in a nested wrapper section in the real exported page, and
    // the group belongs after that section's preceding content, not
    // inside the References wrapper.
    let insertBefore = referencesHeading;
    while (insertBefore && insertBefore.parentNode !== host) {
      insertBefore = insertBefore.parentNode;
    }
    if (insertBefore && insertBefore.parentNode === host) {
      host.insertBefore(group, insertBefore);
    } else {
      host.appendChild(group);
    }
  }
  return relocated;
}
