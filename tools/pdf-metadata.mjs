import fs from "node:fs/promises";
import { PDFDocument, PDFName } from "pdf-lib";

/** Default (empty) metadata; callers supply author/subject/keywords/language. */
export const PDF_METADATA = {
  author: null,
  subject: null,
  keywords: [],
  language: null,
};

function cleanText(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Normalize optional author/subject/keywords/language metadata from CLI or
 * preset input. Keywords accept an array or a comma-separated string.
 */
export function normalizePdfMetadata(metadata = {}) {
  const keywords = Array.isArray(metadata.keywords)
    ? metadata.keywords
        .map((keyword) => (typeof keyword === "string" ? keyword.trim() : ""))
        .filter(Boolean)
    : typeof metadata.keywords === "string"
      ? metadata.keywords
          .split(",")
          .map((keyword) => keyword.trim())
          .filter(Boolean)
      : [];
  return {
    author: cleanText(metadata.author),
    subject: cleanText(metadata.subject),
    keywords,
    language: cleanText(metadata.language),
  };
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** Encode UTF-8 bytes as a binary string for pdf-lib's stream helper. */
function utf8ByteString(text) {
  let bytes = "";
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code <= 0x7f) {
      bytes += char;
    } else if (code <= 0x7ff) {
      bytes += String.fromCharCode(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code <= 0xffff) {
      bytes += String.fromCharCode(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes += String.fromCharCode(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return bytes;
}

/**
 * Build an XMP packet matching the document information dictionary.
 * Optional fields are omitted when not supplied. No PDF/UA or PDF/A
 * conformance claim is included.
 */
export function buildXmpMetadata({ title, author, subject, keywords, language }) {
  const keywordList = Array.isArray(keywords) ? keywords : [];
  const parts = [
    '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
    '  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '    <rdf:Description rdf:about=""',
    '      xmlns:dc="http://purl.org/dc/elements/1.1/"',
    '      xmlns:pdf="http://ns.adobe.com/pdf/1.3/">',
    "      <dc:title>",
    "        <rdf:Alt>",
    `          <rdf:li xml:lang="x-default">${escapeXml(title)}</rdf:li>`,
    "        </rdf:Alt>",
    "      </dc:title>",
  ];
  if (author) {
    parts.push(
      "      <dc:creator>",
      "        <rdf:Seq>",
      `          <rdf:li>${escapeXml(author)}</rdf:li>`,
      "        </rdf:Seq>",
      "      </dc:creator>",
    );
  }
  if (subject) {
    parts.push(
      "      <dc:description>",
      "        <rdf:Alt>",
      `          <rdf:li xml:lang="x-default">${escapeXml(subject)}</rdf:li>`,
      "        </rdf:Alt>",
      "      </dc:description>",
    );
  }
  if (keywordList.length > 0) {
    parts.push(
      "      <dc:subject>",
      "        <rdf:Bag>",
      ...keywordList.map((keyword) => `          <rdf:li>${escapeXml(keyword)}</rdf:li>`),
      "        </rdf:Bag>",
      "      </dc:subject>",
    );
  }
  if (language) {
    parts.push(
      "      <dc:language>",
      "        <rdf:Bag>",
      `          <rdf:li>${escapeXml(language)}</rdf:li>`,
      "        </rdf:Bag>",
      "      </dc:language>",
    );
  }
  if (keywordList.length > 0) {
    parts.push(`      <pdf:Keywords>${escapeXml(keywordList.join(", "))}</pdf:Keywords>`);
  }
  parts.push(
    "    </rdf:Description>",
    "  </rdf:RDF>",
    "</x:xmpmeta>",
    '<?xpacket end="w"?>',
  );
  return parts.join("\n");
}

/**
 * Apply document title plus any supplied optional fields, /Lang, and an XMP
 * metadata stream. Omitted optional fields are left unset.
 */
export function applyPdfMetadata(doc, courseTitle, metadata = {}) {
  const normalized = normalizePdfMetadata(metadata);
  const full = { title: courseTitle, ...normalized };
  doc.setTitle(full.title);
  if (full.author) doc.setAuthor(full.author);
  if (full.subject) doc.setSubject(full.subject);
  if (full.keywords.length > 0) doc.setKeywords(full.keywords);
  if (full.language) doc.setLanguage(full.language);

  const xmp = buildXmpMetadata(full);
  const xmpStream = doc.context.stream(utf8ByteString(xmp), {
    Type: "Metadata",
    Subtype: "XML",
  });
  doc.catalog.set(PDFName.of("Metadata"), doc.context.register(xmpStream));
}

export async function writePdfMetadata(pdfPath, courseTitle, metadata = {}) {
  const doc = await PDFDocument.load(await fs.readFile(pdfPath));
  applyPdfMetadata(doc, courseTitle, metadata);
  await fs.writeFile(pdfPath, await doc.save());
}
