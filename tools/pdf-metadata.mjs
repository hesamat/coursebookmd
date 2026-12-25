import fs from "node:fs/promises";
import { PDFDocument, PDFName } from "pdf-lib";

export const PDF_METADATA = {
  author: "Hesam Alizadeh",
  subject: "COMP 1510: Programming Methods coursebook",
  keywords: ["COMP 1510", "Python", "programming", "coursebook", "BCIT"],
  language: "en-CA",
};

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
 * No PDF/UA or PDF/A conformance claim is included.
 */
export function buildXmpMetadata({ title, author, subject, keywords, language }) {
  const keywordItems = keywords
    .map((keyword) => `            <rdf:li>${escapeXml(keyword)}</rdf:li>`)
    .join("\n");
  return [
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
    "      <dc:creator>",
    "        <rdf:Seq>",
    `          <rdf:li>${escapeXml(author)}</rdf:li>`,
    "        </rdf:Seq>",
    "      </dc:creator>",
    "      <dc:description>",
    "        <rdf:Alt>",
    `          <rdf:li xml:lang="x-default">${escapeXml(subject)}</rdf:li>`,
    "        </rdf:Alt>",
    "      </dc:description>",
    "      <dc:subject>",
    "        <rdf:Bag>",
    keywordItems,
    "        </rdf:Bag>",
    "      </dc:subject>",
    "      <dc:language>",
    "        <rdf:Bag>",
    `          <rdf:li>${escapeXml(language)}</rdf:li>`,
    "        </rdf:Bag>",
    "      </dc:language>",
    `      <pdf:Keywords>${escapeXml(keywords.join(", "))}</pdf:Keywords>`,
    "    </rdf:Description>",
    "  </rdf:RDF>",
    "</x:xmpmeta>",
    '<?xpacket end="w"?>',
  ].join("\n");
}

/**
 * Apply matching document-info fields, /Lang, and an XMP metadata stream.
 */
export function applyPdfMetadata(doc, courseTitle) {
  const metadata = {
    title: courseTitle,
    ...PDF_METADATA,
  };
  doc.setTitle(metadata.title);
  doc.setAuthor(metadata.author);
  doc.setSubject(metadata.subject);
  doc.setKeywords(metadata.keywords);
  doc.setLanguage(metadata.language);

  const xmp = buildXmpMetadata(metadata);
  const xmpStream = doc.context.stream(utf8ByteString(xmp), {
    Type: "Metadata",
    Subtype: "XML",
  });
  doc.catalog.set(PDFName.of("Metadata"), doc.context.register(xmpStream));
}

export async function writePdfMetadata(pdfPath, courseTitle) {
  const doc = await PDFDocument.load(await fs.readFile(pdfPath));
  applyPdfMetadata(doc, courseTitle);
  await fs.writeFile(pdfPath, await doc.save());
}
