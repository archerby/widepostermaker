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

/** A one-element array stands for its element; longer arrays return 'chain'. */
function single(lib, ctx, value) {
  if (!(value instanceof lib.PDFArray)) return value;
  return value.size() === 1 ? ctx.lookup(value.get(0)) : 'chain';
}

/**
 * What to do with an image XObject dictionary:
 * { kind: 'jpeg', width, height, comps } | { kind: 'raw', width, height, comps, predictor } | { skip: reason }.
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
  const filter = single(lib, ctx, get('Filter'));
  const isDct = filter === PDFName.of('DCTDecode');
  const isFlate = filter === PDFName.of('FlateDecode');
  if (!isDct && !isFlate) return skip('filter');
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
  const p = (key, fallback) => {
    const v = parms ? ctx.lookup(parms.get(PDFName.of(key))) : undefined;
    return v instanceof PDFNumber ? v.asNumber() : fallback;
  };
  const predictor = p('Predictor', 1);
  if (predictor !== 1) {
    if (predictor < 10) return skip('predictor');
    if (p('Colors', 1) !== comps || p('BitsPerComponent', 8) !== 8 || p('Columns', 1) !== width) return skip('predictor');
  }
  return { kind: 'raw', width, height, comps, predictor: predictor !== 1 };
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

/** The largest MediaBox side, in points, over all pages. */
export function longestPageSide(doc) {
  let longest = 0;
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    longest = Math.max(longest, width, height);
  }
  return longest;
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
