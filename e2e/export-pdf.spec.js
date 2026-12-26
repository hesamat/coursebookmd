import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test, expect } from "@playwright/test";
import { PDFDocument, PDFName } from "pdf-lib";
import { relocateAnswerReveals } from "../tools/answer-reveals.mjs";

const run = promisify(execFile);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const toolPath = path.join(projectRoot, "tools", "export-pdf.mjs");

const FIXTURE_FILES = {
  "coursebook.md": [
    "# PDF Export Test Course",
    "",
    "An overview paragraph.",
    "",
    "- [Alpha Chapter](chapters/01-alpha.md)",
    "- [Beta Chapter](chapters/02-beta.md)",
    "- [Gamma Chapter](chapters/03-gamma.md)",
    "",
  ].join("\n"),
  "chapters/01-alpha.md": [
    "# Alpha Chapter",
    "",
    "Intro paragraph with `code`.",
    "",
    "```js",
    "const alpha = 1;",
    "```",
    "",
  ].join("\n"),
  "chapters/02-beta.md": [
    "# Beta Chapter",
    "",
    "Beta paragraph.",
    "",
    "- item one",
    "- item two",
    "",
  ].join("\n"),
  "chapters/03-gamma.md": ["# Gamma Chapter", "", "Gamma paragraph.", ""].join("\n"),
};

const fixtureRoots = [];
test.afterAll(async () => {
  await Promise.all(
    fixtureRoots.map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

async function writeFixtureCoursebook({ withExtra = false, withAnswers = false } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "coursebook-pdf-e2e-"));
  const files = { ...FIXTURE_FILES };
  if (withAnswers) {
    files["chapters/01-alpha.md"] = [
      "# Alpha Chapter",
      "",
      "Intro paragraph with `code`.",
      "",
      '<details class="answer-reveal" data-answer-label="1.1 First Question">',
      "<summary>Show answer</summary>",
      "",
      "First answer body.",
      "",
      "</details>",
      "",
      "<details>",
      "<summary>Ordinary disclosure</summary>",
      "",
      "Ordinary body stays inline.",
      "",
      "</details>",
      "",
      '<details class="answer-reveal">',
      "<summary>Second Question</summary>",
      "",
      "Second answer body.",
      "",
      "</details>",
      "",
    ].join("\n");
    files["chapters/03-gamma.md"] = [
      "# Gamma Chapter",
      "",
      "Gamma paragraph.",
      "",
      '<details class="answer-reveal">',
      "<summary>Show answer</summary>",
      "",
      "Gamma answer body.",
      "",
      "</details>",
      "",
      "## References and Further Reading",
      "",
      "- Gamma reference.",
      "",
    ].join("\n");
  }
  if (withExtra) {
    files["coursebook.md"] = files["coursebook.md"].replace(
      "An overview paragraph.",
      "An overview paragraph.\n\n[Companion](extra.md)",
    );
    files["extra.md"] = "# Companion\n\nExtra reading.\n";
  }
  for (const [relativePath, content] of Object.entries(files)) {
    const filePath = path.join(root, relativePath);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content);
  }
  fixtureRoots.push(root);
  return root;
}

function runTool(args) {
  return run(process.execPath, [toolPath, ...args], {
    cwd: projectRoot,
    timeout: 180000,
  });
}

async function expectPdf(filePath) {
  const bytes = await fs.readFile(filePath);
  expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  expect(bytes.length).toBeGreaterThan(1000);
}

function pdfLanguage(doc) {
  const value = doc.catalog.lookup(PDFName.of("Lang"));
  if (!value) return undefined;
  return typeof value.decodeText === "function" ? value.decodeText() : String(value);
}

test("writes one whole-book PDF by default", async () => {
  test.setTimeout(240000);
  const root = await writeFixtureCoursebook();
  const outDir = path.join(root, "out");

  const { stdout } = await runTool([
    path.join(root, "coursebook.md"),
    "--out-dir",
    outDir,
    "--no-header",
  ]);

  expect(stdout).toContain("from 4 section(s)");
  const pdfPath = path.join(outDir, "coursebook.pdf");
  await expectPdf(pdfPath);
  const defaultPdf = await PDFDocument.load(await fs.readFile(pdfPath));
  expect(defaultPdf.getAuthor()).toBeUndefined();
  expect(defaultPdf.getSubject()).toBeUndefined();
});

test("--split chapters writes one PDF per chapter", async () => {
  test.setTimeout(240000);
  const root = await writeFixtureCoursebook();
  const outDir = path.join(root, "out");

  const { stdout } = await runTool([
    path.join(root, "coursebook.md"),
    "--out-dir",
    outDir,
    "--no-header",
    "--split",
    "chapters",
  ]);

  const names = (await fs.readdir(outDir)).sort();
  expect(names).toEqual([
    "01-alpha-chapter.pdf",
    "02-beta-chapter.pdf",
    "03-gamma-chapter.pdf",
  ]);
  expect(stdout.match(/from 1 section\(s\)/g)).toHaveLength(3);
  for (const name of names) {
    await expectPdf(path.join(outDir, name));
  }
});

