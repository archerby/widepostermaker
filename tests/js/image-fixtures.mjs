/** Fixtures for the compress tests: PNG row filters, image PDFs built object by object, a fake codec. */
import { getPdfLib } from '../../src/js/vendor-loaders.js';

/** Encode raw rows with PNG filters (types cycle per row): rows × (1 + rowBytes). Written independently of the decoder. */
export function pngFilterRows(raw, rowBytes, bpp, types) {
  const rows = raw.length / rowBytes;
  const out = new Uint8Array(rows * (rowBytes + 1));
  for (let y = 0; y < rows; y += 1) {
    const type = types[y % types.length];
    out[y * (rowBytes + 1)] = type;
    for (let i = 0; i < rowBytes; i += 1) {
      const x = raw[y * rowBytes + i];
      const a = i >= bpp ? raw[y * rowBytes + i - bpp] : 0;
      const b = y > 0 ? raw[(y - 1) * rowBytes + i] : 0;
      const c = y > 0 && i >= bpp ? raw[(y - 1) * rowBytes + i - bpp] : 0;
      let pred = 0;
      if (type === 1) pred = a;
      else if (type === 2) pred = b;
      else if (type === 3) pred = (a + b) >> 1;
      else if (type === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * (rowBytes + 1) + 1 + i] = (x - pred) & 0xff;
    }
  }
  return out;
}

/** w × h × comps bytes with a smooth, seeded pattern (not constant, so every filter type matters). */
export function gradient(w, h, comps, seed = 1) {
  const out = new Uint8Array(w * h * comps);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      for (let c = 0; c < comps; c += 1) out[(y * w + x) * comps + c] = (x * 7 + y * 3 + c * 50 + seed * 13 + ((x * y) % 17)) & 0xff;
    }
  }
  return out;
}

const COLOR_SPACES = {
  DeviceRGB: () => 'DeviceRGB',
  DeviceGray: () => 'DeviceGray',
  DeviceCMYK: () => 'DeviceCMYK',
  ICC1: (ctx) => ['ICCBased', ctx.register(ctx.stream(new Uint8Array(16), { N: 1 }))],
  ICC3: (ctx) => ['ICCBased', ctx.register(ctx.stream(new Uint8Array(16), { N: 3 }))],
  ICC4: (ctx) => ['ICCBased', ctx.register(ctx.stream(new Uint8Array(16), { N: 4 }))],
  Indexed: (ctx, lib) => ['Indexed', 'DeviceRGB', 1, lib.PDFHexString.of('ff000000ff00')],
  CalRGB: () => ['CalRGB', { WhitePoint: [0.9505, 1, 1.089] }],
};

/**
 * A PDF with one page (pageW × pageH pt) per image spec; each page draws its image full-page.
 * spec: { w, h, data (stored stream bytes), filter ('DCTDecode' | 'FlateDecode' | [..] | undefined),
 *         cs (key of COLOR_SPACES), bpc = 8, parms (DecodeParms object), extra (more dict entries),
 *         smask (spec of a DeviceGray image used as /SMask), thumb (true: page gets a /Thumb stream) }
 * Returns { bytes, nums: [image object numbers], smaskNums: [their /SMask object numbers or null], thumbNums }.
 */
export async function makeImagePdf(specs, { pageW = 720, pageH = 540 } = {}) {
  const lib = await getPdfLib();
  const { PDFDocument, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject, PDFName } = lib;
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const nums = [];
  const smaskNums = [];
  const thumbNums = [];
  const imageStream = (s, extra = {}) => {
    const dict = { Type: 'XObject', Subtype: 'Image', Width: s.w, Height: s.h, BitsPerComponent: s.bpc ?? 8, ...extra };
    if (s.cs) dict.ColorSpace = COLOR_SPACES[s.cs](ctx, lib);
    if (s.filter) dict.Filter = s.filter;
    if (s.parms) dict.DecodeParms = s.parms;
    Object.assign(dict, s.extra || {});
    return ctx.register(ctx.stream(s.data, dict));
  };
  for (const s of specs) {
    const smaskRef = s.smask ? imageStream({ cs: 'DeviceGray', ...s.smask }) : null;
    const ref = imageStream(s, smaskRef ? { SMask: smaskRef } : {});
    const page = doc.addPage([pageW, pageH]);
    const name = page.node.newXObject('Im', ref);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(pageW, 0, 0, pageH, 0, 0), drawObject(name), popGraphicsState());
    if (s.thumb) {
      const thumb = ctx.register(ctx.stream(new Uint8Array(300), { Width: 10, Height: 10, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }));
      page.node.set(PDFName.of('Thumb'), thumb);
      thumbNums.push(thumb.objectNumber);
    }
    nums.push(ref.objectNumber);
    smaskNums.push(smaskRef ? smaskRef.objectNumber : null);
  }
  return { bytes: await doc.save(), nums, smaskNums, thumbNums };
}

/** Image dict summary of object `num` in a saved PDF (null when the object is gone). */
export async function imageInfo(bytes, num) {
  const { PDFDocument, PDFRef, PDFName, PDFNumber } = await getPdfLib();
  const doc = await PDFDocument.load(bytes);
  const obj = doc.context.lookup(PDFRef.of(num, 0));
  if (!obj) return null;
  const get = (k) => doc.context.lookup(obj.dict.get(PDFName.of(k)));
  const n = (k) => (get(k) instanceof PDFNumber ? get(k).asNumber() : undefined);
  return {
    filter: String(get('Filter')),
    colorSpace: String(get('ColorSpace')),
    width: n('Width'),
    height: n('Height'),
    bpc: n('BitsPerComponent'),
    smask: obj.dict.get(PDFName.of('SMask'))?.objectNumber ?? null,
    hasDecodeParms: obj.dict.get(PDFName.of('DecodeParms')) !== undefined,
    contents: obj.contents,
  };
}

/**
 * Codec stand-in: records every call and returns `size(call)` bytes (default: 100) starting with a JPEG SOI.
 * With `fail: true` every encode rejects.
 */
export function fakeCodec({ size = () => 100, fail = false } = {}) {
  const calls = [];
  return {
    calls,
    async encode(input) {
      calls.push(input);
      if (fail) throw new Error('decode failed');
      const out = new Uint8Array(size(input));
      out[0] = 0xff;
      out[1] = 0xd8;
      return out;
    },
  };
}
