// @vitest-environment node
import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { TextDecoder } from "node:util";
import { PDFDocument, PDFName } from "pdf-lib";
import {
  PDF_METADATA,
  applyPdfMetadata,
  buildXmpMetadata,
  normalizePdfMetadata,
  writePdfMetadata,
} from "./pdf-metadata.mjs";

const COURSE_TITLE = "COMP 1510: Programming Methods";
const FULL_METADATA = {
  author: "Ada Lovelace",
  subject: "Programming coursebook",
  keywords: ["Python", "coursebook"],
  language: "en-CA",
};

function decodePdfString(value) {
  return typeof value?.decodeText === "function"
    ? value.decodeText()
    : String(value ?? "");
}

function xmpFromDoc(doc) {
  const ref = doc.catalog.get(PDFName.of("Metadata"));
  expect(ref).toBeDefined();
  const stream = doc.context.lookup(ref);
  expect(stream).toBeTruthy();
  expect(String(stream.dict.get(PDFName.of("Type")))).toBe("/Metadata");
  expect(String(stream.dict.get(PDFName.of("Subtype")))).toBe("/XML");
  return new TextDecoder().decode(stream.getContents());
}

async function createPdfWithMetadata(metadata) {
  const doc = await PDFDocument.create();
  doc.addPage();
  applyPdfMetadata(doc, COURSE_TITLE, metadata);
  return PDFDocument.load(await doc.save());
}

describe("PDF metadata", () => {
  it("ships with no hardcoded author or course-specific defaults", () => {
    expect(PDF_METADATA.author).toBeNull();
    expect(PDF_METADATA.subject).toBeNull();
    expect(PDF_METADATA.keywords).toEqual([]);
    expect(PDF_METADATA.language).toBeNull();
  });

  it("normalizes optional text and keyword inputs", () => {
    expect(
      normalizePdfMetadata({
        author: "  Ada Lovelace ",
        subject: "  ",
        keywords: "one, two, ",
        language: " en-CA ",
      }),
    ).toEqual({
      author: "Ada Lovelace",
      subject: null,
      keywords: ["one", "two"],
      language: "en-CA",
    });
  });

  it("builds an XMP packet with matching fields and no conformance claim", () => {
    const xmp = buildXmpMetadata({
      title: 'A & B <Course> "Test"',
      author: "Ada 'L' Lovelace",
      subject: "Desc & more",
      keywords: ["one", "two"],
      language: "en-CA",
    });
    expect(xmp).toContain("<dc:title>");
    expect(xmp).toContain("A &amp; B &lt;Course&gt; &quot;Test&quot;");
    expect(xmp).toContain("<dc:creator>");
    expect(xmp).toContain("Ada &apos;L&apos; Lovelace");
    expect(xmp).toContain("<dc:description>");
    expect(xmp).toContain("Desc &amp; more");
    expect(xmp).toContain("<dc:subject>");
    expect(xmp).toContain("<rdf:li>one</rdf:li>");
    expect(xmp).toContain("<rdf:li>two</rdf:li>");
    expect(xmp).toContain("<dc:language>");
    expect(xmp).toContain("en-CA");
    expect(xmp).not.toMatch(/pdfuaid|PDF\/UA/i);
  });

  it("applies supplied info fields, /Lang, and an XMP metadata stream", async () => {
    const doc = await createPdfWithMetadata(FULL_METADATA);
    expect(doc.getTitle()).toBe(COURSE_TITLE);
    expect(doc.getAuthor()).toBe("Ada Lovelace");
    expect(doc.getSubject()).toBe("Programming coursebook");
    expect(doc.getKeywords()).toBe("Python coursebook");
    expect(decodePdfString(doc.catalog.lookup(PDFName.of("Lang")))).toBe("en-CA");

    const xmp = xmpFromDoc(doc);
    expect(xmp).toContain(COURSE_TITLE);
    expect(xmp).toContain("Ada Lovelace");
    expect(xmp).toContain("Programming coursebook");
    expect(xmp).toContain("<rdf:li>Python</rdf:li>");
    expect(xmp).toContain("<rdf:li>coursebook</rdf:li>");
    expect(xmp).toContain("<rdf:li>en-CA</rdf:li>");
  });

  it("leaves optional metadata unset when none is supplied", async () => {
    const doc = await createPdfWithMetadata();
    expect(doc.getTitle()).toBe(COURSE_TITLE);
    expect(doc.getAuthor()).toBeUndefined();
    expect(doc.getSubject()).toBeUndefined();
    expect(doc.getKeywords()).toBeUndefined();
    expect(doc.catalog.lookup(PDFName.of("Lang"))).toBeUndefined();

    const xmp = xmpFromDoc(doc);
    expect(xmp).toContain(COURSE_TITLE);
    expect(xmp).not.toContain("<dc:creator>");
    expect(xmp).not.toContain("<dc:description>");
    expect(xmp).not.toContain("<dc:subject>");
    expect(xmp).not.toContain("<dc:language>");
  });

  it("writes metadata to a PDF file for the no-header path", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "coursebookmd-metadata-"));
    const file = path.join(dir, "test.pdf");
    try {
      const doc = await PDFDocument.create();
      doc.addPage();
      await fs.writeFile(file, await doc.save());

      await writePdfMetadata(file, "Another & Title", FULL_METADATA);
      const reloaded = await PDFDocument.load(await fs.readFile(file));
      expect(reloaded.getTitle()).toBe("Another & Title");
      expect(reloaded.getAuthor()).toBe("Ada Lovelace");
      expect(reloaded.getSubject()).toBe("Programming coursebook");
      expect(reloaded.getKeywords()).toBe("Python coursebook");
      expect(decodePdfString(reloaded.catalog.lookup(PDFName.of("Lang")))).toBe("en-CA");
      const xmp = xmpFromDoc(reloaded);
      expect(xmp).toContain("Another &amp; Title");
      expect(xmp).toContain("Programming coursebook");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