test("--chapters selects a subset", async () => {
  test.setTimeout(240000);
  const root = await writeFixtureCoursebook();
  const outDir = path.join(root, "out");

  const { stdout } = await runTool([
    path.join(root, "coursebook.md"),
    "-o",
    path.join(outDir, "subset.pdf"),
    "--chapters",
    "1-2",
    "--no-header",
    "--author",
    "Ada Lovelace",
    "--subject",
    "Subset subject",
    "--keywords",
    "python, subset",
    "--language",
    "en-CA",
  ]);

  expect(stdout).toContain("from 2 section(s)");
  const subsetPath = path.join(outDir, "subset.pdf");
  await expectPdf(subsetPath);
  const subsetPdf = await PDFDocument.load(await fs.readFile(subsetPath));
  expect(subsetPdf.getAuthor()).toBe("Ada Lovelace");
  expect(subsetPdf.getSubject()).toBe("Subset subject");
  expect(subsetPdf.getKeywords()).toBe("python subset");
  expect(pdfLanguage(subsetPdf)).toBe("en-CA");
});

test("numeric chapter selection skips extras while slug selection includes them", async () => {
  test.setTimeout(240000);
  const root = await writeFixtureCoursebook({ withExtra: true });
  const outDir = path.join(root, "out");
  const numeric = await runTool([
    path.join(root, "coursebook.md"),
    "-o",
    path.join(outDir, "numbered.pdf"),
    "--chapters",
    "2-3",
    "--no-header",
  ]);
  expect(numeric.stdout).toContain("from 2 section(s)");
  await expectPdf(path.join(outDir, "numbered.pdf"));

  const extra = await runTool([
    path.join(root, "coursebook.md"),
    "-o",
    path.join(outDir, "extra.pdf"),
    "--chapters",
    "companion",
    "--no-header",
  ]);
  expect(extra.stdout).toContain("from 1 section(s)");
  await expectPdf(path.join(outDir, "extra.pdf"));
});

test("--presets produces named outputs", async () => {
  test.setTimeout(240000);
  const root = await writeFixtureCoursebook();
  const outDir = path.join(root, "out");
  const presetsPath = path.join(root, "presets.json");
  await fs.writeFile(
    presetsPath,
    JSON.stringify({
      term: "Fall 2026",
      institution: "Test Institute",
      campus: "Downtown Campus",
      author: "Preset Author",
      subject: "Preset Subject",
      keywords: ["preset", "meta"],
      language: "en-GB",
      outputs: [
        { name: "Full Book" },
        { name: "Part One", chapters: "1-2", label: "Week 1" },
      ],
    }),
  );

  const { stdout } = await runTool([
    path.join(root, "coursebook.md"),
    "--presets",
    presetsPath,
    "--out-dir",
    outDir,
  ]);

  expect(stdout).toContain("from 4 section(s)");
  expect(stdout).toContain("from 2 section(s)");
  const fullPdfPath = path.join(outDir, "Full Book.pdf");
  await expectPdf(fullPdfPath);
  await expectPdf(path.join(outDir, "Part One.pdf"));
  const fullPdf = await PDFDocument.load(await fs.readFile(fullPdfPath));
  expect(fullPdf.getAuthor()).toBe("Preset Author");
  expect(fullPdf.getSubject()).toBe("Preset Subject");
  expect(fullPdf.getKeywords()).toBe("preset meta");
  expect(pdfLanguage(fullPdf)).toBe("en-GB");
});

