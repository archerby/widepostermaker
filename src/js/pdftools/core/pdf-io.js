/** pdf-lib wrappers shared by the PDF tools. DOM-free: runs in the page, a worker or Node. */
import { getPdfLib } from '../../vendor-loaders.js';

export class PdfToolError extends Error {
  constructor(code, detail = '') {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'PdfToolError';
    this.code = code; // 'encrypted' | 'corrupt' | 'unsupported' | 'badImage' | 'aborted' | 'noPages'
    this.fileName = '';
  }
}

/** Acrobat's rule: a complete PDF has "%%EOF" within its last 1024 bytes. */
function endsWithEof(bytes) {
  const from = Math.max(0, bytes.length - 1024);
  for (let i = bytes.length - 5; i >= from; i -= 1) {
    if (bytes[i] === 0x25 && bytes[i + 1] === 0x25 && bytes[i + 2] === 0x45 && bytes[i + 3] === 0x4f && bytes[i + 4] === 0x46) return true;
  }
  return false;
}

/**
 * Load a PDF for the tools. Throws PdfToolError 'encrypted' for any encrypted file, and 'corrupt'
 * when pdf-lib cannot parse it, it has no pages, or it looks cut off (no %%EOF near the end, or
 * fewer pages than the page tree's /Count).
 * @param {Uint8Array|ArrayBuffer} input
 */
export async function openPdf(input) {
  const { PDFDocument, PDFName, PDFNumber } = await getPdfLib();
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  // pdf-lib recovers what it can from a cut-off file, so a truncated upload would otherwise open
  // with pages or page content missing, or (an unfinished incremental update) as an older revision.
  if (!endsWithEof(bytes)) throw new PdfToolError('corrupt', 'no %%EOF at the end (truncated?)');
  let doc;
  try {
    doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  } catch (err) {
    throw new PdfToolError('corrupt', err?.message || String(err));
  }
  if (doc.isEncrypted) throw new PdfToolError('encrypted');
  let count = 0;
  try {
    count = doc.getPageCount(); // pdf-lib parses leniently; a missing catalog throws here
  } catch (err) {
    throw new PdfToolError('corrupt', err?.message || String(err));
  }
  if (count === 0) throw new PdfToolError('corrupt', 'no pages');
  // Truncation can only lose pages. A missing or too small /Count is a sloppy writer (pdf.js opens it).
  let declared;
  try {
    declared = doc.context.lookup(doc.catalog.Pages().get(PDFName.of('Count')));
  } catch {
    declared = undefined;
  }
  if (declared instanceof PDFNumber && count < declared.asNumber()) {
    throw new PdfToolError('corrupt', 'page count mismatch');
  }
  return doc;
}

export async function newPdf() {
  const { PDFDocument } = await getPdfLib();
  const doc = await PDFDocument.create();
  doc.setProducer('WidePosterMaker (widepostermaker.com)');
  doc.setCreator('WidePosterMaker');
  return doc;
}

export function savePdf(doc) {
  return doc.save({ useObjectStreams: true });
}

/**
 * Is `annot` a Link that jumps to a page of this document by explicit destination
 * (/Dest [pageRef ...] or /A << /S /GoTo /D [pageRef ...] >>)?
 */
function isInternalPageLink(lib, ctx, annot) {
  const { PDFDict, PDFArray, PDFName } = lib;
  if (!(annot instanceof PDFDict)) return false;
  if (ctx.lookup(annot.get(PDFName.of('Subtype'))) !== PDFName.of('Link')) return false;
  if (ctx.lookup(annot.get(PDFName.of('Dest'))) instanceof PDFArray) return true;
  const action = ctx.lookup(annot.get(PDFName.of('A')));
  return (
    action instanceof PDFDict &&
    ctx.lookup(action.get(PDFName.of('S'))) === PDFName.of('GoTo') &&
    ctx.lookup(action.get(PDFName.of('D'))) instanceof PDFArray
  );
}

/**
 * out.copyPages(src, indices) without internal page links.
 * pdf-lib copies everything a page references, and a "next page" link references the next page,
 * which references the one after it: one extracted page would carry the whole deck as orphan
 * objects (and a merge would write every linked page twice). Such links are hidden from the
 * copier for the duration of the copy; web links, notes, form widgets and links to named
 * destinations stay. `src` is left as it was.
 */
export async function copyPagesWithoutInternalLinks(out, src, indices) {
  const lib = await getPdfLib();
  const { PDFArray, PDFName } = lib;
  const ctx = src.context;
  const ANNOTS = PDFName.of('Annots');
  const srcPages = src.getPages();
  const replaced = new Map(); // page node -> original /Annots value (direct array or ref)
  try {
    for (const index of indices) {
      const node = srcPages[index]?.node;
      if (!node || replaced.has(node)) continue;
      const raw = node.get(ANNOTS);
      const annots = ctx.lookup(raw);
      if (!(annots instanceof PDFArray)) continue;
      const keep = annots.asArray().filter((entry) => !isInternalPageLink(lib, ctx, ctx.lookup(entry)));
      if (keep.length === annots.size()) continue;
      replaced.set(node, raw);
      if (keep.length) node.set(ANNOTS, ctx.obj(keep));
      else node.delete(ANNOTS);
    }
    return await out.copyPages(src, indices);
  } finally {
    for (const [node, raw] of replaced) node.set(ANNOTS, raw);
  }
}

export async function copyIntoNew(src, indices) {
  const out = await newPdf();
  const pages = await copyPagesWithoutInternalLinks(out, src, indices);
  for (const page of pages) out.addPage(page);
  return out;
}

export function yieldToUi() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function checkAbort(signal) {
  if (signal?.aborted) throw new PdfToolError('aborted');
}
