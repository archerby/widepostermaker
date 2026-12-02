/**
 * Levels 1–3 of compress-pdf (spec §3.6): find the image XObjects a browser can re-encode safely and
 * replace them by smaller JPEGs. DOM-free: the JPEG encoder is injected as `codec`
 * (ops/image-codec.js in the browser, a fake in the Node tests).
 */
import { unpredictPng } from '../core/png-predictor.js';
import { checkAbort, yieldToUi } from '../core/pdf-io.js';

export const LEVELS = { 1: { dpi: 150, quality: 0.8 }, 2: { dpi: 110, quality: 0.7 }, 3: { dpi: 72, quality: 0.6 } };
/** A re-encoded image replaces the original only if it is at most this share of the original's bytes. */
export const REPLACE_RATIO = 0.9;
/** Larger images are left alone: decoding them would need hundreds of MB (RGBA) on a phone. */
export const MAX_PIXELS = 36_000_000;

const skip = (reason) => ({ skip: reason });

/** Number of colour components for DeviceRGB/DeviceGray/ICCBased N∈{1,3}; 0 for anything else. */
function colorComponents(lib, ctx, cs) {
  const { PDFName, PDFArray, PDFNumber, PDFRawStream } = lib;
  if (cs === PDFName.of('DeviceRGB')) return 3;
  if (cs === PDFName.of('DeviceGray')) return 1;
  if (cs instanceof PDFArray && cs.size() === 2 && ctx.lookup(cs.get(0)) === PDFName.of('ICCBased')) {
    const profile = ctx.lookup(cs.get(1));
    const n = profile instanceof PDFRawStream ? ctx.lookup(profile.dict.get(PDFName.of('N'))) : undefined;
    const value = n instanceof PDFNumber ? n.asNumber() : 0;
    return value === 1 || value === 3 ? value : 0;
  }
  return 0;
}

/** A one-element array stands for its element, an empty one for nothing; longer arrays return 'chain'. */
function single(lib, ctx, value) {
  if (!(value instanceof lib.PDFArray)) return value;
  if (value.size() === 0) return undefined;
  return value.size() === 1 ? ctx.lookup(value.get(0)) : 'chain';
}

/**
 * What to do with an image XObject dictionary:
 * { kind: 'jpeg', width, height, comps } | { kind: 'raw', width, height, comps, predictor, inflate } | { skip: reason }.
 * 'raw' is FlateDecode (inflate: true) or no filter at all (inflate: false): uncompressed samples are
 * the most compressible images there are.
 */
export function classifyImage(lib, ctx, dict) {
  const { PDFName, PDFArray, PDFNumber, PDFBool, PDFDict, PDFRawStream, PDFNull } = lib;
  const get = (key) => ctx.lookup(dict.get(PDFName.of(key)));
  const num = (key) => {
    const v = get(key);
    return v instanceof PDFNumber ? v.asNumber() : undefined;
  };
  const width = num('Width');
  const height = num('Height');
  if (!(Number.isInteger(width) && Number.isInteger(height) && width >= 1 && height >= 1)) return skip('size');
  if (get('ImageMask') === PDFBool.True) return skip('imageMask');
  if (get('Decode') !== undefined) return skip('decode');
  if (get('Mask') instanceof PDFArray) return skip('colorKeyMask');
  const smask = get('SMask');
  if (smask instanceof PDFRawStream && smask.dict.get(PDFName.of('Matte')) !== undefined) return skip('matte');
  if (num('BitsPerComponent') !== 8) return skip('bits');
  let filter = single(lib, ctx, get('Filter'));
  if (filter === PDFNull) filter = undefined;
  const isDct = filter === PDFName.of('DCTDecode');
  const isFlate = filter === PDFName.of('FlateDecode');
  if (!isDct && !isFlate && filter !== undefined) return skip('filter');
  const comps = colorComponents(lib, ctx, get('ColorSpace'));
  if (!comps) return skip('colorSpace');
  if (width * height > MAX_PIXELS) return skip('tooLarge');
  let parms = single(lib, ctx, get('DecodeParms'));
  if (parms === PDFNull) parms = undefined;
  if (parms !== undefined && !(parms instanceof PDFDict)) return skip('decodeParms');
  if (isDct) {
    if (parms?.get(PDFName.of('ColorTransform')) !== undefined) return skip('colorTransform');
    return { kind: 'jpeg', width, height, comps };
  }
  if (!isFlate) {
    // Parameters without a filter to apply them to: a writer error we do not guess around. An empty
    // dict says nothing (MuPDF leaves `/DecodeParms << >>` behind when it decompresses an image).
    if (parms !== undefined && parms.keys().length > 0) return skip('decodeParms');
    return { kind: 'raw', width, height, comps, predictor: false, inflate: false };
  }
  const p = (key, fallback) => {
    const v = parms ? ctx.lookup(parms.get(PDFName.of(key))) : undefined;
    return v instanceof PDFNumber ? v.asNumber() : fallback;
  };
  const predictor = p('Predictor', 1);
  if (predictor !== 1) {
    if (predictor < 10) return skip('predictor');
    if (p('Colors', 1) !== comps || p('BitsPerComponent', 8) !== 8 || p('Columns', 1) !== width) return skip('predictor');
  }
  return { kind: 'raw', width, height, comps, predictor: predictor !== 1, inflate: true };
}

