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
