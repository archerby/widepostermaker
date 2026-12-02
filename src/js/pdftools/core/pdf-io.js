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

const latin1 = (bytes) => new TextDecoder('latin1').decode(bytes); // one char per byte

/** The offset after the last "startxref" near the end of the file, or -1. */
function lastStartXref(bytes) {
  const tail = latin1(bytes.subarray(Math.max(0, bytes.length - 2048)));
  const m = /^startxref\s+(\d+)/.exec(tail.slice(Math.max(0, tail.lastIndexOf('startxref'))));
  return m ? Number(m[1]) : -1;
}

/**
 * The trailer dictionary of the cross-reference section at `offset`: the dict after "trailer" for a
 * classic "xref" table, the stream dict for a cross-reference stream ("N G obj << /Type /XRef …").
 * Undefined when there is no such section at that offset.
 */
function trailerDictAt(lib, ctx, bytes, offset) {
  const { PDFObjectParser, PDFDict, PDFRawStream, PDFName } = lib;
  const head = latin1(bytes.subarray(offset, offset + 64));
  const isTable = /^\s*xref\b/.test(head);
  let dictStart;
  if (isTable) {
    // A cross-reference table holds only digits, spaces, "n" and "f": the next "trailer" is its own.
    // Tables over 64 KB are left alone; pdf-lib already reads classic trailers with fallback.
    const m = /trailer\s*<</.exec(latin1(bytes.subarray(offset, offset + 64 * 1024)));
    if (!m) return undefined;
    dictStart = offset + m.index + m[0].length - 2;
  } else {
    const m = /^\s*\d+\s+\d+\s+obj\s*(?=<<)/.exec(head);
    if (!m) return undefined;
    dictStart = offset + m[0].length;
  }
  const obj = PDFObjectParser.forBytes(bytes.subarray(dictStart), ctx).parseObject();
  const dict = obj instanceof PDFRawStream ? obj.dict : obj;
  if (!(dict instanceof PDFDict)) return undefined;
  if (!isTable && dict.get(PDFName.of('Type')) !== PDFName.of('XRef')) return undefined;
  return dict;
}

/**
 * Put back the trailer entries pdf-lib dropped; returns true when it dropped an /Encrypt.
 * pdf-lib reads the file front to back and lets every cross-reference stream replace /Root /Info /ID
 * /Encrypt, with "missing" too (classic trailers do fall back to the earlier values). A linearized
 * file with cross-reference streams has them only in the first-page section at the start; the main
 * section at the end has just /Size. So an encrypted such file opened as unencrypted (the output:
 * ciphertext without /Encrypt) and an unencrypted one lost its /Info.
 * Only real trailer dictionaries are read: the chain a PDF reader follows, from the last "startxref"
 * along /Prev, newest section first. /Info and /ID come only from the section at the last
 * "startxref", as readers take them (for a linearized file that is the first-page section, which
 * carries them), so an /Info that a later update dropped stays dropped. /Encrypt is looked for along
 * the whole chain: finding one there only makes openPdf refuse the file. A broken chain (wrong
 * offsets, which pdf-lib tolerates) recovers nothing, as before. Only keys pdf-lib left empty are
 * filled. /Root is never empty after load: pdf-lib then looks for a catalog object itself.
 */
function restoreTrailerEntries(lib, ctx, bytes) {
  const { PDFName, PDFNumber, PDFDict, PDFArray } = lib;
  const found = {};
  const visited = new Set();
  let offset = lastStartXref(bytes);
  while (offset >= 0 && offset < bytes.length && !visited.has(offset) && visited.size < 1000) {
    visited.add(offset);
    let dict;
    try {
      dict = trailerDictAt(lib, ctx, bytes, offset);
    } catch {
      dict = undefined; // not parseable as a dictionary: no section here
    }
    if (!dict) break;
    for (const key of visited.size === 1 ? ['Info', 'ID', 'Encrypt'] : ['Encrypt']) {
      const value = dict.get(PDFName.of(key));
      if (value !== undefined && found[key] === undefined) found[key] = value;
    }
    const prev = dict.get(PDFName.of('Prev'));
    offset = prev instanceof PDFNumber ? prev.asNumber() : -1;
  }
  const info = ctx.trailerInfo;
  if (info.Info === undefined && found.Info !== undefined && ctx.lookup(found.Info) instanceof PDFDict) info.Info = found.Info;
  if (info.ID === undefined && found.ID !== undefined && ctx.lookup(found.ID) instanceof PDFArray) info.ID = found.ID;
  // Same test as pdf-lib's doc.isEncrypted, which only saw the entries it kept.
  return info.Encrypt === undefined && found.Encrypt !== undefined && !!ctx.lookup(found.Encrypt);
}

/**
 * Load a PDF for the tools. Throws PdfToolError 'encrypted' for any encrypted file, and 'corrupt'
 * when pdf-lib cannot parse it, it has no pages, or it looks cut off (no %%EOF near the end, or
 * fewer pages than the page tree's /Count).
 * @param {Uint8Array|ArrayBuffer} input
 */
export async function openPdf(input) {
  const lib = await getPdfLib();
  const { PDFDocument, PDFName, PDFNumber } = lib;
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
  if (doc.isEncrypted || restoreTrailerEntries(lib, doc.context, bytes)) throw new PdfToolError('encrypted');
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
