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

/** Which key of `dict` jumps to a page by explicit destination: 'Dest' ([pageRef …]), 'A' (GoTo [pageRef …]) or null. */
function pageJumpKey(lib, ctx, dict) {
  const { PDFDict, PDFArray, PDFName } = lib;
  if (ctx.lookup(dict.get(PDFName.of('Dest'))) instanceof PDFArray) return 'Dest';
  const action = ctx.lookup(dict.get(PDFName.of('A')));
  if (
    action instanceof PDFDict &&
    ctx.lookup(action.get(PDFName.of('S'))) === PDFName.of('GoTo') &&
    ctx.lookup(action.get(PDFName.of('D'))) instanceof PDFArray
  ) return 'A';
  return null;
}

function isInternalPageLink(lib, ctx, annot) {
  const { PDFDict, PDFName } = lib;
  return (
    annot instanceof PDFDict &&
    ctx.lookup(annot.get(PDFName.of('Subtype'))) === PDFName.of('Link') &&
    pageJumpKey(lib, ctx, annot) !== null
  );
}

/**
 * What to hide from pdf-lib's copier: [{ dict, key: PDFName, value: PDFObject | undefined (= delete) }].
 * - every page: Link annotations that jump to a page by explicit destination leave /Annots;
 *   article beads (/B) go, since their /N chain reaches the other pages;
 * - every annotation and form field reachable from any page (via /Annots, /Parent, /Kids, /Popup):
 *   /P (its page; optional per the spec) and any explicit-destination /Dest or /A GoTo go,
 *   and widgets lose /Parent (their field).
 *   A form field spanning pages links all of them: widget /Parent → field /Kids → widget /P.
 */
function buildHidePlan(lib, src) {
  const { PDFArray, PDFDict, PDFName } = lib;
  const ctx = src.context;
  const ANNOTS = PDFName.of('Annots');
  const plan = [];
  const seen = new Set();
  const queue = [];
  const visit = (value) => {
    const obj = ctx.lookup(value);
    if (obj instanceof PDFDict && !seen.has(obj)) {
      seen.add(obj);
      queue.push(obj);
    }
  };
  for (const page of src.getPages()) {
    const node = page.node;
    if (node.get(PDFName.of('B')) !== undefined) plan.push({ dict: node, key: PDFName.of('B'), value: undefined });
    const annots = ctx.lookup(node.get(ANNOTS));
    if (!(annots instanceof PDFArray)) continue;
    const entries = annots.asArray();
    entries.forEach(visit);
    const keep = entries.filter((entry) => !isInternalPageLink(lib, ctx, ctx.lookup(entry)));
    if (keep.length !== entries.length) {
      plan.push({ dict: node, key: ANNOTS, value: keep.length ? ctx.obj(keep) : undefined });
    }
  }
  while (queue.length) {
    const dict = queue.pop();
    if (dict.get(PDFName.of('P')) !== undefined) plan.push({ dict, key: PDFName.of('P'), value: undefined });
    const jump = pageJumpKey(lib, ctx, dict);
    if (jump) plan.push({ dict, key: PDFName.of(jump), value: undefined });
    // The output has no /AcroForm, so a widget only shows its appearance (/AP); its field (/Parent)
    // would bring along the widgets of the other pages, deleted ones included.
    if (ctx.lookup(dict.get(PDFName.of('Subtype'))) === PDFName.of('Widget') && dict.get(PDFName.of('Parent')) !== undefined) {
      plan.push({ dict, key: PDFName.of('Parent'), value: undefined });
    }
    visit(dict.get(PDFName.of('Parent')));
    visit(dict.get(PDFName.of('Popup')));
    const kids = ctx.lookup(dict.get(PDFName.of('Kids')));
    if (kids instanceof PDFArray) kids.asArray().forEach(visit);
  }
  return plan;
}

const hideStates = new WeakMap(); // source PDFDocument -> { plan, depth, saved: Map(dict -> entries) }

function hideFromCopier(lib, src) {
  let state = hideStates.get(src);
  if (!state) {
    state = { plan: buildHidePlan(lib, src), depth: 0, saved: new Map() };
    hideStates.set(src, state);
  }
  if (state.depth === 0) {
    const saved = new Map(); // dict -> its entries in their original order
    for (const { dict, key, value } of state.plan) {
      if (!saved.has(dict)) saved.set(dict, dict.entries());
      if (value === undefined) dict.delete(key);
      else dict.set(key, value);
    }
    state.saved = saved;
  }
  state.depth += 1;
  return state;
}

function restoreAfterCopy(state) {
  state.depth -= 1;
  if (state.depth > 0) return;
  // Rewrite every touched dictionary as it was, key order included, so a later save is unchanged.
  for (const [dict, entries] of state.saved) {
    for (const key of dict.keys()) dict.delete(key);
    for (const [key, value] of entries) dict.set(key, value);
  }
  state.saved = new Map();
}

/**
 * out.copyPages(src, indices) without dragging other pages along.
 * pdf-lib copies everything a page references. A "next page" link references the next page, which
 * references the one after it; a form field spanning pages references every page through its
 * widgets' /P. One extracted page would then carry the whole document as orphan objects (deleted
 * pages included, so recoverable), and a merge would write such pages twice. Those references are
 * hidden for the duration of the copy (buildHidePlan, computed once per document): internal page
 * links are dropped, annotations lose /P and page jumps. Web links, notes, widgets and links to
 * named destinations stay. `src` is restored exactly, also when the copy throws; concurrent copies
 * of one document share the hidden state.
 * Throws PdfToolError('noPages') unless every index is an integer page index of `src`.
 */
export async function copyPagesWithoutInternalLinks(out, src, indices) {
  const count = src.getPageCount();
  for (const index of indices) {
    if (!Number.isInteger(index) || index < 0 || index >= count) {
      throw new PdfToolError('noPages', `page index ${index} is not in 0..${count - 1}`);
    }
  }
  const lib = await getPdfLib();
  const state = hideFromCopier(lib, src);
  try {
    return await out.copyPages(src, indices);
  } finally {
    restoreAfterCopy(state);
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