/**
 * Every image XObject of `doc`: { eligible: [{ ref, stream, info }], skipped: [{ ref, stream, info }] }.
 * An image used as another image's /SMask or /Mask is always skipped ('mask'): it must stay a DeviceGray
 * (or 1-bit) image of its own, and it usually compresses well already.
 */
export function findImages(lib, doc) {
  const { PDFName, PDFRawStream, PDFRef } = lib;
  const ctx = doc.context;
  const images = [];
  const masks = new Set();
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    if (ctx.lookup(obj.dict.get(PDFName.of('Subtype'))) !== PDFName.of('Image')) continue;
    images.push({ ref, stream: obj });
    for (const key of ['SMask', 'Mask']) {
      const v = obj.dict.get(PDFName.of(key));
      if (v instanceof PDFRef) masks.add(v);
    }
  }
  const eligible = [];
  const skipped = [];
  for (const { ref, stream } of images) {
    const info = masks.has(ref) ? skip('mask') : classifyImage(lib, ctx, stream.dict);
    (info.skip ? skipped : eligible).push({ ref, stream, info });
  }
  return { eligible, skipped };
}

/** The reference when no page has a usable MediaBox: the long side of A4, in points. */
const FALLBACK_PAGE_SIDE = 842;

/**
 * The longest side of one page in points times its /UserUnit (a large-format page may say "1 unit =
 * 10 pt"), or 0 when the page has no usable MediaBox. Read directly: pdf-lib's page.getSize() throws
 * when the box is missing, which readers tolerate.
 */
function pageSide(lib, ctx, page) {
  const { PDFArray, PDFName, PDFNumber } = lib;
  const box = ctx.lookup(page.node.getInheritableAttribute(PDFName.of('MediaBox')));
  if (!(box instanceof PDFArray) || box.size() !== 4) return 0;
  const n = box.asArray().map((v) => ctx.lookup(v));
  if (!n.every((v) => v instanceof PDFNumber)) return 0;
  const [x1, y1, x2, y2] = n.map((v) => v.asNumber());
  const unit = ctx.lookup(page.node.get(PDFName.of('UserUnit')));
  const scale = unit instanceof PDFNumber && unit.asNumber() > 0 ? unit.asNumber() : 1;
  const side = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1)) * scale;
  return Number.isFinite(side) ? side : 0;
}

/** The longest page side over all pages, in points (UserUnit applied); FALLBACK_PAGE_SIDE if no page has one. */
export function longestPageSide(lib, doc) {
  let longest = 0;
  for (const page of doc.getPages()) longest = Math.max(longest, pageSide(lib, doc.context, page));
  return longest > 0 ? longest : FALLBACK_PAGE_SIDE;
}

/**
 * Pixel size to re-encode at. The effective DPI is estimated as if the image's longest side spanned
 * the document's longest page side (spec §3.6, made more conservative: see plan deviation 3).
 * Never upscales; never returns 0.
 */