test("answer reveals are relocated once across preset outputs", async ({ page }) => {
  test.setTimeout(240000);
  const root = await writeFixtureCoursebook({ withAnswers: true });
  const outDir = path.join(root, "out");
  const presetsPath = path.join(root, "presets.json");
  await fs.writeFile(
    presetsPath,
    JSON.stringify({
      outputs: [
        { name: "Full Book" },
        { name: "Part One", chapters: "1-2", label: "Week 1" },
      ],
    }),
  );

  const { stdout } = await runTool([
    path.join(root, "coursebook.md"),
    "--presets",
    presetsPath,
    "--out-dir",
    outDir,
    "--no-header",
    "--keep-html",
  ]);

  // Two reveals in Alpha, one in Gamma, none in Beta: relocation runs
  // once on the shared page, so both outputs print successfully with
  // one relocation line (no per-output duplication).
  expect(stdout.match(/Relocated \d+ answer reveal\(s\)[^\n]*/g)).toEqual([
    "Relocated 3 answer reveal(s) to section ends.",
  ]);
  expect(stdout).toContain("from 4 section(s)");
  expect(stdout).toContain("from 2 section(s)");
  await expectPdf(path.join(outDir, "Full Book.pdf"));
  await expectPdf(path.join(outDir, "Part One.pdf"));

  // The kept HTML is the exported document before PDF preparation: the
  // reveals are still inline <details> and no Answers block exists.
  const keptHtmlPath = path.join(outDir, "coursebook.html");
  const rawHtml = await fs.readFile(keptHtmlPath, "utf8");
  expect(rawHtml).toContain('class="answer-reveal"');
  expect(rawHtml).not.toContain("pdf-answers");

  // Run the same relocation step the tool runs, in a real browser on the
  // real exported page structure (headings are wrapped in nested
  // sections once the viewer boots).
  await page.goto(pathToFileURL(keptHtmlPath).href, { waitUntil: "load" });
  await expect(page.locator("#chapterList .chapter-item-wrapper").first()).toBeVisible({
    timeout: 30000,
  });
  await page.waitForFunction(
    () => document.querySelector("#content .coursebook-section section"),
    { timeout: 30000 },
  );
  expect(await page.evaluate(relocateAnswerReveals)).toBe(3);
  // Re-running must not duplicate anything.
  expect(await page.evaluate(relocateAnswerReveals)).toBe(0);

  const dom = await page.evaluate(() => {
    const sections = [...document.querySelectorAll("#content .coursebook-section")];
    const byHeading = (title) =>
      sections.find((section) =>
        section.querySelector("h1")?.textContent.includes(title),
      );
    const alpha = byHeading("Alpha Chapter");
    const beta = byHeading("Beta Chapter");
    const gamma = byHeading("Gamma Chapter");
    const alphaGroup = alpha?.querySelector(":scope > .pdf-answers");
    const alphaBlocks = [...(alphaGroup?.querySelectorAll(".pdf-answer-block") ?? [])];
    const gammaGroup = gamma?.querySelector(":scope > .pdf-answers");
    const gammaHeading = [...(gamma?.querySelectorAll("h2") ?? [])].find((h) =>
      h.textContent.includes("References and Further Reading"),
    );
    const gammaRefsWrapper = gammaHeading?.closest("section");
    return {
      answersGroups: document.querySelectorAll(".pdf-answers").length,
      answerBlocks: document.querySelectorAll(".pdf-answer-block").length,
      alphaLabels: alphaBlocks.map(
        (block) => block.querySelector(".pdf-answer-label")?.textContent,
      ),
      alphaBodies: alphaBlocks.map((block) => block.textContent),
      alphaAnswerReveals: alpha?.querySelectorAll("details.answer-reveal").length,
      alphaOrdinary: [
        ...(alpha?.querySelectorAll("details:not(.answer-reveal)") ?? []),
      ].map((details) => details.querySelector("summary")?.textContent),
      alphaGroupDirect: alphaGroup?.parentElement === alpha,
      alphaGroupLast: alpha?.lastElementChild === alphaGroup,
      gammaGroupDirect: gammaGroup?.parentElement === gamma,
      gammaBeforeReferencesWrapper: gammaGroup?.nextElementSibling === gammaRefsWrapper,
      gammaOutsideReferencesWrapper:
        !!gammaRefsWrapper && !gammaRefsWrapper.contains(gammaGroup),
      gammaLabel: gammaGroup?.querySelector(".pdf-answer-label")?.textContent,
      gammaContainsAnswer: gammaGroup?.textContent.includes("Gamma answer body."),
      betaHasAnswers: !!beta?.querySelector(".pdf-answers"),
    };
  });

  expect(dom.answersGroups).toBe(2);
  expect(dom.answerBlocks).toBe(3);
  expect(dom.alphaLabels).toEqual([
    "Answer: 1.1 First Question",
    "Answer: Second Question",
  ]);
  expect(dom.alphaBodies[0]).toContain("First answer body.");
  expect(dom.alphaBodies[1]).toContain("Second answer body.");
  expect(dom.alphaAnswerReveals).toBe(0);
  expect(dom.alphaOrdinary).toEqual(["Ordinary disclosure"]);
  expect(dom.alphaGroupDirect).toBe(true);
  expect(dom.alphaGroupLast).toBe(true);
  expect(dom.gammaGroupDirect).toBe(true);
  expect(dom.gammaBeforeReferencesWrapper).toBe(true);
  expect(dom.gammaOutsideReferencesWrapper).toBe(true);
  expect(dom.gammaLabel).toBe("Answer");
  expect(dom.gammaContainsAnswer).toBe(true);
  expect(dom.betaHasAnswers).toBe(false);
});

test("answer reveals are relocated once for --split outputs", async () => {
  test.setTimeout(240000);
  const root = await writeFixtureCoursebook({ withAnswers: true });
  const outDir = path.join(root, "out");

  const { stdout } = await runTool([
    path.join(root, "coursebook.md"),
    "--out-dir",
    outDir,
    "--no-header",
    "--split",
    "chapters",
  ]);

  expect(stdout.match(/Relocated \d+ answer reveal\(s\)[^\n]*/g)).toEqual([
    "Relocated 3 answer reveal(s) to section ends.",
  ]);
  expect(stdout.match(/from 1 section\(s\)/g)).toHaveLength(3);
  const names = (await fs.readdir(outDir)).sort();
  expect(names).toEqual([
    "01-alpha-chapter.pdf",
    "02-beta-chapter.pdf",
    "03-gamma-chapter.pdf",
  ]);
  for (const name of names) {
    await expectPdf(path.join(outDir, name));
  }
});