export function targetSize(width, height, longestSidePt, dpi) {
  const effective = Math.max(width, height) / (longestSidePt / 72);
  if (!(effective > dpi)) return { width, height };
  const scale = dpi / effective;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * zlib-inflate with the platform's DecompressionStream (browser, worker and Node ≥ 18).
 * With `expectedLength` (what the image needs), the output goes straight into one buffer of that
 * size and inflation stops there: no second copy of a large image, and a stream that inflates to far
 * more is not kept. Many writers leave out the 4-byte Adler-32 checksum at the end; the stream then
 * fails with "unexpected end of file", but only after all the data: reading stops at
 * `expectedLength` bytes, before that error. A failure before them is thrown (truncated data).
 * Without `expectedLength`, everything is collected and every error thrown.
 */
export async function inflate(bytes, expectedLength) {
  const limit = expectedLength ?? Infinity;
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  let out = new Uint8Array(Number.isFinite(limit) ? limit : Math.max(1024, bytes.length * 4));
  let size = 0;
  while (size < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    const take = Math.min(value.length, limit - size);
    if (size + take > out.length) {
      const grown = new Uint8Array(Math.max(out.length * 2, size + take));
      grown.set(out.subarray(0, size));
      out = grown;
    }
    out.set(value.subarray(0, take), size);
    size += take;
  }
  if (size >= limit) reader.cancel().catch(() => {}); // the rest, and a missing checksum, do not matter
  return out.subarray(0, size);
}

/** Everything the codec needs for one image: { kind:'jpeg', bytes } or { kind:'raw', pixels, comps }. */
async function codecInput(stream, info) {
  if (info.kind === 'jpeg') return { kind: 'jpeg', bytes: stream.contents, comps: info.comps };
  const rowBytes = info.width * info.comps;
  const stored = (info.predictor ? rowBytes + 1 : rowBytes) * info.height; // + 1 filter-type byte per row
  const inflated = info.inflate ? await inflate(stream.contents, stored) : stream.contents;
  // unpredictPng overwrites its input: only ever our own inflated copy (a predictor implies Flate),
  // never stream.contents, which stays in the file when the image is not replaced.
  const pixels = info.predictor ? unpredictPng(inflated, { rowBytes, bpp: info.comps, rows: info.height }) : inflated;
  if (pixels.length < rowBytes * info.height) throw new Error('image data too short');
  return { kind: 'raw', pixels: pixels.subarray(0, rowBytes * info.height), comps: info.comps };
}

/** Keys of the old image dict that describe the old encoding; every other key (SMask, Intent, Metadata, OC…) is kept. */
const ENCODING_KEYS = ['Filter', 'DecodeParms', 'Length', 'Width', 'Height', 'BitsPerComponent', 'ColorSpace', 'DL'];

function jpegImageStream(lib, ctx, oldDict, jpeg, width, height) {
  const { PDFDict, PDFName, PDFNumber, PDFRawStream } = lib;
  const drop = new Set(ENCODING_KEYS.map((k) => PDFName.of(k)));
  const map = new Map();
  for (const [key, value] of oldDict.entries()) if (!drop.has(key)) map.set(key, value);
  map.set(PDFName.of('Width'), PDFNumber.of(width));
  map.set(PDFName.of('Height'), PDFNumber.of(height));
  map.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
  map.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'));
  map.set(PDFName.of('Filter'), PDFName.of('DCTDecode'));
  return PDFRawStream.of(PDFDict.fromMapWithContext(map, ctx), jpeg);
}

/**
 * Re-encode every eligible image at the level's DPI and quality; replace it only when the JPEG is
 * ≤ REPLACE_RATIO of the old bytes. An image that fails to inflate or decode is left as it was.
 * codec.encode({ kind, bytes | pixels, comps, width, height, targetWidth, targetHeight, quality }) → Promise<Uint8Array>.
 * Returns { images: eligible count, replaced }.
 */
export async function recompressImages(lib, doc, { dpi, quality, codec, signal, onProgress }) {
  const { eligible } = findImages(lib, doc);
  const longest = longestPageSide(lib, doc);
  let replaced = 0;
  for (let i = 0; i < eligible.length; i += 1) {
    checkAbort(signal);
    const { ref, stream, info } = eligible[i];
    const target = targetSize(info.width, info.height, longest, dpi);
    let jpeg = null;
    try {
      const input = await codecInput(stream, info);
      jpeg = await codec.encode({ ...input, width: info.width, height: info.height, targetWidth: target.width, targetHeight: target.height, quality });
    } catch {
      jpeg = null; // undecodable or unsupported in this browser: keep the original
    }
    checkAbort(signal);
    if (jpeg && jpeg.length <= stream.contents.length * REPLACE_RATIO) {
      doc.context.assign(ref, jpegImageStream(lib, doc.context, stream.dict, jpeg, target.width, target.height));
      replaced += 1;
    }
    onProgress?.(i + 1, eligible.length);
    await yieldToUi();
  }
  return { images: eligible.length, replaced };
}

/** Remove /Thumb from every page and delete the thumbnail streams (pdf-lib would still write orphans). */
export function removeThumbnails(lib, doc) {
  const { PDFName, PDFRef } = lib;
  const key = PDFName.of('Thumb');
  for (const page of doc.getPages()) {
    const thumb = page.node.get(key);
    if (thumb === undefined) continue;
    page.node.delete(key);
    if (thumb instanceof PDFRef) doc.context.delete(thumb);
  }
}

/**
 * Delete every indirect object that /Root and /Info do not reach (old revisions of incremental
 * updates, orphaned thumbnails, unused fonts). Returns the number of objects deleted.
 */
export function pruneUnreachable(lib, doc) {
  const { PDFRef, PDFDict, PDFArray, PDFStream } = lib;
  const ctx = doc.context;
  const seen = new Set();
  const stack = [ctx.trailerInfo.Root, ctx.trailerInfo.Info].filter((v) => v !== undefined);
  while (stack.length) {
    const value = stack.pop();
    if (value instanceof PDFRef) {
      if (seen.has(value)) continue;
      seen.add(value);
      const target = ctx.lookup(value);
      if (target !== undefined) stack.push(target);
    } else if (value instanceof PDFDict) {
      for (const [, v] of value.entries()) stack.push(v);
    } else if (value instanceof PDFArray) {
      for (const v of value.asArray()) stack.push(v);
    } else if (value instanceof PDFStream) {
      stack.push(value.dict);
    }
  }
  let removed = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!seen.has(ref)) {
      ctx.delete(ref);
      removed += 1;
    }
  }
  return removed;
}
